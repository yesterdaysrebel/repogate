import { Octokit } from 'octokit';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { assertPathAllowed, commitMessage, GitHubRecorder, PathNotAllowedError } from '../src/agent/recorder.js';
import { collaboratorPermission, restorePrevious, setCollaborator, setTeam } from '../src/agent/settings-files.js';
import { newJob, type Job } from '../src/core/job.js';
import { clientOptions } from '../src/github/client.js';
import { FakeGitRepo } from './fakes/git.js';
import { captureLogger } from './helpers.js';

function setup(repo = new FakeGitRepo()) {
  const { logger } = captureLogger();
  const client = new Octokit({ auth: 'ghs_test', ...clientOptions(logger, { fetch: repo.fetch, retryAfterBaseValue: 1, throttle: false }) });
  return { repo, recorder: new GitHubRecorder({ client, owner: 'acme', repo: 'admin', branch: 'main', logger }) };
}

const createJob = (name: string, over: Partial<Job> = {}): Job => ({
  ...newJob({ id: `job-${name}`, idempotencyKey: `key-${name}`, type: 'create_repository', params: { name, visibility: 'private' }, requester: 'alice', approver: 'bob', approvedAt: '2026-11-17T10:00:00.000Z' }, new Date('2026-11-17T10:00:00Z')),
  ...over,
});

describe('allowed paths', () => {
  it.each(['.github/repos/billing.yml', 'repogate/audit/2026/11/17/job-1.yaml', 'repogate/ledger/2027/01/tg_1.yaml'])('allows %s', (p) => {
    expect(() => assertPathAllowed(p)).not.toThrow();
  });

  it.each([
    '.github/settings.yml',
    '.github/suborgs/team.yml',
    '.github/workflows/ci.yml',
    'policy.yaml',
    'README.md',
    '.github/repos/../settings.yml',
    '/.github/repos/x.yml',
    'repogate/audit/../../.github/settings.yml',
    'repogate/other/x.yaml',
    '.github/repos/sub/dir.yml',
  ])('refuses %s', (p) => {
    expect(() => assertPathAllowed(p)).toThrow(PathNotAllowedError);
  });

  it('refuses the whole commit if any path is outside the list, and writes nothing', async () => {
    const { repo, recorder } = setup();
    const before = repo.head;
    await expect(recorder.commit('bad', async () => [{ path: '.github/repos/ok.yml', content: 'x' }, { path: '.github/settings.yml', content: 'y' }])).rejects.toThrow(PathNotAllowedError);
    expect(repo.head).toBe(before);
  });
});

describe('commit message', () => {
  it('has the action, target, requester, approver and job id', () => {
    const msg = commitMessage(createJob('billing'), 'acme/billing');
    expect(msg.split('\n')[0]).toBe('create_repository: acme/billing');
    expect(msg).toContain('\nRequested-by: alice\n');
    expect(msg).toContain('\nApproved-by: bob\n');
    expect(msg).toContain('\nApproved-at: 2026-11-17T10:00:00.000Z\n');
    expect(msg).toContain('\nJob: job-billing\n');
    expect(msg).toContain('\nIdempotency-Key: key-billing\n');
  });

  it('says when no approval was needed', () => {
    const { approver: _a, approvedAt: _b, ...job } = createJob('x');
    expect(commitMessage(job as Job, 't')).toContain('Approved-by: none (policy needs no approval)');
  });
});

describe('GitHubRecorder', () => {
  it('commits the safe-settings file and an audit entry in one commit', async () => {
    const { repo, recorder } = setup();
    const { commitSha } = await recorder.record(createJob('billing'));

    expect(repo.head).toBe(commitSha);
    expect(repo.log()).toHaveLength(2);
    expect(parse(repo.files.get('.github/repos/billing.yml')!)).toEqual({ repository: { name: 'billing', visibility: 'private' } });
    const audit = parse(repo.files.get('repogate/audit/2026/11/17/job-billing.yaml')!);
    expect(audit).toMatchObject({ version: 1, job: 'job-billing', action: 'create_repository', requested_by: 'alice', approved_by: 'bob' });
    expect(repo.commits.get(commitSha)!.message).toContain('Requested-by: alice');
  });

  it('returns the earlier commit for a redelivered job instead of committing again', async () => {
    const { repo, recorder } = setup();
    const first = await recorder.record(createJob('billing'));
    const again = await recorder.record({ ...createJob('billing'), id: 'job-billing' });
    expect(again).toEqual(first);
    expect(repo.log()).toHaveLength(2);
  });

  it('leaves an existing safe-settings file alone and still records the audit entry', async () => {
    const repo = new FakeGitRepo('acme', 'admin', 'main', { '.github/repos/billing.yml': '# hand-written\nrepository:\n  name: billing\n' });
    const { recorder } = setup(repo);
    await recorder.record(createJob('billing'));
    expect(repo.files.get('.github/repos/billing.yml')).toBe('# hand-written\nrepository:\n  name: billing\n');
    expect([...repo.files.keys()].some((k) => k.startsWith('repogate/audit/'))).toBe(true);
  });

  it('two concurrent commits both land', async () => {
    const repo = new FakeGitRepo();
    repo.latencyMs = 5;
    const a = setup(repo).recorder;
    const b = setup(repo).recorder;
    const [ra, rb] = await Promise.all([a.record(createJob('alpha')), b.record(createJob('beta'))]);
    expect(ra.commitSha).not.toBe(rb.commitSha);
    expect(repo.log()).toHaveLength(3);
    expect(repo.files.has('.github/repos/alpha.yml')).toBe(true);
    expect(repo.files.has('.github/repos/beta.yml')).toBe(true);
  });

  it('rebuilds on top of a commit someone else pushed meanwhile', async () => {
    const repo = new FakeGitRepo();
    const { recorder } = setup(repo);
    let pushed = false;
    await recorder.commit('mine', async () => {
      if (!pushed) {
        pushed = true;
        repo.pushOther('.github/repos/theirs.yml', 'repository:\n  name: theirs\n');
      }
      return [{ path: '.github/repos/mine.yml', content: 'repository:\n  name: mine\n' }];
    });
    expect(repo.files.has('.github/repos/theirs.yml')).toBe(true);
    expect(repo.files.has('.github/repos/mine.yml')).toBe(true);
  });
});

describe('safe-settings file edits', () => {
  const base = '# Team-owned settings; edit by pull request.\nrepository:\n  name: payments-api\ncollaborators:\n  - username: carol\n    permission: pull # read-only\n';

  it('adds and changes a collaborator, keeping comments and other entries', () => {
    const added = setCollaborator(base, 'alice', 'push');
    expect(added).toContain('# Team-owned settings; edit by pull request.');
    expect(added).toContain('# read-only');
    expect(collaboratorPermission(added, 'alice')).toBe('push');
    expect(collaboratorPermission(added, 'carol')).toBe('pull');
    expect(collaboratorPermission(setCollaborator(added, 'ALICE', 'maintain'), 'alice')).toBe('maintain');
  });

  it('on expiry, restores the earlier permission instead of removing the person (spike S3 case 4b)', () => {
    const granted = setCollaborator(base, 'carol', 'push'); // temporary write over carol's read
    const expired = restorePrevious(granted, 'carol', 'pull');
    expect(collaboratorPermission(expired, 'carol')).toBe('pull');
  });

  it('on expiry, removes the entry only when there was no earlier access', () => {
    const granted = setCollaborator(base, 'alice', 'push');
    const expired = restorePrevious(granted, 'alice', undefined);
    expect(collaboratorPermission(expired, 'alice')).toBeUndefined();
    expect(collaboratorPermission(expired, 'carol')).toBe('pull');
  });

  it('creates the teams list when missing', () => {
    expect(parse(setTeam('repository:\n  name: x\n', 'core', 'push'))).toEqual({ repository: { name: 'x' }, teams: [{ name: 'core', permission: 'push' }] });
  });

  it('refuses to edit a file with YAML errors', () => {
    expect(() => setCollaborator('repository: [unclosed\n', 'alice', 'push')).toThrow(/YAML errors/);
  });
});
