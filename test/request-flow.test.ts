import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryIdentityLinks } from '../src/core/identity.js';
import type { Job, JobResult } from '../src/core/job.js';
import { RequestFlow, type RequestPolicy, type RequestVerdict } from '../src/core/request-flow.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { captureLogger } from './helpers.js';

const APPROVERS = { kind: 'channel', id: 'C-APPROVERS' } as const;
const ALICE = { kind: 'user', id: 'U-ALICE' } as const;
const BOB = { kind: 'user', id: 'U-BOB' } as const;

function setup(verdict: RequestVerdict, opts: { approvers?: string[]; result?: Partial<JobResult> } = {}) {
  const chat = new FakeChatAdapter();
  const identities = new InMemoryIdentityLinks();
  const submitted: Job[] = [];
  const policy: RequestPolicy = {
    evaluate: async () => verdict,
    canApprove: async (login) => (opts.approvers ?? ['bob']).includes(login),
  };
  const flow = new RequestFlow({
    chat,
    identities,
    policy,
    jobs: {
      submit: async (job) => {
        submitted.push(job);
        return { jobId: job.id, idempotencyKey: job.idempotencyKey, status: 'applied', commitSha: 'abcdef1234', finishedAt: new Date().toISOString(), ...opts.result };
      },
    },
    logger: captureLogger().logger,
    newId: () => 'req-1',
  });
  chat.addUser('U-ALICE', 'Alice');
  chat.addUser('U-BOB', 'Bob');
  return { chat, identities, flow, submitted };
}

const approvalNeeded: RequestVerdict = { allowed: true, approval: 'required', approverGroup: 'platform', approverDestinations: [APPROVERS] };

async function askForRepo(s: ReturnType<typeof setup>, values: Record<string, string> = { name: 'payments-api', visibility: 'private', team: 'payments', reason: 'new service' }) {
  await s.chat.runCommand('U-ALICE', 'repo');
  const response = await s.chat.submitForm('U-ALICE', values);
  await s.flow.idle();
  return response;
}

describe('request flow through the fake chat adapter', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(async () => {
    s = setup(approvalNeeded);
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await s.identities.link('W-TEST', 'U-BOB', 'bob');
  });

  it('runs command → form → approval → job → result', async () => {
    expect(await askForRepo(s)).toEqual({ ok: true });

    // The form described its fields in chat-neutral terms.
    expect(s.chat.openForms[0]?.form.fields.map((f) => f.id)).toEqual(['name', 'visibility', 'team', 'template', 'reason']);

    // Approvers got a message with buttons; Alice was told she is waiting.
    const [approval] = s.chat.messagesTo(APPROVERS);
    expect(approval?.request?.requestId).toBe('req-1');
    expect(approval?.content.status).toBe('pending');
    expect(s.chat.messagesTo(ALICE).at(-1)?.content.text).toBe('Waiting for platform to approve');

    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();

    expect(s.submitted).toHaveLength(1);
    expect(s.submitted[0]).toMatchObject({ id: 'req-1', type: 'create_repository', requester: 'alice', approver: 'bob', params: { name: 'payments-api', visibility: 'private', team: 'payments' } });
    expect(approval?.history.map((c) => c.status)).toEqual(['pending', 'approved', 'applied']);
    expect(approval?.request).toBeUndefined(); // buttons removed
    expect(s.chat.messagesTo(ALICE).at(-1)?.content).toMatchObject({ status: 'applied', text: 'Done (recorded in commit abcdef1)' });
  });

  it('refuses self-approval and keeps the request open', async () => {
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await askForRepo(s);
    await s.chat.click('U-ALICE', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.submitted).toHaveLength(0);
    expect(s.chat.messagesTo(ALICE).at(-1)?.content.title).toBe('You cannot decide your own request.');
    expect(s.chat.messagesTo(APPROVERS)[0]?.request).toBeDefined();
  });

  it('refuses a click from someone who is not an approver', async () => {
    await s.identities.link('W-TEST', 'U-CAROL', 'carol');
    await askForRepo(s);
    await s.chat.click('U-CAROL', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.submitted).toHaveLength(0);
    expect(s.chat.messagesTo({ kind: 'user', id: 'U-CAROL' }).at(-1)?.content.title).toBe('You are not an approver for this request.');
  });

  it('denies: no job, requester told, buttons removed', async () => {
    await askForRepo(s);
    await s.chat.click('U-BOB', 'req-1', 'deny');
    // Deny asks for an optional note first.
    expect(s.chat.openForms.at(-1)?.form).toMatchObject({ id: 'deny_note', metadata: 'req-1' });
    await s.chat.submitForm('U-BOB', { note: 'Use the existing billing repository' }, 'deny_note');
    await s.flow.idle();
    expect(s.submitted.filter((j) => j.type !== 'record_decision')).toHaveLength(0);
    expect(s.chat.messagesTo(APPROVERS)[0]?.content.status).toBe('denied');
    expect(s.chat.messagesTo(ALICE).at(-1)?.content).toMatchObject({ status: 'denied', text: 'Denied by bob: Use the existing billing repository' });
    // The denial is recorded in git through an audit-only job.
    expect(s.submitted.find((j) => j.type === 'record_decision')?.params).toMatchObject({ decision: 'denied', decided_by: 'bob', note: 'Use the existing billing repository', request_id: 'req-1' });
  });

  it('ignores a second click once decided', async () => {
    await askForRepo(s);
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    s.chat.messages.get(s.chat.messagesTo(APPROVERS)[0]!.ref.id)!.request = { requestId: 'req-1' }; // simulate a stale button
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.submitted).toHaveLength(1);
    expect(s.chat.messagesTo(BOB).at(-1)?.content.title).toBe('This request has already been decided.');
  });

  it('shows field errors and keeps the form open for bad input', async () => {
    const response = await askForRepo(s, { name: 'bad name!', visibility: 'public', team: 'Not A Slug', template: 'a/b/c' });
    expect(response).toEqual({
      ok: false,
      errors: {
        name: 'Use letters, numbers, dots, hyphens and underscores (up to 100).',
        visibility: 'Choose private or internal.',
        team: "Enter the team slug, as in the team's URL (for example platform-team).",
        template: 'Enter a template repository as name or owner/name.',
      },
    });
    expect(s.chat.messagesTo(APPROVERS)).toHaveLength(0);
  });

  it('reports a refused job result to the requester and approvers', async () => {
    s = setup(approvalNeeded, { result: { status: 'refused', reason: 'Not allowed by policy commit 1a2b3c' } });
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await s.identities.link('W-TEST', 'U-BOB', 'bob');
    await askForRepo(s);
    await s.chat.click('U-BOB', 'req-1', 'approve');
    await s.flow.idle();
    expect(s.chat.messagesTo(APPROVERS)[0]?.content).toMatchObject({ status: 'refused', text: 'Not allowed by policy commit 1a2b3c' });
    expect(s.chat.messagesTo(ALICE).at(-1)?.content.status).toBe('refused');
  });
});

describe('repository name check while the form is open', () => {
  it('shows an error next to the name when the repository exists', async () => {
    const chat = new FakeChatAdapter();
    const identities = new InMemoryIdentityLinks();
    await identities.link('W-TEST', 'U-ALICE', 'alice');
    const flow = new RequestFlow({
      chat,
      identities,
      logger: captureLogger().logger,
      repositories: { exists: async (n) => n === 'taken' },
      jobs: { submit: async () => Promise.reject(new Error('unused')) },
      policy: { evaluate: async () => ({ allowed: true, approval: 'none' }), canApprove: async () => false },
    });
    await chat.runCommand('U-ALICE', 'create-repo');
    expect(await chat.submitForm('U-ALICE', { name: 'taken', visibility: 'private', team: 'core' })).toEqual({ ok: false, errors: { name: 'taken already exists. Choose another name.' } });
    await flow.idle();
  });

  it('shows the repository and commit links in the confirmation', async () => {
    const s = setup({ allowed: true, approval: 'none' }, { result: { links: { repository: 'https://github.com/acme/payments-api', commit: 'https://github.com/acme/admin/commit/abc' } } });
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await askForRepo(s);
    const fields = s.chat.messagesTo(ALICE).at(-1)?.content.fields ?? [];
    expect(fields).toContainEqual({ label: 'Repository link', value: 'https://github.com/acme/payments-api' });
    expect(fields).toContainEqual({ label: 'Recorded in', value: 'https://github.com/acme/admin/commit/abc' });
    expect(fields).toContainEqual({ label: 'Owning team', value: 'payments' });
  });
});

describe('policy outcomes before approval', () => {
  it('tells the requester why a request is refused, with no approval message', async () => {
    const s = setup({ allowed: false, reason: 'No rule lets engineering create public repositories' });
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await askForRepo(s);
    expect(s.chat.messagesTo(APPROVERS)).toHaveLength(0);
    expect(s.chat.messagesTo(ALICE).at(-1)?.content).toMatchObject({ status: 'refused', text: 'No rule lets engineering create public repositories' });
  });

  it('applies straight away when no approval is needed', async () => {
    const s = setup({ allowed: true, approval: 'none' });
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await askForRepo(s);
    expect(s.submitted[0]).toMatchObject({ requester: 'alice' });
    expect(s.submitted[0]?.approver).toBeUndefined();
    expect(s.chat.messagesTo(ALICE).at(-1)?.content.status).toBe('applied');
  });

  it('asks an unlinked user to link their GitHub account and opens no form', async () => {
    const s = setup(approvalNeeded);
    await s.chat.runCommand('U-ALICE', 'repo');
    expect(s.chat.openForms).toHaveLength(0);
    expect(s.chat.messagesTo(ALICE).at(-1)?.content.title).toBe('Link your GitHub account first');
  });
});

describe('whole path with the real control plane, queue and agent', () => {
  it('a chat request reaches the agent and the result comes back to chat', async () => {
    const { Agent } = await import('../src/agent/agent.js');
    const { ControlPlane } = await import('../src/control-plane/control-plane.js');
    const { InMemoryJobQueue } = await import('../src/core/queue.js');
    const { logger } = captureLogger();
    const queue = new InMemoryJobQueue();
    const executed: Job[] = [];
    const agent = new Agent({
      queue,
      logger,
      pollWaitMs: 20,
      policy: { check: async (job) => (job.approver === 'bob' ? { allowed: true } : { allowed: false, reason: 'agent: approver not allowed' }) },
      executor: { execute: async (job) => (executed.push(job), { commitSha: '0123456789' }) },
    });
    const controlPlane = new ControlPlane({ queue, logger });
    const chat = new FakeChatAdapter();
    const identities = new InMemoryIdentityLinks();
    await identities.link('W-TEST', 'U-ALICE', 'alice');
    await identities.link('W-TEST', 'U-BOB', 'bob');
    const flow = new RequestFlow({
      chat,
      identities,
      jobs: controlPlane,
      logger,
      newId: () => 'req-9',
      policy: { evaluate: async () => approvalNeeded, canApprove: async (l) => l === 'bob' },
    });
    agent.start();
    try {
      await chat.runCommand('U-ALICE', 'repo');
      await chat.submitForm('U-ALICE', { name: 'billing', visibility: 'internal', team: 'billing-team' });
      await flow.idle();
      await chat.click('U-BOB', 'req-9', 'approve');
      await flow.idle();
      expect(executed.map((j) => [j.id, j.requester, j.approver])).toEqual([['req-9', 'alice', 'bob']]);
      expect(chat.messagesTo(ALICE).at(-1)?.content).toMatchObject({ status: 'applied', text: 'Done (recorded in commit 0123456)' });
    } finally {
      controlPlane.close();
      await queue.close();
      await agent.stop();
    }
  });
});
