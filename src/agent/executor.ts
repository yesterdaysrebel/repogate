import type { Job } from '../core/job.js';
import type { Logger } from '../logger.js';
import type { JobExecutor } from './agent.js';
import { OperationError, type GitHubOperations, type ProtectedTargets, type TeamPermission } from './operations.js';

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
    },
  ) {}

  async execute(job: Job): Promise<{ commitSha?: string; links?: Record<string, string>; detail?: string }> {
    this.refuseForbidden(job);
    const log = this.options.logger.child({ jobId: job.id, type: job.type });

    // A removal that would change nothing is answered before anything is recorded.
    const nothingToDo = await this.nothingToDo(job);
    if (nothingToDo) {
      log.info({ detail: nothingToDo }, 'nothing to change');
      return { detail: nothingToDo };
    }

    let commitSha: string;
    try {
      ({ commitSha } = await this.options.recorder.record(job));
    } catch (e) {
      log.error({ err: e }, 'could not record the change; GitHub was not changed');
      throw new OperationError(`Could not record the change in the settings repository, so nothing was changed: ${(e as Error).message}`);
    }

    try {
      const { outcome, url, detail } = await this.apply(job);
      log.info({ commitSha, outcome }, 'change applied');
      const links: Record<string, string> = {};
      if (url) links.repository = url;
      if (this.options.commitUrl) links.commit = this.options.commitUrl(commitSha);
      return { commitSha, ...(Object.keys(links).length && { links }), ...(detail && { detail }) };
    } catch (e) {
      // Record 0002: retry for up to 10 minutes, then revert the commit. The
      // retry loop and revert arrive with the recorder (S1-08); for now the
      // job fails and says the record exists.
      log.error({ commitSha, err: e }, 'recorded, but the GitHub change failed');
      throw new OperationError(`Recorded in ${commitSha.slice(0, 7)}, but the GitHub change failed: ${(e as Error).message}`);
    }
  }

  /** Things RepoGate never does, whatever the policy says (Gate A). */
  private refuseForbidden(job: Job): void {
    const p = job.params;
    if ('organization_role' in p || 'org_role' in p) {
      throw new OperationError('RepoGate does not change organization roles');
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
        return { outcome: await operations.archiveRepository({ repository: String(p.repository) }) };
      case 'record_decision':
        // The audit commit is the whole job.
        return { outcome: 'recorded' };
      case 'grant_temporary_access':
      case 'remove_temporary_access':
        throw new OperationError('Temporary access arrives in Sprint 3');
    }
  }
}
