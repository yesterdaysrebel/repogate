import { generateKeyPairSync } from 'node:crypto';
import { Octokit } from 'octokit';
import { describe, expect, it } from 'vitest';
import { Agent } from '../src/agent/agent.js';
import { GitHubExecutor, type Recorder } from '../src/agent/executor.js';
import { OctokitOperations, OperationError, ProtectedTargets } from '../src/agent/operations.js';
import { clientOptions, installationClient } from '../src/github/client.js';
import { newJob, type Job } from '../src/core/job.js';
import { InMemoryJobQueue } from '../src/core/queue.js';
import { FakeGitHub } from './fakes/github.js';
import { captureLogger } from './helpers.js';

const protectedTargets = new ProtectedTargets(['repogate-policy', 'admin']);

function ops(gh = new FakeGitHub()) {
  const { logger, raw } = captureLogger();
  const client = new Octokit({ auth: gh.token, ...clientOptions(logger, { fetch: gh.fetch, retryAfterBaseValue: 1, throttle: false }) });
  return { gh, raw, operations: new OctokitOperations({ client, org: gh.org, protectedTargets }) };
}

describe('OctokitOperations.createRepository', () => {
  it('creates a repository, and a second call is a success with no second repository', async () => {
    const { gh, operations } = ops();
    expect(await operations.createRepository({ name: 'billing', visibility: 'private' })).toEqual({ outcome: 'created', url: 'https://github.com/acme/billing' });
    expect(await operations.createRepository({ name: 'billing', visibility: 'private' })).toEqual({ outcome: 'already_exists', url: 'https://github.com/acme/billing' });
    expect(gh.repos.size).toBe(1);
    expect(gh.count('POST', '/orgs/acme/repos')).toBe(1);
  });

  it('fails if the repository exists with different settings', async () => {
    const { gh, operations } = ops();
    gh.repos.set('billing', { name: 'billing', visibility: 'public' });
    await expect(operations.createRepository({ name: 'billing', visibility: 'private' })).rejects.toThrow('already exists as public, not private');
  });

  it('retries a 5xx and succeeds', async () => {
    const { gh, operations } = ops();
    gh.fail({ method: 'POST', path: '/orgs/acme/repos', status: 502, times: 2 });
    expect((await operations.createRepository({ name: 'billing', visibility: 'private' })).outcome).toBe('created');
    expect(gh.count('POST', '/orgs/acme/repos')).toBe(3);
  });

  it('treats a retried create whose first attempt succeeded as success', async () => {
    const { gh, operations } = ops();
    gh.fail({ method: 'POST', path: '/orgs/acme/repos', status: 502, times: 1, afterApplying: true });
    expect((await operations.createRepository({ name: 'billing', visibility: 'private' })).outcome).toBe('already_exists');
    expect(gh.repos.size).toBe(1);
  });

  it('does not retry a 422', async () => {
    const { gh, operations } = ops();
    gh.fail({ method: 'POST', path: '/orgs/acme/repos', status: 422, times: 5 });
    await expect(operations.createRepository({ name: 'billing', visibility: 'private' })).rejects.toBeInstanceOf(OperationError);
    expect(gh.count('POST', '/orgs/acme/repos')).toBe(1);
  });

  it('gives up after 3 retries of a 5xx', async () => {
    const { gh, operations } = ops();
    gh.fail({ method: 'POST', path: '/orgs/acme/repos', status: 503, times: 10 });
    await expect(operations.createRepository({ name: 'billing', visibility: 'private' })).rejects.toMatchObject({ status: 503 });
    expect(gh.count('POST', '/orgs/acme/repos')).toBe(4);
  });

  it('refuses the policy and settings repositories without calling GitHub', async () => {
    const { gh, operations } = ops();
    await expect(operations.createRepository({ name: 'Repogate-Policy', visibility: 'private' })).rejects.toThrow('does not change its own policy or settings repository');
    await expect(operations.deleteRepository('admin')).rejects.toBeInstanceOf(OperationError);
    expect(gh.requests).toHaveLength(0);
  });

  it('deletes, and deleting again is not_found', async () => {
    const { gh, operations } = ops();
    gh.repos.set('tmp', { name: 'tmp', visibility: 'private' });
    expect(await operations.deleteRepository('tmp')).toEqual({ outcome: 'deleted' });
    expect(await operations.deleteRepository('tmp')).toEqual({ outcome: 'not_found' });
  });
});

describe('GitHubExecutor', () => {
  const job = (params: Record<string, unknown>, type: Job['type'] = 'create_repository') =>
    newJob({ id: 'j1', idempotencyKey: 'k1', type, params, requester: 'alice', approver: 'bob' });

  function setup(recorder: Recorder = { record: async () => ({ commitSha: 'c0ffee1234' }) }) {
    const o = ops();
    const order: string[] = [];
    const wrapped: Recorder = {
      record: async (j) => {
        order.push('record');
        return recorder.record(j);
      },
    };
    const realCreate = o.operations.createRepository.bind(o.operations);
    o.operations.createRepository = async (input) => {
      order.push('apply');
      return realCreate(input);
    };
    const executor = new GitHubExecutor({ operations: o.operations, recorder: wrapped, protectedTargets, logger: captureLogger().logger });
    return { ...o, executor, order };
  }

  it('records first, then applies, and returns the commit', async () => {
    const s = setup();
    expect(await s.executor.execute(job({ name: 'billing', visibility: 'private' }))).toEqual({ commitSha: 'c0ffee1234', links: { repository: 'https://github.com/acme/billing' } });
    expect(s.order).toEqual(['record', 'apply']);
    expect(s.gh.repos.has('billing')).toBe(true);
  });

  it('does not touch GitHub when recording fails, and fails the job', async () => {
    const s = setup({ record: async () => Promise.reject(new Error('push rejected')) });
    await expect(s.executor.execute(job({ name: 'billing', visibility: 'private' }))).rejects.toThrow('nothing was changed: push rejected');
    expect(s.order).toEqual(['record']);
    expect(s.gh.requests).toHaveLength(0);
  });

  it('says the change is recorded when GitHub then fails', async () => {
    const s = setup();
    s.gh.repos.set('billing', { name: 'billing', visibility: 'public' });
    await expect(s.executor.execute(job({ name: 'billing', visibility: 'private' }))).rejects.toThrow(/^Recorded in c0ffee1, but the GitHub change failed/);
  });

  it('refuses organization-role changes before recording anything', async () => {
    const s = setup();
    await expect(s.executor.execute(job({ team: 'core', username: 'mallory', organization_role: 'admin' }, 'add_team_member'))).rejects.toThrow('does not change organization roles');
    await expect(s.executor.execute(job({ team: 'core', username: 'mallory', role: 'owner' }, 'add_team_member'))).rejects.toThrow('Team role owner is not allowed');
    expect(s.order).toEqual([]);
  });

  it('refuses jobs that target the policy or settings repository before recording anything', async () => {
    const s = setup();
    await expect(s.executor.execute(job({ repository: 'repogate-policy', username: 'x', role: 'admin' }, 'add_collaborator'))).rejects.toThrow('own policy or settings repository');
    await expect(s.executor.execute(job({ name: 'ADMIN', visibility: 'private' }))).rejects.toThrow('own policy or settings repository');
    expect(s.order).toEqual([]);
  });
});

describe('the same create job twice', () => {
  it('gives one repository and two successes, whether or not the agent remembers the first run', async () => {
    const s = (() => {
      const o = ops();
      return { ...o, executor: new GitHubExecutor({ operations: o.operations, recorder: { record: async () => ({ commitSha: 'abc1234' }) }, protectedTargets, logger: captureLogger().logger }) };
    })();
    const make = () => new Agent({ queue: new InMemoryJobQueue(), policy: { check: async () => ({ allowed: true }) }, executor: s.executor, logger: captureLogger().logger });
    const createJob = newJob({ id: 'j1', idempotencyKey: 'k1', type: 'create_repository', params: { name: 'billing', visibility: 'private' }, requester: 'alice' });

    const agent = make();
    const first = await agent.handle(createJob);
    const repeat = await agent.handle({ ...createJob, id: 'j1-redelivered' }); // remembered by idempotency key
    const afterRestart = await make().handle(createJob); // new agent: GitHub state decides

    expect([first.status, repeat.status, afterRestart.status]).toEqual(['applied', 'applied', 'applied']);
    expect(s.gh.repos.size).toBe(1);
    expect(s.gh.count('POST', '/orgs/acme/repos')).toBe(1);
  });
});

describe('secrets in logs', () => {
  it('never logs the installation token or the private key, even when requests fail', async () => {
    const gh = new FakeGitHub();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const { logger, raw } = captureLogger('trace');
    const client = await installationClient({ appId: '1', privateKey, org: 'acme', logger, overrides: { fetch: gh.fetch, retryAfterBaseValue: 1, throttle: false } });
    // The real token was used on the wire...
    gh.fail({ method: 'POST', path: '/orgs/acme/repos', status: 500, times: 1 });
    const operations = new OctokitOperations({ client, org: 'acme', protectedTargets });
    await operations.createRepository({ name: 'billing', visibility: 'private' }).catch(() => undefined);
    await operations.createRepository({ name: 'billing', visibility: 'public' }).catch(() => undefined);
    expect(gh.requests.some((r) => r.authorization?.includes(gh.token))).toBe(true);

    // ...but never in the logs.
    const keyBody = privateKey.split('\n')[1]!;
    expect(raw.length).toBeGreaterThan(0);
    for (const line of raw) {
      expect(line).not.toContain(gh.token);
      expect(line).not.toContain(keyBody);
    }
  }, 20_000);
});
