import { RequestError } from 'octokit';
import { stringify } from 'yaml';
import type { Job } from '../core/job.js';
import type { GitHubClient } from '../github/client.js';
import type { Logger } from '../logger.js';
import type { Recorder } from './executor.js';
import { toPermission } from './executor.js';
import type { RepositoryAccess, TeamPermission } from './operations.js';
import { newRepositoryFile, seedRepositoryFile, setArchived, setCollaborator, setTeam } from './settings-files.js';

/** One file to write (`content`) or delete (`content: null`). */
export interface FileChange {
  readonly path: string;
  readonly content: string | null;
}

/**
 * Paths the recorder may write. Everything else in the settings repository,
 * including safe-settings' organization-wide `.github/settings.yml` and suborg
 * files, is refused: RepoGate only changes what a request names.
 */
const ALLOWED = [/^\.github\/repos\/[A-Za-z0-9._-]+\.yml$/, /^repogate\/(ledger|audit)\/[A-Za-z0-9._/-]+\.yaml$/];

export class PathNotAllowedError extends Error {
  constructor(path: string) {
    super(`The recorder may not write ${path}; it only writes .github/repos/<repo>.yml and repogate/ledger or repogate/audit files`);
    this.name = 'PathNotAllowedError';
  }
}

export function assertPathAllowed(path: string): void {
  const clean = !path.startsWith('/') && !path.split('/').some((part) => part === '..' || part === '.' || part === '');
  if (!clean || !ALLOWED.some((re) => re.test(path))) throw new PathNotAllowedError(path);
}

/** Commit message: action and target, then trailers for requester, approver and job. */
export function commitMessage(job: Job, target: string): string {
  const trailers = [
    `Requested-by: ${job.requester}`,
    `Approved-by: ${job.approver ?? 'none (policy needs no approval)'}`,
    ...(job.approvedAt ? [`Approved-at: ${job.approvedAt}`] : []),
    `Job: ${job.id}`,
    `Idempotency-Key: ${job.idempotencyKey}`,
  ];
  return `${job.type}: ${target}\n\nRecorded by RepoGate before the change is applied.\n\n${trailers.join('\n')}\n`;
}

/**
 * What GitHub has now for the thing a job changes, after the change failed to
 * apply. A revert makes the record match it (S2-04).
 */
export interface GitHubNow {
  /** Repository access jobs: the person's or team's permission now, if any. */
  readonly permission?: TeamPermission;
  /** Repository creation: whether the repository exists, and the owning team's permission on it. */
  readonly repositoryExists?: boolean;
  readonly owningTeamPermission?: TeamPermission;
  /** Archive jobs: whether the repository is archived now. */
  readonly archived?: boolean;
}

/** Dated by the job's creation, which is the same on every delivery, so a redelivered job finds its entry. */
function auditPath(job: Job): string {
  const d = job.createdAt;
  const safeId = job.id.replace(/[^A-Za-z0-9._-]/g, '_');
  return `repogate/audit/${d.slice(0, 4)}/${d.slice(5, 7)}/${d.slice(8, 10)}/${safeId}.yaml`;
}

function auditEntry(job: Job, now: Date): string {
  return stringify({
    version: 1, // record 0006
    job: job.id,
    idempotency_key: job.idempotencyKey,
    action: job.type,
    params: job.params,
    requested_by: job.requester,
    approved_by: job.approver ?? null,
    approved_at: job.approvedAt ?? null,
    policy_commit_seen: job.policyCommitSeen ?? null,
    recorded_at: now.toISOString(),
  });
}

const isStatus = (e: unknown, ...statuses: number[]) => e instanceof RequestError && statuses.includes(e.status);

/**
 * Commits each job to the settings repository through the GitHub API, as the
 * settings app. GitHub signs commits an app makes this way. Commits go
 * straight to the branch (record 0002: the settings branch takes direct
 * commits; only the policy branch requires review).
 */
export class GitHubRecorder implements Recorder {
  constructor(
    private readonly options: {
      client: GitHubClient;
      owner: string;
      repo: string;
      branch: string;
      logger: Logger;
      now?: () => Date;
      /** Attempts when someone else committed first. */
      maxAttempts?: number;
      /** A repository's current direct collaborators and teams, to seed a missing safe-settings file. */
      currentAccess?: (repository: string) => Promise<RepositoryAccess>;
    },
  ) {}

  async record(job: Job): Promise<{ commitSha: string }> {
    const now = this.options.now?.() ?? new Date();
    const audit = auditPath(job);

    // Redelivered job: the audit file for this job is already there.
    const earlier = await this.commitTouching(audit);
    if (earlier) {
      this.options.logger.info({ jobId: job.id, commitSha: earlier }, 'job already recorded');
      return { commitSha: earlier };
    }

    const { target, build } = this.plan(job);
    const sha = await this.commit(commitMessage(job, target), async (read) => [
      ...(await build(read)),
      { path: audit, content: auditEntry(job, now) },
    ]);
    return { commitSha: sha };
  }

  /**
   * Undoes a recorded change that could not be applied: sets the job's entry
   * in the safe-settings file back to what GitHub has now, and adds a
   * "reverted" audit entry. Not a `git revert`: other commits may have touched
   * the same file since, and GitHub's current state is the truth to restore.
   * A second call for the same job returns the first revert's commit.
   */
  async revert(job: Job, revertsSha: string, reason: string, now: GitHubNow): Promise<{ commitSha: string }> {
    const audit = auditPath(job).replace(/\.yaml$/, '-reverted.yaml');
    const earlier = await this.commitTouching(audit);
    if (earlier) return { commitSha: earlier };

    const p = job.params;
    const at = this.options.now?.() ?? new Date();
    const entry = stringify({ version: 1, job: job.id, reverted: true, reverts_commit: revertsSha, reason, recorded_at: at.toISOString() });
    const message = `revert ${job.type}: ${this.options.owner}/${String(p.repository ?? p.name ?? p.team ?? '')}\n\nThe change could not be applied on GitHub, so the record is set back to what GitHub has.\nReason: ${reason}\n\nReverts: ${revertsSha}\nJob: ${job.id}\n`;

    const sha = await this.commit(message, async (read) => {
      const changes: FileChange[] = [];
      switch (job.type) {
        case 'add_collaborator':
        case 'remove_collaborator':
        case 'grant_team_repository':
        case 'revoke_team_repository': {
          const path = `.github/repos/${String(p.repository)}.yml`;
          const text = await read(path);
          if (text !== undefined) {
            const next = job.type.includes('collaborator') ? setCollaborator(text, String(p.username), now.permission) : setTeam(text, String(p.team), now.permission);
            if (next !== text) changes.push({ path, content: next });
          }
          break;
        }
        case 'create_repository': {
          const path = `.github/repos/${String(p.name)}.yml`;
          const text = await read(path);
          if (text !== undefined) {
            if (!now.repositoryExists) changes.push({ path, content: null });
            else if (typeof p.team === 'string' && p.team) {
              const next = setTeam(text, p.team, now.owningTeamPermission);
              if (next !== text) changes.push({ path, content: next });
            }
          }
          break;
        }
        case 'archive_repository': {
          const path = `.github/repos/${String(p.repository)}.yml`;
          const text = await read(path);
          if (text !== undefined) {
            const next = setArchived(text, Boolean(now.archived));
            if (next !== text) changes.push({ path, content: next });
          }
          break;
        }
        default:
          // Team membership and audit-only jobs have no settings file to undo.
          break;
      }
      return [...changes, { path: audit, content: entry }];
    });
    return { commitSha: sha };
  }

  /** What a job writes. `read` returns a file's text at the commit being built on. */
  private plan(job: Job): { target: string; build: (read: (p: string) => Promise<string | undefined>) => Promise<FileChange[]> } {
    const p = job.params;
    const target = `${this.options.owner}/${String(p.name ?? p.repository ?? p.team ?? '')}`;
    switch (job.type) {
      case 'create_repository':
        return {
          target,
          build: async (read) => {
            const path = `.github/repos/${String(p.name)}.yml`;
            const existing = await read(path);
            // Already described (for example by a person): leave it as it is.
            if (existing !== undefined) return [];
            return [
              {
                path,
                content: newRepositoryFile({
                  name: String(p.name),
                  visibility: String(p.visibility),
                  ...(typeof p.description === 'string' && { description: p.description }),
                  ...(typeof p.team === 'string' && p.team && { team: p.team }),
                }),
              },
            ];
          },
        };
      case 'add_collaborator':
      case 'remove_collaborator':
      case 'grant_team_repository':
      case 'revoke_team_repository': {
        const repo = String(p.repository);
        const adding = job.type === 'add_collaborator' || job.type === 'grant_team_repository';
        const permission = adding ? toPermission(p.role) : undefined;
        const who = job.type.includes('collaborator') ? String(p.username) : `team ${String(p.team)}`;
        return {
          target: `${this.options.owner}/${repo} (${adding ? `${who}: ${permission}` : `remove ${who}`})`,
          build: async (read) => {
            const path = `.github/repos/${repo}.yml`;
            let text = await read(path);
            if (text === undefined) {
              if (!this.options.currentAccess) throw new Error(`No safe-settings file for ${repo}, and current access cannot be read to start one`);
              text = seedRepositoryFile(repo, await this.options.currentAccess(repo));
            }
            const next = job.type.includes('collaborator') ? setCollaborator(text, String(p.username), permission) : setTeam(text, String(p.team), permission);
            return next === text ? [] : [{ path, content: next }];
          },
        };
      }
      case 'archive_repository': {
        const repo = String(p.repository);
        return {
          target: `${this.options.owner}/${repo}`,
          build: async (read) => {
            const path = `.github/repos/${repo}.yml`;
            let text = await read(path);
            if (text === undefined) {
              if (!this.options.currentAccess) throw new Error(`No safe-settings file for ${repo}, and current access cannot be read to start one`);
              text = seedRepositoryFile(repo, await this.options.currentAccess(repo));
            }
            const next = setArchived(text, true);
            return next === text ? [] : [{ path, content: next }];
          },
        };
      }
      case 'add_team_member':
      case 'remove_team_member':
        // safe-settings does not manage team membership; the audit entry and
        // the commit are the record (record 0006).
        return { target: `${this.options.owner}/${String(p.team)} (${job.type === 'add_team_member' ? `add ${String(p.username)} as ${p.role === 'maintainer' ? 'maintainer' : 'member'}` : `remove ${String(p.username)}`})`, build: async () => [] };
      default:
        // Audit only (record_decision, and actions not built yet).
        return { target, build: async () => [] };
    }
  }

  /**
   * Builds a commit from `changes` on the branch head and moves the branch to
   * it. If the branch moved meanwhile (someone else committed), it rebuilds
   * on the new head and tries again.
   */
  async commit(message: string, changes: (read: (path: string) => Promise<string | undefined>) => Promise<FileChange[]>): Promise<string> {
    const { client, owner, repo, branch, logger } = this.options;
    const attempts = this.options.maxAttempts ?? 5;
    for (let attempt = 1; ; attempt++) {
      const { data: ref } = await client.request('GET /repos/{owner}/{repo}/git/ref/{ref}', { owner, repo, ref: `heads/${branch}` });
      const head = ref.object.sha;
      const files = await changes((path) => this.readAt(path, head));
      for (const f of files) assertPathAllowed(f.path);

      const { data: headCommit } = await client.request('GET /repos/{owner}/{repo}/git/commits/{commit_sha}', { owner, repo, commit_sha: head });
      const { data: tree } = await client.request('POST /repos/{owner}/{repo}/git/trees', {
        owner,
        repo,
        base_tree: headCommit.tree.sha,
        tree: files.map((f) => (f.content === null ? { path: f.path, mode: '100644' as const, type: 'blob' as const, sha: null } : { path: f.path, mode: '100644' as const, type: 'blob' as const, content: f.content })),
      });
      const { data: commit } = await client.request('POST /repos/{owner}/{repo}/git/commits', { owner, repo, message, tree: tree.sha, parents: [head] });
      try {
        await client.request('PATCH /repos/{owner}/{repo}/git/refs/{ref}', { owner, repo, ref: `heads/${branch}`, sha: commit.sha, force: false });
        logger.info({ commitSha: commit.sha, files: files.map((f) => f.path), attempt }, 'recorded');
        return commit.sha;
      } catch (e) {
        // 422 "Update is not a fast forward": the branch moved. Rebuild on the new head.
        if (!isStatus(e, 409, 422) || attempt >= attempts) throw e;
        logger.info({ attempt, head }, 'settings branch moved; rebuilding the commit on the new head');
        await new Promise((r) => setTimeout(r, Math.random() * 50 * attempt));
      }
    }
  }

  private async readAt(path: string, ref: string): Promise<string | undefined> {
    const { client, owner, repo } = this.options;
    try {
      const res = await client.request('GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path, ref, headers: { accept: 'application/vnd.github.raw+json' } });
      // Octokit returns the raw media type as bytes, not text.
      const data: unknown = res.data;
      if (typeof data === 'string') return data;
      if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
      if (data instanceof Uint8Array) return new TextDecoder().decode(data);
      throw new Error(`Unexpected response reading ${path}`);
    } catch (e) {
      if (isStatus(e, 404)) return undefined;
      throw e;
    }
  }

  async findRecorded(job: Job): Promise<string | undefined> {
    return this.commitTouching(auditPath(job));
  }

  private async commitTouching(path: string): Promise<string | undefined> {
    const { client, owner, repo, branch } = this.options;
    const { data } = await client.request('GET /repos/{owner}/{repo}/commits', { owner, repo, sha: branch, path, per_page: 1 });
    return data[0]?.sha;
  }
}
