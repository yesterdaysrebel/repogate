/**
 * Integration tests against a real GitHub test organization. They run on a
 * schedule and by hand (`npm run test:integration`), never on pull requests.
 *
 * Needs one test GitHub App that stands in for both RepoGate apps (record
 * 0003): Administration write, Members write, Contents write, Metadata read,
 * installed on all repositories of the test organization. (In production the
 * access app has no Contents permission; the split is tested by spike S2.)
 *   REPOGATE_IT_ORG          test organization, e.g. repogate-test-team
 *   REPOGATE_IT_APP_ID       the app's ID
 *   REPOGATE_IT_PRIVATE_KEY  the app's private key (PEM), or
 *   REPOGATE_IT_PRIVATE_KEY_PATH  a file holding it
 * Without these, the tests are skipped.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { GitHubExecutor } from '../../src/agent/executor.js';
import { OctokitOperations, ProtectedTargets } from '../../src/agent/operations.js';
import { newJob } from '../../src/core/job.js';
import { installationClient } from '../../src/github/client.js';
import { captureLogger } from '../helpers.js';

const env = process.env;
const key = env.REPOGATE_IT_PRIVATE_KEY ?? (env.REPOGATE_IT_PRIVATE_KEY_PATH ? readFileSync(env.REPOGATE_IT_PRIVATE_KEY_PATH, 'utf8') : undefined);
const configured = Boolean(env.REPOGATE_IT_ORG && env.REPOGATE_IT_APP_ID && key);

describe.skipIf(!configured)('GitHub integration', () => {
  const org = env.REPOGATE_IT_ORG!;
  const name = `repogate-it-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
  const { logger, raw } = captureLogger('debug');
  const protectedTargets = new ProtectedTargets(['repogate-policy', 'admin']);
  let operations: OctokitOperations;

  afterAll(async () => {
    // Always clean up, even if a test failed.
    await operations?.deleteRepository(name).catch(() => undefined);
  });

  it('creates a repository through the executor, twice, giving one repository', async () => {
    const client = await installationClient({ appId: env.REPOGATE_IT_APP_ID!, privateKey: key!, org, logger });
    operations = new OctokitOperations({ client, org, protectedTargets });
    const executor = new GitHubExecutor({ operations, recorder: { record: async () => ({ commitSha: 'integration-test' }) }, protectedTargets, logger });
    const job = newJob({ id: name, idempotencyKey: name, type: 'create_repository', params: { name, visibility: 'private' }, requester: 'integration-test' });

    expect(await executor.execute(job)).toMatchObject({ commitSha: 'integration-test', links: { repository: `https://github.com/${org}/${name}` } });
    expect(await executor.execute(job)).toMatchObject({ commitSha: 'integration-test', links: { repository: `https://github.com/${org}/${name}` } });

    const { data } = await client.request('GET /repos/{owner}/{repo}', { owner: org, repo: name });
    expect(data.visibility).toBe('private');
  }, 60_000);

  it('deletes the repository, and a second delete is not_found', async () => {
    expect(await operations.deleteRepository(name)).toEqual({ outcome: 'deleted' });
    expect(await operations.deleteRepository(name)).toEqual({ outcome: 'not_found' });
  }, 30_000);

  it('logged no token or key', () => {
    const keyLine = key!.split('\n').find((l) => l.length > 40) ?? 'unused';
    for (const line of raw) {
      expect(line).not.toMatch(/gh[sp]_[A-Za-z0-9]{20,}/);
      expect(line).not.toContain(keyLine);
    }
  });
});
