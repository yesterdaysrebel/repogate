import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { StorePolicyCheck } from '../src/agent/policy-check.js';
import { newJob, type Job } from '../src/core/job.js';
import { GitHubPolicySource } from '../src/policy/github-source.js';
import { PolicyStore, PolicyUnprotectedError, type PolicySource } from '../src/policy/store.js';
import { captureLogger } from './helpers.js';

const fixture = (name: string) => readFileSync(`test/fixtures/policy/${name}.yaml`, 'utf8');

class FakeSource implements PolicySource {
  readonly location = 'acme/policy@main:policy.yaml';
  constructor(
    public text: string,
    public commitSha = 'c1',
    public isProtected = true,
  ) {}
  async fetch() {
    return { text: this.text, commitSha: this.commitSha };
  }
  async protection() {
    return this.isProtected ? { protected: true, detail: 'active rules: pull_request' } : { protected: false, detail: 'no active ruleset requires a pull request' };
  }
}

describe('PolicyStore', () => {
  it('loads a valid policy at start', async () => {
    const store = new PolicyStore({ source: new FakeSource(fixture('example')), logger: captureLogger().logger });
    await store.start();
    store.stop();
    expect(store.current?.commitSha).toBe('c1');
    expect(store.current?.policy.rules).toHaveLength(6);
  });

  it('keeps the previous valid policy when a new version is invalid, and logs the line', async () => {
    const source = new FakeSource(fixture('example'));
    const { logger, lines } = captureLogger();
    const store = new PolicyStore({ source, logger });
    await store.start();
    store.stop();

    source.text = fixture('invalid-duration');
    source.commitSha = 'c2';
    await store.refresh();

    expect(store.current?.commitSha).toBe('c1');
    expect(store.error).toContain(':9:19 rules[0].max_duration');
    const logged = lines.find((l) => l.msg === 'invalid policy; the previous valid policy stays in force');
    expect(logged).toMatchObject({ level: 'error', commitSha: 'c2', keptCommitSha: 'c1' });

    // A fixed version is picked up.
    source.text = fixture('minimal');
    source.commitSha = 'c3';
    await store.refresh();
    expect(store.current?.commitSha).toBe('c3');
    expect(store.error).toBeUndefined();
  });

  it('has no policy, so refuses everything, if the first version is invalid', async () => {
    const store = new PolicyStore({ source: new FakeSource(fixture('invalid-yaml')), logger: captureLogger().logger });
    await store.start();
    store.stop();
    expect(store.current).toBeUndefined();
    const check = new StorePolicyCheck({ store, directory: { teamsOf: async () => [], membersOf: async () => [] } });
    expect(await check.check(job())).toEqual({ allowed: false, reason: 'No valid policy loaded' });
  });

  it('refuses to start when the policy branch is unprotected', async () => {
    const store = new PolicyStore({ source: new FakeSource(fixture('example'), 'c1', false), logger: captureLogger().logger });
    await expect(store.start()).rejects.toBeInstanceOf(PolicyUnprotectedError);
    expect(store.current).toBeUndefined();
  });

  it('starts on an unprotected branch only with the override, and warns', async () => {
    const { logger, lines } = captureLogger();
    const store = new PolicyStore({ source: new FakeSource(fixture('example'), 'c1', false), logger, allowUnprotected: true });
    await store.start();
    store.stop();
    expect(store.current).toBeDefined();
    expect(lines.find((l) => l.level === 'warn')?.msg).toMatch(/NOT protected/);
  });

  it('keeps the previous policy if the source cannot be read', async () => {
    const source = new FakeSource(fixture('example'));
    const store = new PolicyStore({ source, logger: captureLogger().logger });
    await store.start();
    store.stop();
    source.fetch = async () => {
      throw new Error('HTTP 502');
    };
    await store.refresh();
    expect(store.current?.commitSha).toBe('c1');
    expect(store.error).toMatch(/HTTP 502/);
  });
});

const job = (over: Partial<Job> = {}): Job => ({
  ...newJob({ id: 'j1', idempotencyKey: 'k1', type: 'grant_temporary_access', params: { repository: 'payments-api', role: 'write', duration_ms: 3_600_000 }, requester: 'alice', approver: 'bob' }),
  ...over,
});

describe('StorePolicyCheck (the agent re-checks every job)', () => {
  const teams: Record<string, string[]> = { alice: ['engineering'], bob: ['platform-leads'], olu: ['on-call', 'engineering'], carol: ['engineering'] };
  async function check(j: Job) {
    const store = new PolicyStore({ source: new FakeSource(fixture('example'), 'abcdef123'), logger: captureLogger().logger });
    await store.start();
    store.stop();
    return new StorePolicyCheck({ store, directory: { teamsOf: async (l) => teams[l] ?? [], membersOf: async () => [] } }).check(j);
  }

  it('allows a job the policy allows, approved by a member of the approver group', async () => {
    expect(await check(job())).toEqual({ allowed: true });
  });

  it('refuses a job whose approver is not in the group, naming the policy commit', async () => {
    expect(await check(job({ approver: 'carol' }))).toEqual({ allowed: false, reason: 'carol is not in the approver group platform (policy abcdef1)' });
  });

  it('refuses self-approval even if the control plane sent it', async () => {
    expect(await check(job({ requester: 'bob', approver: 'bob' }))).toMatchObject({ allowed: false });
  });

  it('refuses a job that needs approval but has none', async () => {
    const { approver: _a, ...rest } = job();
    expect(await check(rest as Job)).toEqual({ allowed: false, reason: 'Needs approval from platform (policy abcdef1)' });
  });

  it('refuses a job outside policy (a forged job)', async () => {
    expect(await check(job({ params: { repository: 'payments-api', role: 'admin', duration_ms: 8 * 3_600_000 } }))).toMatchObject({ allowed: false });
  });

  it('allows emergency within the cap without an approver', async () => {
    const { approver: _a, ...rest } = job({ requester: 'olu', params: { repository: 'x', role: 'write', duration_ms: 3_600_000, emergency: true } });
    expect(await check(rest as Job)).toEqual({ allowed: true });
  });

  it('allows removing temporary access', async () => {
    expect(await check(job({ type: 'remove_temporary_access', params: { repository: 'x' } }))).toEqual({ allowed: true });
  });
});

describe('GitHubPolicySource', () => {
  function source(responses: Record<string, { status: number; body: string }>) {
    const seen: string[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      seen.push(`${u} ${(init?.headers as Record<string, string>).accept}`);
      const path = u.replace('https://api.github.com', '');
      const r = responses[path] ?? { status: 404, body: '' };
      return new Response(r.body, { status: r.status });
    }) as typeof fetch;
    return { seen, src: new GitHubPolicySource({ owner: 'acme', repo: 'policy', branch: 'main', path: 'policy.yaml', token: async () => 't0k', fetch: fake }) };
  }

  it('reads the branch commit, then the file at that exact commit', async () => {
    const { src, seen } = source({
      '/repos/acme/policy/commits/main': { status: 200, body: 'abc123\n' },
      '/repos/acme/policy/contents/policy.yaml?ref=abc123': { status: 200, body: 'version: 1\n' },
    });
    expect(await src.fetch()).toEqual({ text: 'version: 1\n', commitSha: 'abc123' });
    expect(seen).toEqual([
      'https://api.github.com/repos/acme/policy/commits/main application/vnd.github.sha',
      'https://api.github.com/repos/acme/policy/contents/policy.yaml?ref=abc123 application/vnd.github.raw+json',
    ]);
  });

  it('reports protection only when an active rule requires pull requests', async () => {
    const protectedSrc = source({ '/repos/acme/policy/rules/branches/main': { status: 200, body: JSON.stringify([{ type: 'deletion' }, { type: 'pull_request' }]) } });
    expect(await protectedSrc.src.protection()).toEqual({ protected: true, detail: 'active rules: deletion, pull_request' });
    const weak = source({ '/repos/acme/policy/rules/branches/main': { status: 200, body: JSON.stringify([{ type: 'deletion' }]) } });
    expect(await weak.src.protection()).toMatchObject({ protected: false });
    const free = source({ '/repos/acme/policy/rules/branches/main': { status: 403, body: '{}' } });
    expect(await free.src.protection()).toEqual({ protected: false, detail: 'could not read branch rules: HTTP 403' });
  });
});
