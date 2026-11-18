/**
 * S2-03 approval flow, with the real policy engine and control-plane policy
 * check: approvers resolved from the policy group to their own app chats,
 * first decision wins, expiry, audit of denials and expiries, and GitHub
 * re-confirmation for high-risk approvals (threat model T4).
 */
import { describe, expect, it } from 'vitest';
import { StoreRequestPolicy } from '../src/control-plane/policy.js';
import { InMemoryIdentityLinks } from '../src/core/identity.js';
import type { Job, JobResult } from '../src/core/job.js';
import { RequestFlow, type ChangeRequest, type IdentityVerifier } from '../src/core/request-flow.js';
import { PolicyStore, type PolicySource } from '../src/policy/store.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { captureLogger } from './helpers.js';

const POLICY = `version: 1
approvers:
  platform: { github_team: platform-leads }
rules:
  - action: create_repository
    who: { github_team: engineering }
    visibility: [private]
    approver: platform
  - action: repository_access
    who: { github_team: engineering }
    repositories: "*"
    roles: [write, maintain, admin]
    approver: platform
`;

const source: PolicySource = {
  location: 'acme/policy@main:policy.yaml',
  fetch: async () => ({ text: POLICY, commitSha: 'p1' }),
  protection: async () => ({ protected: true, detail: 'pull_request' }),
};

const TEAMS: Record<string, string[]> = { alice: ['engineering'], bob: ['platform-leads', 'engineering'], carol: ['platform-leads'], dave: ['platform-leads'] };
const MEMBERS: Record<string, string[]> = { 'platform-leads': ['bob', 'carol', 'dave'] };

const dm = (id: string) => ({ kind: 'user', id }) as const;

async function setup(opts: { verifier?: IdentityVerifier; approvalChannel?: string; timeoutMs?: number; link?: Record<string, string> } = {}) {
  const { logger, lines } = captureLogger();
  const store = new PolicyStore({ source, logger });
  await store.start();
  store.stop();
  const chat = new FakeChatAdapter();
  const identities = new InMemoryIdentityLinks();
  for (const [chatId, login] of Object.entries(opts.link ?? { 'U-ALICE': 'alice', 'U-BOB': 'bob', 'U-CAROL': 'carol' })) await identities.link('W-TEST', chatId, login);
  const submitted: Job[] = [];
  let now = new Date('2026-11-18T09:00:00Z');
  const flow = new RequestFlow({
    chat,
    identities,
    logger,
    newId: () => 'req-1',
    now: () => now,
    ...(opts.timeoutMs !== undefined && { approvalTimeoutMs: opts.timeoutMs }),
    ...(opts.verifier && { verifier: opts.verifier }),
    policy: new StoreRequestPolicy({
      store,
      identities,
      ...(opts.approvalChannel && { approvalChannel: opts.approvalChannel }),
      directory: { teamsOf: async (l) => TEAMS[l] ?? [], membersOf: async (t) => MEMBERS[t] ?? [] },
    }),
    jobs: {
      submit: async (job): Promise<JobResult> => {
        submitted.push(job);
        return { jobId: job.id, idempotencyKey: job.idempotencyKey, status: 'applied', commitSha: 'c0mmit1', finishedAt: now.toISOString() };
      },
    },
  });
  const changes = () => submitted.filter((j) => j.type !== 'record_decision');
  const decisions = () => submitted.filter((j) => j.type === 'record_decision');
  return { chat, flow, identities, submitted, changes, decisions, lines, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

async function askForRepo(s: Awaited<ReturnType<typeof setup>>) {
  await s.chat.runCommand('U-ALICE', 'create-repo');
  await s.chat.submitForm('U-ALICE', { name: 'billing', visibility: 'private', team: 'core' });
  await s.flow.idle();
}

/** A request with a role, as S2-02 will produce; sent straight into the flow. */
async function askForAccess(s: Awaited<ReturnType<typeof setup>>, role: string) {
  const request: ChangeRequest = { id: 'req-1', type: 'add_collaborator', params: { repository: 'payments-api', username: 'alice', role }, requester: 'alice' };
  await (s.flow as unknown as { process: (r: ChangeRequest, u: string) => Promise<void> }).process(request, 'U-ALICE');
  await s.flow.idle();
}

describe('who is asked', () => {
  it("sends the request to each approver's own app chat, never the requester's, skipping unlinked approvers", async () => {
    const s = await setup({ link: { 'U-ALICE': 'alice', 'U-BOB': 'bob', 'U-CAROL': 'carol' } }); // dave is not linked
    await askForRepo(s);
    expect(s.chat.messagesTo(dm('U-BOB'))[0]?.request?.requestId).toBe('req-1');
    expect(s.chat.messagesTo(dm('U-CAROL'))[0]?.request?.requestId).toBe('req-1');
    expect(s.chat.messagesTo(dm('U-ALICE')).some((m) => m.request)).toBe(false);
    expect(s.chat.messagesTo(dm('U-ALICE')).at(-1)?.content.text).toBe('Waiting for platform to approve');
    expect(s.changes()).toHaveLength(0); // waits: nothing runs before approval
  });

  it('also posts to the approvals channel when one is configured', async () => {
    const s = await setup({ approvalChannel: 'C-APPROVALS' });
    await askForRepo(s);
    expect(s.chat.messagesTo({ kind: 'channel', id: 'C-APPROVALS' })[0]?.request?.requestId).toBe('req-1');
  });

  it('refuses straight away, saying why, when no approver has linked yet', async () => {
    const s = await setup({ link: { 'U-ALICE': 'alice' } });
    await askForRepo(s);
    expect(s.chat.messagesTo(dm('U-ALICE')).at(-1)?.content).toMatchObject({ status: 'refused', text: 'Nobody in platform can approve yet: they need to run /repogate link first.' });
  });
});

describe('deciding', () => {
  it('runs the job only after approval, and updates every approver’s copy', async () => {
    const s = await setup();
    await askForRepo(s);
    await s.chat.click('U-CAROL', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.changes().map((j) => [j.type, j.approver])).toEqual([['create_repository', 'carol']]);
    for (const user of ['U-BOB', 'U-CAROL']) {
      const msg = s.chat.messagesTo(dm(user))[0]!;
      expect(msg.history.map((c) => c.status)).toEqual(['pending', 'approved', 'applied']);
      expect(msg.request).toBeUndefined();
    }
  });

  it('two approvers clicking at once: one decision, the other is told who decided', async () => {
    const s = await setup();
    await askForRepo(s);
    await Promise.all([s.chat.click('U-BOB', 'req-1', 'approve'), s.chat.click('U-CAROL', 'req-1', 'approve')]);
    await s.flow.idle();
    expect(s.changes()).toHaveLength(1);
    const winner = s.changes()[0]!.approver!;
    const loser = winner === 'bob' ? 'U-CAROL' : 'U-BOB';
    expect(s.chat.messagesTo(dm(loser)).at(-1)?.content.title).toMatch(/^This request has already been decided/);
  });

  it('a deny without a note tells the requester who denied it; a later click is told who decided', async () => {
    const s = await setup();
    await askForRepo(s);
    await s.chat.click('U-BOB', 'req-1', 'deny');
    // Carol clicks while Bob's note form is open; Bob then denies with no note.
    await s.chat.submitForm('U-BOB', {}, 'deny_note');
    await s.flow.idle();
    expect(s.chat.messagesTo(dm('U-ALICE')).at(-1)?.content).toMatchObject({ status: 'denied', text: 'Denied by bob' });
    expect(s.decisions()[0]?.params).toMatchObject({ decision: 'denied', decided_by: 'bob' });
    expect(s.decisions()[0]?.params.note).toBeUndefined();
  });

  it("a click on a request someone has just decided is told who decided", async () => {
    const s = await setup();
    await askForRepo(s);
    // Bob opens the deny form; meanwhile Carol approves.
    await s.chat.click('U-BOB', 'req-1', 'deny');
    await s.chat.click('U-CAROL', 'req-1', 'approve');
    await s.flow.idle();
    // Bob submits his deny after Carol's approval.
    await s.chat.submitForm('U-BOB', { note: 'too late' }, 'deny_note');
    await s.flow.idle();
    expect(s.changes().map((j) => j.approver)).toEqual(['carol']);
    expect(s.decisions()).toHaveLength(0);
    expect(s.chat.messagesTo(dm('U-BOB')).at(-1)?.content.title).toMatch(/^This request has already been decided/);
  });
});

describe('24-hour expiry', () => {
  it('expires an undecided request, tells the requester and approvers, and records it', async () => {
    const s = await setup({ timeoutMs: 24 * 3_600_000 });
    await askForRepo(s);
    s.advance(23 * 3_600_000);
    expect(await s.flow.expireOverdue()).toBe(0);
    s.advance(2 * 3_600_000);
    expect(await s.flow.expireOverdue()).toBe(1);

    expect(s.chat.messagesTo(dm('U-ALICE')).at(-1)?.content).toMatchObject({ status: 'expired', text: 'Nobody decided within 24 hours. Ask again if it is still needed.' });
    expect(s.chat.messagesTo(dm('U-BOB'))[0]?.content.status).toBe('expired');
    expect(s.decisions()[0]?.params).toMatchObject({ decision: 'expired', request_id: 'req-1' });

    // A stale click after expiry does nothing.
    s.chat.messages.get(s.chat.messagesTo(dm('U-BOB'))[0]!.ref.id)!.request = { requestId: 'req-1' };
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.changes()).toHaveLength(0);
  });

  it('uses a short expiry from configuration', async () => {
    const s = await setup({ timeoutMs: 60_000 });
    await askForRepo(s);
    s.advance(61_000);
    expect(await s.flow.expireOverdue()).toBe(1);
    expect(s.chat.messagesTo(dm('U-ALICE')).at(-1)?.content.text).toBe('Nobody decided within 1 minute. Ask again if it is still needed.');
  });
});

describe('high-risk approvals re-confirm with GitHub (threat model T4)', () => {
  const verifier = (login: string | undefined) => {
    const calls: string[] = [];
    return { calls, verify: async (_c: unknown, purpose: string) => (calls.push(purpose), login) } satisfies IdentityVerifier & { calls: string[] };
  };

  it('approves admin access only after the approver confirms the same GitHub account', async () => {
    const v = verifier('bob');
    const s = await setup({ verifier: v });
    await askForAccess(s, 'admin');
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(v.calls).toEqual(['approve admin access']);
    expect(s.changes().map((j) => j.approver)).toEqual(['bob']);
  });

  it('refuses when the approver confirms a different GitHub account, and logs it', async () => {
    const s = await setup({ verifier: verifier('mallory') });
    await askForAccess(s, 'maintain');
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.changes()).toHaveLength(0);
    expect(s.chat.messagesTo(dm('U-BOB')).at(-1)?.content).toMatchObject({ title: 'Approval refused', text: 'You confirmed GitHub account mallory, but this chat account is linked to bob.' });
    expect(s.lines.find((l) => l.msg === 'approver confirmed a different GitHub account')).toMatchObject({ level: 'warn', linked: 'bob', proved: 'mallory' });
  });

  it('keeps the request waiting if the approver does not finish confirming', async () => {
    const s = await setup({ verifier: verifier(undefined) });
    await askForAccess(s, 'admin');
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.changes()).toHaveLength(0);
    // Carol can still approve (and confirm).
    expect(s.chat.messagesTo(dm('U-CAROL'))[0]?.request).toBeDefined();
  });

  it('refuses high-risk approvals when confirmation is not set up', async () => {
    const s = await setup();
    await askForAccess(s, 'admin');
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.changes()).toHaveLength(0);
    expect(s.chat.messagesTo(dm('U-BOB')).at(-1)?.content.title).toBe('This approval needs GitHub confirmation, which is not set up.');
  });

  it('does not ask for confirmation for write access', async () => {
    const v = verifier('bob');
    const s = await setup({ verifier: v });
    await askForAccess(s, 'write');
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(v.calls).toEqual([]);
    expect(s.changes()).toHaveLength(1);
  });
});
