/**
 * S2-01 (team membership) and S2-02 (repository access), end to end through
 * the real program with fake Slack, fake GitHub and a fake settings
 * repository. After every access change the repository's safe-settings file
 * must match GitHub.
 */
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

const POLICY = `version: 1
approvers: {}
rules:
  - action: team_membership
    who: { github_team: engineering }
    teams: [core, frontend]
    approver: none
  - action: repository_access
    who: { github_team: engineering }
    repositories: ["*"]
    roles: [read, triage, write]
    approver: none
  - action: archive_repository
    who: { github_team: engineering }
    repositories: ["payments-*", "old-*"]
    approver: none
`;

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

const source: PolicySource = { location: 'acme/repogate-policy@main:policy.yaml', fetch: async () => ({ text: POLICY, commitSha: 'p1' }), protection: async () => ({ protected: true, detail: 'pull_request' }) };
const DM = { kind: 'user', id: 'U-ALICE' } as const;

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function setup() {
  const { logger } = captureLogger();
  const gh = new FakeGitHub('acme');
  for (const t of ['core', 'frontend', 'security', 'payments']) gh.teams.add(t);
  gh.teamsOf.set('alice', ['engineering']);
  for (const u of ['alice', 'bob', 'carol']) gh.orgMembers.add(u);
  gh.repos.set('payments-api', { name: 'payments-api', visibility: 'private' });
  // Existing access, granted before RepoGate: must survive the first RepoGate change.
  gh.collaborators.set('payments-api', new Map([['carol', 'pull']]));
  gh.teamAccess.set('payments', new Map([['payments-api', 'maintain']]));

  const settings = new FakeGitRepo('acme', 'admin', 'main');
  const opts = { retryAfterBaseValue: 1, throttle: false } as const;
  const accessClient = new Octokit({ auth: 'a', ...clientOptions(logger, { ...opts, fetch: gh.fetch }) });
  const settingsClient = new Octokit({ auth: 's', ...clientOptions(logger, { ...opts, fetch: settings.fetch }) });
  const chat = new FakeChatAdapter();
  const app = await buildApp(config, logger, { chat, accessClient, settingsClient, policySource: source, healthServer: false, startupChecks: false });
  await app.start();
  stop = () => app.stop();
  await app.identities.link('W-TEST', 'U-ALICE', 'alice');

  const request = async (command: string, values: Record<string, string>) => {
    await chat.runCommand('U-ALICE', command);
    const response = await chat.submitForm('U-ALICE', values);
    await app.flow.idle();
    return { response, reply: chat.messagesTo(DM).at(-1)?.content };
  };

  /** The safe-settings file's access, in the same shape as the fake GitHub's. */
  const fileAccess = (repo: string) => {
    const doc = parse(settings.files.get(`.github/repos/${repo}.yml`) ?? 'repository: {}') as { collaborators?: Array<{ username: string; permission: string }>; teams?: Array<{ name: string; permission: string }> };
    return {
      people: Object.fromEntries((doc.collaborators ?? []).map((c) => [c.username, c.permission])),
      teams: Object.fromEntries((doc.teams ?? []).map((t) => [t.name, t.permission])),
    };
  };
  const githubAccess = (repo: string) => ({
    people: Object.fromEntries(gh.collaborators.get(repo) ?? []),
    teams: Object.fromEntries([...gh.teamAccess].filter(([, r]) => r.has(repo)).map(([slug, r]) => [slug, r.get(repo)!])),
  });
  return { gh, settings, chat, request, fileAccess, githubAccess };
}

describe('team membership (S2-01)', () => {
  it('adds and removes a person, each change visible in git history', async () => {
    const s = await setup();
    const add = await s.request('team', { team: 'core', person: 'bob', action: 'add', role: 'member' });
    expect(add.response).toEqual({ ok: true });
    expect(add.reply).toMatchObject({ status: 'applied', title: 'Add bob to team core as member' });
    expect(s.gh.memberships.get('core')?.get('bob')).toBe('member');
    expect(s.settings.log()[0]!.message.split('\n')[0]).toBe('add_team_member: acme/core (add bob as member)');

    const remove = await s.request('team', { team: 'core', person: 'bob', action: 'remove' });
    expect(remove.reply).toMatchObject({ status: 'applied', title: 'Remove bob from team core' });
    expect(s.gh.memberships.get('core')?.has('bob')).toBe(false);
    expect(s.settings.log()[0]!.message.split('\n')[0]).toBe('remove_team_member: acme/core (remove bob)');
  });

  it('removing someone who is not a member says so, with no error and no commit', async () => {
    const s = await setup();
    const head = s.settings.head;
    const r = await s.request('team', { team: 'core', person: 'bob', action: 'remove' });
    expect(r.reply).toMatchObject({ status: 'applied', text: 'bob is not in team core, so nothing was changed.' });
    expect(s.settings.head).toBe(head);
  });

  it('refuses a team the policy does not cover, with the reason', async () => {
    const s = await setup();
    const r = await s.request('team', { team: 'security', person: 'bob', action: 'add', role: 'member' });
    expect(r.reply).toMatchObject({ status: 'refused', text: 'No rule allows membership of team security: team security is not covered' });
    expect(s.gh.memberships.get('security')?.has('bob') ?? false).toBe(false);
  });
});

describe('repository access (S2-02)', () => {
  it('gives a person and a team access, changes a role, removes access; the safe-settings file matches GitHub after each step', async () => {
    const s = await setup();
    const steps: Array<[string, Record<string, string>]> = [
      ['give bob write', { repository: 'payments-api', grantee_kind: 'person', grantee: 'bob', action: 'grant', role: 'write' }],
      ['give team core read', { repository: 'payments-api', grantee_kind: 'team', grantee: 'core', action: 'grant', role: 'read' }],
      ['change bob to triage', { repository: 'payments-api', grantee_kind: 'person', grantee: 'bob', action: 'grant', role: 'triage' }],
      ['remove bob', { repository: 'payments-api', grantee_kind: 'person', grantee: 'bob', action: 'remove' }],
      ['remove team core', { repository: 'payments-api', grantee_kind: 'team', grantee: 'core', action: 'remove' }],
    ];
    for (const [label, values] of steps) {
      const r = await s.request('access', values);
      expect(r.reply?.status, label).toBe('applied');
      expect(s.fileAccess('payments-api'), label).toEqual(s.githubAccess('payments-api'));
    }
    // Access granted before RepoGate was kept throughout.
    expect(s.githubAccess('payments-api')).toEqual({ people: { carol: 'pull' }, teams: { payments: 'maintain' } });
  });

  it('seeds a missing safe-settings file from the access the repository already has', async () => {
    const s = await setup();
    await s.request('access', { repository: 'payments-api', grantee_kind: 'person', grantee: 'bob', action: 'grant', role: 'write' });
    expect(s.fileAccess('payments-api')).toEqual({ people: { carol: 'pull', bob: 'push' }, teams: { payments: 'maintain' } });
    expect(s.settings.files.get('.github/repos/payments-api.yml')).toContain('Started by RepoGate from the access this repository had');
  });

  it('refuses a role the policy does not allow, with the reason, and records nothing', async () => {
    const s = await setup();
    const head = s.settings.head;
    const r = await s.request('access', { repository: 'payments-api', grantee_kind: 'person', grantee: 'bob', action: 'grant', role: 'admin' });
    expect(r.reply).toMatchObject({ status: 'refused', text: 'No rule allows admin access to payments-api: role admin is not one of read, triage, write' });
    expect(s.settings.head).toBe(head);
    expect(s.gh.collaborators.get('payments-api')?.has('bob')).toBe(false);
  });

  it('removing access someone does not have says so, with no commit', async () => {
    const s = await setup();
    const head = s.settings.head;
    const r = await s.request('access', { repository: 'payments-api', grantee_kind: 'team', grantee: 'core', action: 'remove' });
    expect(r.reply).toMatchObject({ text: 'Team core has no access to payments-api, so nothing was changed.' });
    expect(s.settings.head).toBe(head);
  });

  it('tells the requester when GitHub sends an invitation instead', async () => {
    const s = await setup();
    const r = await s.request('access', { repository: 'payments-api', grantee_kind: 'person', grantee: 'outsider', action: 'grant', role: 'read' });
    expect(r.reply?.text).toMatch(/outsider is not in the organization, so GitHub sent them an invitation/);
  });

  it('checks the form: unknown repository, bad login, missing role', async () => {
    const s = await setup();
    const r = await s.request('access', { repository: 'nope', grantee_kind: 'person', grantee: 'not a login', action: 'grant' });
    expect(r.response).toEqual({ ok: false, errors: { grantee: 'Enter a GitHub login.', role: 'Choose a role.', repository: 'nope does not exist.' } });
  });
});

describe('archive a repository (S2-09)', () => {
  it('archives after the name is typed to confirm, recording archived: true first', async () => {
    const s = await setup();
    const typo = await s.request('archive', { repository: 'payments-api', confirm: 'payments-ap', reason: 'replaced by billing' });
    expect(typo.response).toEqual({ ok: false, errors: { confirm: 'Type payments-api exactly to confirm.' } });

    const r = await s.request('archive', { repository: 'payments-api', confirm: 'payments-api', reason: 'replaced by billing' });
    expect(r.reply).toMatchObject({ status: 'applied', title: 'Archive repository payments-api' });
    expect(s.gh.repos.get('payments-api')?.archived).toBe(true);
    const file = parse(s.settings.files.get('.github/repos/payments-api.yml')!) as { repository: { archived?: boolean }; collaborators: unknown[] };
    expect(file.repository.archived).toBe(true);
    expect(file.collaborators).toEqual([{ username: 'carol', permission: 'pull' }]); // seeded, existing access kept
    expect(s.settings.log()[0]!.message.split('\n')[0]).toBe('archive_repository: acme/payments-api');
  });

  it('an already-archived repository gives a clear message and no commit', async () => {
    const s = await setup();
    s.gh.repos.get('payments-api')!.archived = true;
    const head = s.settings.head;
    const r = await s.request('archive', { repository: 'payments-api', confirm: 'payments-api', reason: 'tidy up' });
    expect(r.reply).toMatchObject({ text: 'payments-api is already archived, so nothing was changed.' });
    expect(s.settings.head).toBe(head);
  });

  it('refuses a repository the policy does not cover, with the reason', async () => {
    const s = await setup();
    s.gh.repos.set('website', { name: 'website', visibility: 'private' });
    const r = await s.request('archive', { repository: 'website', confirm: 'website', reason: 'old' });
    expect(r.reply).toMatchObject({ status: 'refused', text: 'No rule allows archive website: repository website is not covered' });
    expect(s.gh.repos.get('website')?.archived).toBeFalsy();
  });

  it('requires a reason', async () => {
    const s = await setup();
    const r = await s.request('archive', { repository: 'payments-api', confirm: 'payments-api' });
    expect(r.response).toEqual({ ok: false, errors: { reason: 'Say why it is being archived; approvers and the record see it.' } });
  });
});
