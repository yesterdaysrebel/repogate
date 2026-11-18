/**
 * S2-05 and S2-06: app manifests and permissions, the manifest flow that
 * creates an app and saves its key, the start-up checks, and turning team
 * changes off when the access app has no Members permission.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitHubExecutor } from '../src/agent/executor.js';
import { OctokitOperations, ProtectedTargets } from '../src/agent/operations.js';
import { InMemoryIdentityLinks } from '../src/core/identity.js';
import { newJob } from '../src/core/job.js';
import { RequestFlow } from '../src/core/request-flow.js';
import { installationClient } from '../src/github/client.js';
import { checkPermissions, EXPECTED, manifest } from '../src/github/permissions.js';
import { runStartupChecks } from '../src/setup/checks.js';
import { createApp, nextSteps, writeKey } from '../src/setup/github-app.js';
import { manifestFile } from '../src/setup/write-manifests.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { FakeGitHub } from './fakes/github.js';
import { captureLogger } from './helpers.js';

describe('permissions (record 0003)', () => {
  it('the manifests ask for exactly the expected permissions, and no webhook', () => {
    for (const kind of ['access', 'access-no-members', 'settings'] as const) {
      const m = manifest(kind, { name: 'x', url: 'https://x', redirectUrl: 'http://localhost:3000/callback' });
      expect(m.default_permissions).toEqual(EXPECTED[kind]);
      expect(m.hook_attributes.active).toBe(false);
      expect(m.public).toBe(false);
    }
    expect(EXPECTED.access).toEqual({ administration: 'write', members: 'write', metadata: 'read' });
    expect(EXPECTED.settings).toEqual({ contents: 'write', metadata: 'read' });
    expect(EXPECTED['access-no-members']).not.toHaveProperty('members');
  });

  it('the manifest files in deploy/github match the code', () => {
    for (const kind of ['access', 'access-no-members', 'settings'] as const) {
      expect(readFileSync(`deploy/github/${kind}-app.json`, 'utf8'), `${kind}-app.json is stale: run node dist/setup/write-manifests.js`).toBe(manifestFile(kind));
    }
  });

  it('reports extra and missing permissions', () => {
    expect(checkPermissions('access', { administration: 'write', members: 'write', metadata: 'read' })).toEqual({ extra: [], missing: [] });
    expect(checkPermissions('access', { administration: 'write', members: 'write', metadata: 'read', contents: 'write' })).toEqual({ extra: ['contents: write'], missing: [] });
    expect(checkPermissions('settings', { contents: 'read', metadata: 'read', pull_requests: 'write' })).toEqual({ extra: ['pull_requests: write'], missing: ['contents: write'] });
  });
});

describe('repogate setup github-app (manifest flow)', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;

  it('serves the manifest, checks the state, saves the key owner-only, and never prints it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'repogate-setup-'));
    const keyFile = join(dir, 'access.pem');
    const printed: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://api.github.com/app-manifests/one-time-code/conversions');
      return new Response(JSON.stringify({ id: 4242, slug: 'repogate-access-acme', client_id: 'Iv23test', html_url: 'https://github.com/apps/repogate-access-acme', pem }), { status: 201 });
    }) as typeof fetch;
    const { done, server } = createApp({ org: 'acme', kind: 'access', keyFile, port: 0, fetch: fakeFetch, out: (l) => printed.push(l) });
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const page = await (await fetch(`${base}/`)).text();
    expect(page).toContain('action="https://github.com/organizations/acme/settings/apps/new?state=');
    const state = /state=([0-9a-f]+)/.exec(page)![1]!;
    expect(page).toContain('&quot;administration&quot;:&quot;write&quot;');

    expect((await fetch(`${base}/callback?code=one-time-code&state=wrong`)).status).toBe(400);
    expect((await fetch(`${base}/callback?code=one-time-code&state=${state}`)).status).toBe(200);
    const app = await done;

    expect(app).toMatchObject({ id: 4242, slug: 'repogate-access-acme', clientId: 'Iv23test', keyFile });
    expect(readFileSync(keyFile, 'utf8')).toBe(pem);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const steps = nextSteps('access', app, 'acme').join('\n');
    expect(steps).toContain('Enable Device Flow');
    expect(steps).toContain('Only select repositories');
    expect(steps).toContain('REPOGATE_ACCESS_APP_CLIENT_ID=Iv23test');
    for (const line of [...printed, steps]) expect(line).not.toContain('PRIVATE KEY');
  });

  it('refuses to overwrite an existing key file unless forced', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'repogate-setup-')), 'k.pem');
    writeFileSync(file, 'old');
    expect(() => writeKey(file, 'new')).toThrow(/already exists/);
    writeKey(file, 'new', true);
    expect(readFileSync(file, 'utf8')).toBe('new');
  });
});

describe('start-up checks', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  const overrides = (gh: FakeGitHub) => ({ fetch: gh.fetch, retryAfterBaseValue: 1, throttle: false });

  async function check(adjust: (access: FakeGitHub, settings: FakeGitHub) => void = () => undefined, sameApp = false) {
    const access = new FakeGitHub('acme');
    access.installationRepos = ['payments-api', 'billing'];
    const settings = new FakeGitHub('acme');
    settings.installationPermissions = { contents: 'write', metadata: 'read' };
    settings.repos.set('admin', { name: 'admin', visibility: 'private' });
    adjust(access, settings);
    const { logger } = captureLogger();
    return runStartupChecks({
      accessClient: await installationClient({ appId: '1', privateKey: pem, org: 'acme', logger, overrides: overrides(access) }),
      settingsClient: await installationClient({ appId: '2', privateKey: pem, org: 'acme', logger, overrides: overrides(settings) }),
      org: 'acme',
      policyRepository: 'repogate-policy',
      settingsRepository: 'admin',
      sameApp,
      logger,
    });
  }

  it('passes a correct setup', async () => {
    expect(await check()).toEqual({ accessKind: 'access', problems: [], warnings: [] });
  });

  it('refuses extra permissions on either app', async () => {
    const r = await check((a, s) => {
      a.installationPermissions = { ...a.installationPermissions, contents: 'write' };
      s.installationPermissions = { ...s.installationPermissions, pull_requests: 'write' };
    });
    expect(r.problems).toEqual([
      expect.stringContaining('The access app has permissions it must not have: contents: write'),
      expect.stringContaining('The settings app has permissions it must not have: pull_requests: write'),
    ]);
  });

  it('detects an access app without Members, which turns team changes off', async () => {
    const r = await check((a) => (a.installationPermissions = { administration: 'write', metadata: 'read' }));
    expect(r).toMatchObject({ accessKind: 'access-no-members', problems: [] });
  });

  it('refuses when the access app can reach the policy or settings repository', async () => {
    expect((await check((a) => (a.repositorySelection = 'all'))).problems[0]).toMatch(/installed on all repositories/);
    expect((await check((a) => (a.installationRepos = ['payments-api', 'repogate-policy']))).problems).toEqual([expect.stringContaining('The access app can reach repogate-policy')]);
  });

  it('refuses a public settings repository', async () => {
    expect((await check((_a, s) => s.repos.set('admin', { name: 'admin', visibility: 'public' }))).problems).toEqual([expect.stringContaining('is public. Make it private')]);
  });

  it('warns when non-administrators can write to the settings repository', async () => {
    const r = await check((_a, s) => s.collaborators.set('admin', new Map([['carol', 'push'], ['root', 'admin']])));
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining('but are not administrators: carol')]);
  });

  it('refuses one app playing both roles', async () => {
    expect((await check(() => undefined, true)).problems[0]).toMatch(/are the same app/);
  });
});

describe('team changes off (access app without Members)', () => {
  it('/repogate team explains, and the executor refuses team jobs', async () => {
    const chat = new FakeChatAdapter();
    const identities = new InMemoryIdentityLinks();
    await identities.link('W-TEST', 'U-ALICE', 'alice');
    const features = { teamChanges: false };
    new RequestFlow({ chat, identities, features, logger: captureLogger().logger, jobs: { submit: async () => Promise.reject(new Error('unused')) }, policy: { evaluate: async () => ({ allowed: true, approval: 'none' }), canApprove: async () => false } });
    await chat.runCommand('U-ALICE', 'team');
    expect(chat.openForms).toHaveLength(0);
    expect(chat.messagesTo({ kind: 'user', id: 'U-ALICE' }).at(-1)?.content.title).toBe('Team changes are turned off');

    const gh = new FakeGitHub();
    const executor = new GitHubExecutor({
      operations: new OctokitOperations({ client: await installationClient({ appId: '1', privateKey: generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey, org: 'acme', logger: captureLogger().logger, overrides: { fetch: gh.fetch, throttle: false } }), org: 'acme', protectedTargets: new ProtectedTargets([]) }),
      recorder: { record: async () => ({ commitSha: 'x' }) },
      protectedTargets: new ProtectedTargets([]),
      logger: captureLogger().logger,
      features,
    });
    await expect(executor.execute(newJob({ id: 'j', idempotencyKey: 'j', type: 'add_team_member', params: { team: 'core', username: 'bob', role: 'member' }, requester: 'alice' }))).rejects.toThrow('Team changes are turned off');
  }, 20_000);
});
