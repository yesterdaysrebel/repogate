/**
 * S1-09 end to end with fakes: the real program (buildApp) with a fake chat
 * app, a fake GitHub, a fake settings repository and a policy file.
 * Chat command → policy → agent re-check → commit → repository → team access
 * → confirmation with links.
 */
import { readFileSync } from 'node:fs';
import { Octokit } from 'octokit';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { clientOptions } from '../src/github/client.js';
import type { PolicySource } from '../src/policy/store.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { FakeGitRepo } from './fakes/git.js';
import { FakeGitHub } from './fakes/github.js';
import { captureLogger } from './helpers.js';

const config: Config = {
  mode: 'all-in-one',
  logLevel: 'debug',
  github: {
    org: 'acme',
    policyRepository: 'repogate-policy',
    policyBranch: 'main',
    settingsRepository: 'admin',
    settingsBranch: 'main',
    accessApp: { appId: '1', privateKeyFile: 'unused' },
    settingsApp: { appId: '2', privateKeyFile: 'unused' },
  },
  slack: { botToken: 'xoxb-unused', appToken: 'xapp-unused' },
  health: { port: 0 },
  store: { path: ':memory:' },
  approvals: { timeoutMs: 86_400_000 },
  policy: { path: 'policy.yaml', allowUnprotected: false },
  setup: { allowInsecure: false },
};

class TextPolicySource implements PolicySource {
  readonly location = 'acme/repogate-policy@main:policy.yaml';
  constructor(public text: string, public commitSha = 'p0licy1') {}
  async fetch() {
    return { text: this.text, commitSha: this.commitSha };
  }
  async protection() {
    return { protected: true, detail: 'active rules: pull_request' };
  }
}

const POLICY = readFileSync('test/fixtures/policy/example.yaml', 'utf8');
const ALICE_DM = { kind: 'user', id: 'U-ALICE' } as const;

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function setup(controlPlanePolicyText = POLICY, agentPolicyText = POLICY) {
  const { logger, lines } = captureLogger();
  const gh = new FakeGitHub('acme');
  gh.teams.add('payments');
  gh.teamsOf.set('alice', ['engineering']);
  gh.teamsOf.set('mallory', ['marketing']);
  const settings = new FakeGitRepo('acme', 'admin', 'main');
  const opts = { retryAfterBaseValue: 1, throttle: false } as const;
  const accessClient = new Octokit({ auth: 'ghs_access', ...clientOptions(logger, { ...opts, fetch: gh.fetch }) });
  const settingsClient = new Octokit({ auth: 'ghs_settings', ...clientOptions(logger, { ...opts, fetch: settings.fetch }) });
  const chat = new FakeChatAdapter();

  const app = await buildApp(config, logger, { chat, accessClient, settingsClient, policySource: new TextPolicySource(agentPolicyText), healthServer: false, startupChecks: false });
  // The control plane and agent share one policy store in the all-in-one
  // edition. To model them disagreeing (a forged or stale job), the test can
  // swap the control plane's policy afterwards.
  if (controlPlanePolicyText !== agentPolicyText) {
    const cpApp = await buildApp(config, logger, { chat: new FakeChatAdapter(), accessClient, settingsClient, policySource: new TextPolicySource(controlPlanePolicyText), healthServer: false, startupChecks: false });
    await cpApp.store.start();
    cpApp.store.stop();
    (app.flow as unknown as { options: { policy: unknown } }).options.policy = (cpApp.flow as unknown as { options: { policy: unknown } }).options.policy;
  }
  await app.start();
  stop = () => app.stop();
  await app.identities.link('W-TEST', 'U-ALICE', 'alice');
  return { app, gh, settings, chat, lines };
}

async function ask(s: Awaited<ReturnType<typeof setup>>, values: Record<string, string>) {
  await s.chat.runCommand('U-ALICE', 'create-repo');
  const response = await s.chat.submitForm('U-ALICE', values);
  await s.app.flow.idle();
  return response;
}

describe('create a repository, end to end', () => {
  it('chat command → repository exists → commit in the settings repository → confirmation in chat', async () => {
    const s = await setup();
    expect(await ask(s, { name: 'billing', visibility: 'private', team: 'payments', reason: 'new service' })).toEqual({ ok: true });

    // GitHub: the repository exists and the owning team has maintain access.
    expect(s.gh.repos.get('billing')).toEqual({ name: 'billing', visibility: 'private' });
    expect(s.gh.teamAccess.get('payments')?.get('billing')).toBe('maintain');

    // Git: one commit with the safe-settings file (including the team) and the audit entry.
    const [commit] = s.settings.log();
    expect(commit!.message.split('\n')[0]).toBe('create_repository: acme/billing');
    expect(commit!.message).toContain('Requested-by: alice');
    expect(parse(s.settings.files.get('.github/repos/billing.yml')!)).toEqual({
      repository: { name: 'billing', visibility: 'private' },
      teams: [{ name: 'payments', permission: 'maintain' }],
    });
    expect([...s.settings.files.keys()].filter((k) => k.startsWith('repogate/audit/'))).toHaveLength(1);

    // Chat: confirmation with links to the repository and the commit.
    const done = s.chat.messagesTo(ALICE_DM).at(-1)!.content;
    expect(done.status).toBe('applied');
    expect(done.fields).toContainEqual({ label: 'Repository link', value: 'https://github.com/acme/billing' });
    expect(done.fields).toContainEqual({ label: 'Recorded in', value: `https://github.com/acme/admin/commit/${commit!.sha}` });
  });

  it('a request the policy refuses gets a clear reason in chat, and nothing is committed or created', async () => {
    const s = await setup();
    s.gh.teamsOf.set('alice', ['marketing']); // no rule covers marketing
    const head = s.settings.head;
    await ask(s, { name: 'secret-plans', visibility: 'private', team: 'payments' });
    expect(s.chat.messagesTo(ALICE_DM).at(-1)!.content).toMatchObject({
      status: 'refused',
      text: 'No rule allows alice to ask for a new private repository',
    });
    expect(s.settings.head).toBe(head);
    expect(s.gh.repos.has('secret-plans')).toBe(false);
  });

  it('a job the control plane allows but the agent refuses is refused, logged, and nothing is committed', async () => {
    // The control plane's policy allows public repositories; the agent's (the
    // protected branch's) does not, as if the job were forged or the policies
    // briefly differed.
    const permissive = POLICY.replace('visibility: [private, internal]', 'visibility: [private, internal, public]');
    const s = await setup(permissive, POLICY);
    const head = s.settings.head;
    // The form only offers private and internal, so submit as a job directly.
    await (s.app.flow as unknown as { process: (r: unknown, u: string) => Promise<void> }).process(
      { id: 'forged-1', type: 'create_repository', params: { name: 'leak', visibility: 'public', team: 'payments' }, requester: 'alice' },
      'U-ALICE',
    );
    await s.app.flow.idle();

    expect(s.chat.messagesTo(ALICE_DM).at(-1)!.content).toMatchObject({ status: 'refused' });
    expect(s.chat.messagesTo(ALICE_DM).at(-1)!.content.text).toMatch(/visibility public is not one of private, internal \(policy p0licy1\)/);
    expect(s.settings.head).toBe(head);
    expect(s.gh.repos.has('leak')).toBe(false);
    expect(s.lines.find((l) => l.msg === "job refused by the agent's own policy check")).toMatchObject({ level: 'warn', requester: 'alice' });
  });

  it('refuses a name that is already taken, while the form is open', async () => {
    const s = await setup();
    s.gh.repos.set('billing', { name: 'billing', visibility: 'private' });
    expect(await ask(s, { name: 'billing', visibility: 'private', team: 'payments' })).toEqual({ ok: false, errors: { name: 'billing already exists. Choose another name.' } });
  });
});
