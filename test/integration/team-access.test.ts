/**
 * S2-01 and S2-02 against the real test organization: team membership and
 * repository access through the real executor and recorder, with a scratch
 * settings repository and a scratch target repository. After each access
 * change the safe-settings file must match GitHub. Needs REPOGATE_IT_* (see
 * github.test.ts), a team `platform-team` and a second account
 * `REPOGATE_IT_MEMBER` (default repogate-test-user) in the organization.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { afterAll, describe, expect, it } from 'vitest';
import { GitHubExecutor } from '../../src/agent/executor.js';
import { OctokitOperations, ProtectedTargets } from '../../src/agent/operations.js';
import { GitHubRecorder } from '../../src/agent/recorder.js';
import { newJob, type JobType } from '../../src/core/job.js';
import { installationClient, type GitHubClient } from '../../src/github/client.js';
import { captureLogger } from '../helpers.js';

const env = process.env;
const key = env.REPOGATE_IT_PRIVATE_KEY ?? (env.REPOGATE_IT_PRIVATE_KEY_PATH ? readFileSync(env.REPOGATE_IT_PRIVATE_KEY_PATH, 'utf8') : undefined);
const configured = Boolean(env.REPOGATE_IT_ORG && env.REPOGATE_IT_APP_ID && key);
const MEMBER = env.REPOGATE_IT_MEMBER ?? 'repogate-test-user';
const TEAM = 'platform-team';

describe.skipIf(!configured)('team membership and repository access, live', () => {
  const org = env.REPOGATE_IT_ORG!;
  const suffix = randomBytes(3).toString('hex');
  const settingsRepo = `repogate-it-settings-${suffix}`;
  const target = `repogate-it-target-${suffix}`;
  const { logger } = captureLogger('info');
  let client: GitHubClient;
  let operations: OctokitOperations;
  let executor: GitHubExecutor;
  let n = 0;

  const run = (type: JobType, params: Record<string, string>) => executor.execute(newJob({ id: `it-${suffix}-${++n}`, idempotencyKey: `it-${suffix}-${n}`, type, params, requester: 'integration-test', approver: 'integration-approver' }));

  const fileAccess = async () => {
    const res = await client.request('GET /repos/{owner}/{repo}/contents/{path}', { owner: org, repo: settingsRepo, path: `.github/repos/${target}.yml`, headers: { accept: 'application/vnd.github.raw+json' } });
    const text = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data as unknown as ArrayBuffer);
    const doc = parse(text) as { collaborators?: Array<{ username: string; permission: string }>; teams?: Array<{ name: string; permission: string }> };
    return {
      people: Object.fromEntries((doc.collaborators ?? []).map((c) => [c.username.toLowerCase(), c.permission])),
      teams: Object.fromEntries((doc.teams ?? []).map((t) => [t.name, t.permission])),
    };
  };
  const githubAccess = async () => {
    const access = await operations.repositoryAccess(target);
    return {
      people: Object.fromEntries(access.collaborators.map((c) => [c.username.toLowerCase(), c.permission])),
      teams: Object.fromEntries(access.teams.map((t) => [t.name, t.permission])),
    };
  };

  afterAll(async () => {
    await operations?.removeTeamMember({ team: TEAM, username: MEMBER }).catch(() => undefined);
    await operations?.deleteRepository(target).catch(() => undefined);
    // The settings repository is protected from RepoGate's operations by design, so delete it directly.
    await client?.request('DELETE /repos/{owner}/{repo}', { owner: org, repo: settingsRepo }).catch(() => undefined);
  });

  it('sets up', async () => {
    client = await installationClient({ appId: env.REPOGATE_IT_APP_ID!, privateKey: key!, org, logger });
    operations = new OctokitOperations({ client, org, protectedTargets: new ProtectedTargets([settingsRepo]) });
    await client.request('POST /orgs/{org}/repos', { org, name: settingsRepo, visibility: 'private', auto_init: true });
    await client.request('POST /orgs/{org}/repos', { org, name: target, visibility: 'private', auto_init: true });
    const recorder = new GitHubRecorder({ client, owner: org, repo: settingsRepo, branch: 'main', logger, currentAccess: (r) => operations.repositoryAccess(r) });
    executor = new GitHubExecutor({ operations, recorder, protectedTargets: new ProtectedTargets([settingsRepo]), logger });
  }, 60_000);

  it('adds and removes a person from a team; removing again says nothing changed', async () => {
    await run('add_team_member', { team: TEAM, username: MEMBER, role: 'member' });
    expect((await operations.teamMembership({ team: TEAM, username: MEMBER }))?.role).toBe('member');
    await run('remove_team_member', { team: TEAM, username: MEMBER });
    expect(await operations.teamMembership({ team: TEAM, username: MEMBER })).toBeUndefined();
    expect((await run('remove_team_member', { team: TEAM, username: MEMBER })).detail).toBe(`${MEMBER} is not in team ${TEAM}, so nothing was changed.`);
  }, 60_000);

  it('gives a person and a team access, changes a role, removes both; the file matches GitHub after each step', async () => {
    const steps: Array<[string, JobType, Record<string, string>]> = [
      ['person write', 'add_collaborator', { repository: target, username: MEMBER, role: 'write' }],
      ['team read', 'grant_team_repository', { repository: target, team: TEAM, role: 'read' }],
      ['person triage', 'add_collaborator', { repository: target, username: MEMBER, role: 'triage' }],
      ['remove person', 'remove_collaborator', { repository: target, username: MEMBER }],
      ['remove team', 'revoke_team_repository', { repository: target, team: TEAM }],
    ];
    for (const [label, type, params] of steps) {
      const r = await run(type, params);
      expect(r.commitSha, label).toBeDefined();
      expect(await fileAccess(), label).toEqual(await githubAccess());
    }
  }, 180_000);

  it('archives the repository; a second archive says nothing changed (S2-09)', async () => {
    const r = await run('archive_repository', { repository: target });
    expect(r.commitSha).toBeDefined();
    expect(await operations.isArchived(target)).toBe(true);
    const res = await client.request('GET /repos/{owner}/{repo}/contents/{path}', { owner: org, repo: settingsRepo, path: `.github/repos/${target}.yml`, headers: { accept: 'application/vnd.github.raw+json' } });
    const text = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data as unknown as ArrayBuffer);
    expect((parse(text) as { repository: { archived?: boolean } }).repository.archived).toBe(true);
    expect((await run('archive_repository', { repository: target })).detail).toBe(`${target} is already archived, so nothing was changed.`);
  }, 60_000);
});
