import type { Job } from '../core/job.js';
import type { Logger } from '../logger.js';
import type { JobExecutor } from './agent.js';
import type { ProgressStore } from '../store/types.js';
import { OperationError, type GitHubOperations, type ProtectedTargets, type TeamPermission } from './operations.js';
import type { GitHubNow } from './recorder.js';

/** Policy and form role names → GitHub permission names. */
const PERMISSION: Readonly<Record<string, TeamPermission>> = { read: 'pull', triage: 'triage', write: 'push', maintain: 'maintain', admin: 'admin' };

export function toPermission(role: unknown): TeamPermission {
  const p = PERMISSION[String(role)];
  if (!p) throw new OperationError(`Unknown role ${String(role)}; use read, triage, write, maintain or admin`);
  return p;
}

/**
 * Records each change as a commit in the settings repository (S1-08). The
 * executor calls it before changing GitHub (record 0002).
 */
export interface Recorder {
  record(job: Job): Promise<{ commitSha: string }>;
  /** Undoes a recorded change that could not be applied (S2-04). */
  revert?(job: Job, revertsSha: string, reason: string, now: GitHubNow): Promise<{ commitSha: string }>;
  /** The commit that recorded this job, if it was recorded (used after a crash). */
  findRecorded?(job: Job): Promise<string | undefined>;
}

/**
 * Failure points for tests (S2-04 test notes). Each may throw: an ordinary
 * error is handled as a real failure would be; a {@link SimulatedCrash} stops
 * the job as if the process died there.
 */
export interface FaultPoints {
  beforeRecord?(job: Job): void | Promise<void>;
  afterRecord?(job: Job): void | Promise<void>;
  beforeApply?(job: Job, attempt: number): void | Promise<void>;
}

/** Thrown by a fault point to stop a job as if the process had died. */
export class SimulatedCrash extends Error {
  constructor(where: string) {
    super(`simulated crash ${where}`);
    this.name = 'SimulatedCrash';
  }
}

export interface Recovered {
  readonly job: Job;
  readonly outcome: { commitSha?: string; links?: Record<string, string>; detail?: string } | { error: string };
}

const TEAM_ROLES = new Set(['member', 'maintainer']);
const VISIBILITIES = new Set(['private', 'internal', 'public']);

/**
 * Applies an allowed job: refuse what RepoGate must never do, commit the
 * change, then make it on GitHub. If the commit fails, GitHub is not touched
 * and the job fails, so success is never reported for a change that is not
 * recorded (spike S3: safe-settings removes unrecorded grants within seconds).
 */
export class GitHubExecutor implements JobExecutor {
  constructor(
    private readonly options: {
      operations: GitHubOperations;
      recorder: Recorder;
      protectedTargets: ProtectedTargets;
      logger: Logger;
      /** Web link to a commit in the settings repository. */
      commitUrl?: (sha: string) => string;
      /** Permission the owning team gets on a new repository. */
      owningTeamPermission?: 'push' | 'maintain' | 'admin';
      /** Jobs between commit and apply, for recovery after a crash. */
      progress?: ProgressStore;
      /** Attempts to apply a recorded change, and the waits between them (record 0002). */
      retry?: { attempts?: number; delaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> };
      faults?: FaultPoints;
      /** Shared switches; team changes are off when the access app has no Members permission. */
      features?: { teamChanges: boolean };
    },
  ) {}

  private get attempts(): number {
    return this.options.retry?.attempts ?? 3;
  }

  private delay(attempt: number): number {
    const delays = this.options.retry?.delaysMs ?? [15_000, 60_000];
    return delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
  }

  private sleep(ms: number): Promise<void> {
    return this.options.retry?.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms));
  }

  async execute(job: Job): Promise<{ commitSha?: string; links?: Record<string, string>; detail?: string }> {
    this.refuseForbidden(job);
    const log = this.options.logger.child({ jobId: job.id, type: job.type });

    // A removal that would change nothing is answered before anything is recorded.
    const nothingToDo = await this.nothingToDo(job);
    if (nothingToDo) {
      log.info({ detail: nothingToDo }, 'nothing to change');
      return { detail: nothingToDo };
    }

    await this.options.progress?.start(job);
    let commitSha: string;
    try {
      await this.options.faults?.beforeRecord?.(job);
      ({ commitSha } = await this.options.recorder.record(job));
    } catch (e) {
      if (e instanceof SimulatedCrash) throw e;
      await this.options.progress?.done(job.id);
      log.error({ err: e }, 'could not record the change; GitHub was not changed');
      throw new OperationError(`Could not record the change in the settings repository, so nothing was changed: ${(e as Error).message}`);
    }
    await this.options.progress?.recorded(job.id, commitSha);
    await this.options.faults?.afterRecord?.(job);
    return this.applyRecorded(job, commitSha);
  }

  /**
   * Applies a recorded change, retrying errors that may pass on another try.
   * If it still fails, the record is set back to what GitHub has (a revert
   * commit) and the job fails with a message saying so (record 0002, S2-04).
   */
  private async applyRecorded(job: Job, commitSha: string): Promise<{ commitSha: string; links?: Record<string, string>; detail?: string }> {
    const log = this.options.logger.child({ jobId: job.id, type: job.type, commitSha });
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        await this.options.faults?.beforeApply?.(job, attempt);
        const { outcome, url, detail } = await this.apply(job);
        log.info({ outcome, attempt }, 'change applied');
        await this.options.progress?.done(job.id);
        const links: Record<string, string> = {};
        if (url) links.repository = url;
        if (this.options.commitUrl) links.commit = this.options.commitUrl(commitSha);
        return { commitSha, ...(Object.keys(links).length && { links }), ...(detail && { detail }) };
      } catch (e) {
        if (e instanceof SimulatedCrash) throw e;
        lastError = e;
        const retryable = !(e instanceof OperationError);
        log.warn({ err: e, attempt, retryable }, 'applying the change failed');
        if (!retryable || attempt === this.attempts) break;
        await this.sleep(this.delay(attempt));
      }
    }

    const reason = (lastError as Error).message;
    if (!this.options.recorder.revert) {
      throw new OperationError(`Recorded in ${commitSha.slice(0, 7)}, but the GitHub change failed: ${reason}`);
    }
    let revertSha: string;
    try {
      ({ commitSha: revertSha } = await this.options.recorder.revert(job, commitSha, reason, await this.githubNow(job)));
    } catch (e) {
      // Leave the job in progress so the next start tries again.
      log.error({ err: e }, 'could not revert the record; it will be retried on the next start');
      throw new OperationError(`The GitHub change failed (${reason}) and undoing it in the record also failed. An administrator should check commit ${commitSha.slice(0, 7)}.`);
    }
    await this.options.progress?.done(job.id);
    log.warn({ revertSha, reason }, 'change could not be applied; record reverted');
    throw new OperationError(`GitHub could not make the change (${reason}), so it was undone in the record (commit ${revertSha.slice(0, 7)}). Nothing was changed.`);
  }

  /** What GitHub has now for the thing a job changes; a revert restores the record to it. */
  private async githubNow(job: Job): Promise<GitHubNow> {
    const { operations } = this.options;
    const p = job.params;
    switch (job.type) {
      case 'add_collaborator':
      case 'remove_collaborator': {
        const permission = await operations.collaboratorPermission({ repository: String(p.repository), username: String(p.username) });
        return permission ? { permission } : {};
      }
      case 'grant_team_repository':
      case 'revoke_team_repository': {
        const permission = await operations.teamPermission({ team: String(p.team), repository: String(p.repository) });
        return permission ? { permission } : {};
      }
      case 'create_repository': {
        const name = String(p.name);
        const repositoryExists = await operations.repositoryExists(name);
        if (!repositoryExists || typeof p.team !== 'string' || !p.team) return { repositoryExists };
        const owningTeamPermission = await operations.teamPermission({ team: p.team, repository: name });
        return { repositoryExists, ...(owningTeamPermission && { owningTeamPermission }) };
      }
      case 'archive_repository':
        return { archived: await operations.isArchived(String(p.repository)) };
      default:
        return {};
    }
  }

  /**
   * After a restart: finishes or reverts every job that was between commit
   * and apply when the process stopped (S2-04). A job that never got recorded
   * is dropped: nothing changed.
   */
  async recover(): Promise<Recovered[]> {
    const progress = this.options.progress;
    if (!progress) return [];
    const out: Recovered[] = [];
    for (const item of await progress.unfinished()) {
      const log = this.options.logger.child({ jobId: item.job.id, type: item.job.type });
      let sha = item.commitSha;
      if (item.stage === 'started') sha = await this.options.recorder.findRecorded?.(item.job);
      if (!sha) {
        await progress.done(item.job.id);
        log.info('unfinished job was never recorded; nothing changed');
        out.push({ job: item.job, outcome: { error: 'RepoGate stopped before recording the change, so nothing was changed. Please ask again.' } });
        continue;
      }
      try {
        const outcome = await this.applyRecorded(item.job, sha);
        log.info({ commitSha: sha }, 'unfinished job completed after restart');
        out.push({ job: item.job, outcome });
      } catch (e) {
        log.warn({ err: e }, 'unfinished job could not be completed after restart');
        out.push({ job: item.job, outcome: { error: (e as Error).message } });
      }
    }
    return out;
  }

  /** Things RepoGate never does, whatever the policy says (Gate A). */
  private refuseForbidden(job: Job): void {
    const p = job.params;
    if ('organization_role' in p || 'org_role' in p) {
      throw new OperationError('RepoGate does not change organization roles');
    }
    if ((job.type === 'add_team_member' || job.type === 'remove_team_member') && this.options.features?.teamChanges === false) {
      throw new OperationError('Team changes are turned off: the access app has no Members permission');
    }
    if (job.type === 'add_team_member' && p.role !== undefined && !TEAM_ROLES.has(String(p.role))) {
      throw new OperationError(`Team role ${String(p.role)} is not allowed; use member or maintainer`);
    }
    for (const key of ['repository', 'name'] as const) {
      const value = p[key];
      if (typeof value === 'string') this.options.protectedTargets.assertAllowed(value);
    }
  }

  /** For removals: a note if there is nothing to remove, so the job ends without a commit. */
  private async nothingToDo(job: Job): Promise<string | undefined> {
    const { operations } = this.options;
    const p = job.params;
    switch (job.type) {
      case 'remove_team_member':
        return (await operations.teamMembership({ team: String(p.team), username: String(p.username) })) ? undefined : `${String(p.username)} is not in team ${String(p.team)}, so nothing was changed.`;
      case 'remove_collaborator':
        return (await operations.collaboratorPermission({ repository: String(p.repository), username: String(p.username) })) ? undefined : `${String(p.username)} has no direct access to ${String(p.repository)}, so nothing was changed.`;
      case 'revoke_team_repository':
        return (await operations.teamPermission({ team: String(p.team), repository: String(p.repository) })) ? undefined : `Team ${String(p.team)} has no access to ${String(p.repository)}, so nothing was changed.`;
      case 'archive_repository':
        return (await operations.isArchived(String(p.repository))) ? `${String(p.repository)} is already archived, so nothing was changed.` : undefined;
      default:
        return undefined;
    }
  }

  private async apply(job: Job): Promise<{ outcome: string; url?: string; detail?: string }> {
    const { operations } = this.options;
    const p = job.params;
    switch (job.type) {
      case 'create_repository': {
        const name = typeof p.name === 'string' ? p.name : '';
        const visibility = String(p.visibility);
        if (!name) throw new OperationError('Repository name is missing');
        if (!VISIBILITIES.has(visibility)) throw new OperationError(`Unknown visibility ${visibility}`);
        const r = await operations.createRepository({
          name,
          visibility: visibility as 'private' | 'internal' | 'public',
          ...(typeof p.description === 'string' && { description: p.description }),
          ...(typeof p.template === 'string' && p.template && { template: p.template }),
        });
        // The owning team is in the safe-settings file too (recorder), so safe-settings keeps it.
        if (typeof p.team === 'string' && p.team) {
          await operations.grantTeamRepository({ team: p.team, repository: name, permission: this.options.owningTeamPermission ?? 'maintain' });
        }
        return { outcome: r.outcome, url: r.url };
      }
      case 'add_collaborator': {
        const r = await operations.addCollaborator({ repository: String(p.repository), username: String(p.username), permission: toPermission(p.role) });
        return { outcome: r.outcome, ...(r.outcome === 'invited' && { detail: `${String(p.username)} is not in the organization, so GitHub sent them an invitation; access starts when they accept.` }) };
      }
      case 'remove_collaborator':
        return { outcome: (await operations.removeCollaborator({ repository: String(p.repository), username: String(p.username) })).outcome };
      case 'add_team_member': {
        const role = p.role === 'maintainer' ? 'maintainer' : 'member';
        const r = await operations.addTeamMember({ team: String(p.team), username: String(p.username), role });
        return { outcome: r.outcome, ...(r.outcome === 'pending' && { detail: `${String(p.username)} is not in the organization yet, so GitHub sent them an invitation; they join the team when they accept.` }) };
      }
      case 'remove_team_member':
        return { outcome: (await operations.removeTeamMember({ team: String(p.team), username: String(p.username) })).outcome };
      case 'grant_team_repository':
        return { outcome: (await operations.grantTeamRepository({ team: String(p.team), repository: String(p.repository), permission: toPermission(p.role) })).outcome };
      case 'revoke_team_repository':
        return { outcome: (await operations.revokeTeamRepository({ team: String(p.team), repository: String(p.repository) })).outcome };
      case 'archive_repository':
        return { outcome: (await operations.archiveRepository({ repository: String(p.repository) })).outcome };
      case 'record_decision':
        // The audit commit is the whole job.
        return { outcome: 'recorded' };
      case 'grant_temporary_access':
      case 'remove_temporary_access':
        throw new OperationError('Temporary access arrives in Sprint 3');
    }
  }
}
