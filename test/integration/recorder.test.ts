/**
 * Recorder against a real GitHub test organization (see github.test.ts for the
 * settings). Creates a scratch settings repository, records into it, checks
 * the commits are signed (verified) and that concurrent commits both land,
 * then deletes the repository. The test app needs Contents: write as well as
 * the access app's permissions.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { OctokitOperations, ProtectedTargets } from '../../src/agent/operations.js';
import { GitHubRecorder } from '../../src/agent/recorder.js';
import { newJob } from '../../src/core/job.js';
import { installationClient, type GitHubClient } from '../../src/github/client.js';
import { captureLogger } from '../helpers.js';

const env = process.env;
const key = env.REPOGATE_IT_PRIVATE_KEY ?? (env.REPOGATE_IT_PRIVATE_KEY_PATH ? readFileSync(env.REPOGATE_IT_PRIVATE_KEY_PATH, 'utf8') : undefined);
const configured = Boolean(env.REPOGATE_IT_ORG && env.REPOGATE_IT_APP_ID && key);

describe.skipIf(!configured)('recorder integration', () => {
  const org = env.REPOGATE_IT_ORG!;
  const repo = `repogate-it-settings-${randomBytes(3).toString('hex')}`;
  const { logger } = captureLogger('info');
  let client: GitHubClient;
  let operations: OctokitOperations;

  afterAll(async () => {
    await operations?.deleteRepository(repo).catch(() => undefined);
  });

  it('records two concurrent jobs as two signed commits', async () => {
    client = await installationClient({ appId: env.REPOGATE_IT_APP_ID!, privateKey: key!, org, logger });
    operations = new OctokitOperations({ client, org, protectedTargets: new ProtectedTargets([]) });
    await client.request('POST /orgs/{org}/repos', { org, name: repo, visibility: 'private', auto_init: true });

    const recorder = () => new GitHubRecorder({ client, owner: org, repo, branch: 'main', logger });
    const job = (name: string) => newJob({ id: `it-${name}`, idempotencyKey: `it-${name}`, type: 'create_repository', params: { name, visibility: 'private' }, requester: 'integration-test', approver: 'integration-approver' });
    const [a, b] = await Promise.all([recorder().record(job('alpha')), recorder().record(job('beta'))]);
    expect(a.commitSha).not.toBe(b.commitSha);

    for (const sha of [a.commitSha, b.commitSha]) {
      const { data } = await client.request('GET /repos/{owner}/{repo}/git/commits/{commit_sha}', { owner: org, repo, commit_sha: sha });
      expect(data.verification?.verified, `commit ${sha} verified`).toBe(true);
      expect(data.message).toContain('Requested-by: integration-test');
    }
    for (const name of ['alpha', 'beta']) {
      const { data } = await client.request('GET /repos/{owner}/{repo}/contents/{path}', { owner: org, repo, path: `.github/repos/${name}.yml` });
      expect(Array.isArray(data)).toBe(false);
    }

    // Redelivery returns the same commit.
    expect(await recorder().record(job('alpha'))).toEqual(a);
  }, 120_000);
});
