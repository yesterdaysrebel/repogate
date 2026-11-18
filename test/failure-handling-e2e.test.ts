/**
 * S2-04: failure handling for commit-then-apply (record 0002), through the
 * real program with fault injection. A failure before the commit changes
 * nothing; a failure after it is retried, then reverted with a clear message;
 * a crash between commit and apply is finished or reverted on restart.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Octokit } from 'octokit';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { SimulatedCrash, type FaultPoints } from '../src/agent/executor.js';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { clientOptions } from '../src/github/client.js';
import type { PolicySource } from '../src/policy/store.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { FakeGitRepo } from './fakes/git.js';
import { FakeGitHub } from './fakes/github.js';
import { captureLogger } from './helpers.js';

const POLICY = `version: 1
approvers:
  platform: { github_users: [bob] }
rules:
  - action: repository_access
    who: { github_team: engineering }
    repositories: ["*"]
    roles: [read, write]
    approver: none
  - action: team_membership
    who: { github_team: engineering }
    teams: [core]
    approver: platform
`;

const source: PolicySource = { location: 'acme/policy@main:policy.yaml', fetch: async () => ({ text: POLICY, commitSha: 'p1' }), protection: async () => ({ protected: true, detail: 'pull_request' }) };
const DM = { kind: 'user', id: 'U-ALICE' } as const;
const GRANT = { repository: 'payments-api', grantee_kind: 'person', grantee: 'carol', action: 'grant', role: 'write' };

function config(storePath: string): Config {
  return {
    mode: 'all-in-one',
    logLevel: 'debug',
    github: { org: 'acme', policyRepository: 'policy', policyBranch: 'main', settingsRepository: 'admin', settingsBranch: 'main', accessApp: { appId: '1', privateKeyFile: 'x' }, settingsApp: { appId: '2', privateKeyFile: 'x' } },
    slack: { botToken: 'xoxb-x', appToken: 'xapp-x' },
    health: { port: 0 },
    store: { path: storePath },
    approvals: { timeoutMs: 86_400_000 },
    policy: { path: 'policy.yaml', allowUnprotected: false },
    setup: { allowInsecure: false },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** One "world" (GitHub, settings repository, store file) that several app processes can share. */
function world() {
  const gh = new FakeGitHub('acme');
  for (const t of ['core']) gh.teams.add(t);
  gh.teamsOf.set('alice', ['engineering']);
  for (const u of ['alice', 'bob', 'carol']) gh.orgMembers.add(u);
  gh.repos.set('payments-api', { name: 'payments-api', visibility: 'private' });
  const settings = new FakeGitRepo('acme', 'admin', 'main');
  const storePath = join(mkdtempSync(join(tmpdir(), 'repogate-s204-')), 'repogate.db');
  return { gh, settings, storePath };
}

async function start(w: ReturnType<typeof world>, opts: { faults?: FaultPoints } = {}) {
  const { logger, lines } = captureLogger();
  const o = { retryAfterBaseValue: 1, throttle: false } as const;
  const accessClient = new Octokit({ auth: 'a', ...clientOptions(logger, { ...o, fetch: w.gh.fetch }) });
  const settingsClient = new Octokit({ auth: 's', ...clientOptions(logger, { ...o, fetch: w.settings.fetch }) });
  const chat = new FakeChatAdapter();
  const app = await buildApp(config(w.storePath), logger, {
    chat,
    accessClient,
    settingsClient,
    policySource: source,
    healthServer: false, startupChecks: false,
    retry: { attempts: 3, delaysMs: [0], sleep: async () => undefined },
    ...(opts.faults && { faults: opts.faults }),
  });
  await app.start();
  await app.identities.link('W-TEST', 'U-ALICE', 'alice');
  await app.identities.link('W-TEST', 'U-BOB', 'bob');
  let stopped = false;
  const kill = async () => {
    if (!stopped) await app.kill();
    stopped = true;
  };
  cleanups.push(kill);
  const ask = async (command: string, values: Record<string, string>) => {
    await chat.runCommand('U-ALICE', command);
    await chat.submitForm('U-ALICE', values);
  };
  return { app, chat, lines, kill, ask };
}

/** Waits until `check` is true (polling), instead of a fixed sleep that is flaky under load. */
async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const carolInFile = (w: ReturnType<typeof world>) => {
  const text = w.settings.files.get('.github/repos/payments-api.yml');
  const doc = text ? (parse(text) as { collaborators?: Array<{ username: string; permission: string }> }) : {};
  return doc.collaborators?.find((c) => c.username === 'carol')?.permission;
};

describe('failure before the commit', () => {
  it('leaves git and GitHub unchanged and tells the requester', async () => {
    const w = world();
    const s = await start(w, { faults: { beforeRecord: () => { throw new Error('settings repository unreachable'); } } });
    const head = w.settings.head;
    await s.ask('access', GRANT);
    await s.app.flow.idle();
    expect(w.settings.head).toBe(head);
    expect(w.gh.collaborators.get('payments-api')?.has('carol') ?? false).toBe(false);
    expect(s.chat.messagesTo(DM).at(-1)?.content).toMatchObject({ status: 'failed', text: expect.stringContaining('so nothing was changed: settings repository unreachable') });
  });
});

describe('GitHub fails after the commit', () => {
  it('retries, then commits a revert and tells the requester clearly', async () => {
    const w = world();
    w.gh.fail({ method: 'PUT', path: '/repos/acme/payments-api/collaborators/carol', status: 500, times: 1000 });
    const s = await start(w);
    await s.ask('access', GRANT);
    await s.app.flow.idle();

    const [revert, record] = w.settings.log();
    expect(record!.message.split('\n')[0]).toBe('add_collaborator: acme/payments-api (carol: push)');
    expect(revert!.message.split('\n')[0]).toBe('revert add_collaborator: acme/payments-api');
    expect(revert!.message).toContain(`Reverts: ${record!.sha}`);
    // The record matches GitHub again: carol has no access in either.
    expect(carolInFile(w)).toBeUndefined();
    expect(w.gh.collaborators.get('payments-api')?.has('carol') ?? false).toBe(false);
    expect([...w.settings.files.keys()].some((k) => k.endsWith('-reverted.yaml'))).toBe(true);

    const reply = s.chat.messagesTo(DM).at(-1)!.content;
    expect(reply.status).toBe('failed');
    expect(reply.text).toMatch(/^GitHub could not make the change \(.+\), so it was undone in the record \(commit [0-9a-f]{7}\)\. Nothing was changed\.$/);
    // Three attempts (each with Octokit's own retries for a 5xx).
    expect(w.gh.count('PUT', '/repos/acme/payments-api/collaborators/carol')).toBe(3 * 4);
  });

  it('does not retry an error that cannot succeed, and tells the approvers too', async () => {
    const w = world();
    // Team "core" exists for the policy but not on GitHub: a 404 is not worth retrying.
    w.gh.teams.delete('core');
    const s = await start(w);
    await s.ask('team', { team: 'core', person: 'carol', action: 'add', role: 'member' });
    await s.app.flow.idle();
    await s.chat.click('U-BOB', s.chat.messagesTo({ kind: 'user', id: 'U-BOB' })[0]!.request!.requestId, 'approve');
    await s.app.flow.idle();

    expect(w.gh.count('PUT', '/orgs/acme/teams/core/memberships/carol')).toBe(1);
    expect(w.settings.log()[0]!.message.split('\n')[0]).toBe('revert add_team_member: acme/core');
    expect(s.chat.messagesTo(DM).at(-1)?.content.status).toBe('failed');
    expect(s.chat.messagesTo({ kind: 'user', id: 'U-BOB' })[0]?.content.status).toBe('failed');
  });
});

describe('crash between commit and apply', () => {
  it('finishes the job after a restart, and the requester is told', async () => {
    const w = world();
    const first = await start(w, { faults: { afterRecord: () => { throw new SimulatedCrash('after record'); } } });
    await first.ask('access', GRANT);
    await waitFor(() => first.lines.some((l) => l.msg === 'could not handle job')); // the job ran until the "crash"
    expect(carolInFile(w)).toBe('push'); // recorded…
    expect(w.gh.collaborators.get('payments-api')?.has('carol') ?? false).toBe(false); // …not applied
    await first.kill();

    const second = await start(w);
    await second.app.flow.idle();
    expect(w.gh.collaborators.get('payments-api')?.get('carol')).toBe('push');
    expect(second.lines.find((l) => l.msg === 'unfinished jobs recovered after restart')).toBeDefined();
    expect(second.chat.messagesTo(DM).at(-1)?.content).toMatchObject({ status: 'applied', title: 'Give carol write access to payments-api' });
    expect(w.settings.log().filter((c) => c.message.startsWith('add_collaborator'))).toHaveLength(1); // not recorded twice
  });

  it('reverts the job after a restart if GitHub still refuses it', async () => {
    const w = world();
    const first = await start(w, { faults: { afterRecord: () => { throw new SimulatedCrash('after record'); } } });
    await first.ask('access', GRANT);
    await waitFor(() => first.lines.some((l) => l.msg === 'could not handle job'));
    await first.kill();

    w.gh.fail({ method: 'PUT', path: '/repos/acme/payments-api/collaborators/carol', status: 500, times: 1000 });
    const second = await start(w);
    await second.app.flow.idle();
    expect(w.settings.log()[0]!.message.split('\n')[0]).toBe('revert add_collaborator: acme/payments-api');
    expect(carolInFile(w)).toBeUndefined();
    expect(second.chat.messagesTo(DM).at(-1)?.content.status).toBe('failed');
  });

  it('a crash before the commit changes nothing, and the requester is told after the restart', async () => {
    const w = world();
    const first = await start(w, { faults: { beforeRecord: () => { throw new SimulatedCrash('before record'); } } });
    const head = w.settings.head;
    await first.ask('access', GRANT);
    await waitFor(() => first.lines.some((l) => l.msg === 'could not handle job'));
    await first.kill();

    const second = await start(w);
    await second.app.flow.idle();
    expect(w.settings.head).toBe(head);
    expect(second.chat.messagesTo(DM).at(-1)?.content).toMatchObject({ status: 'failed', text: 'RepoGate stopped before recording the change, so nothing was changed. Please ask again.' });
  });
});
