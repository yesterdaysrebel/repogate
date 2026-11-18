import type { Job } from '../core/job.js';
import type { PolicyRequest, Subject } from './evaluate.js';
import { ROLES, VISIBILITIES, type Role, type Visibility } from './schema.js';

/** Looks up GitHub team membership. The GitHub implementation comes with the executor (S1-07). */
export interface Directory {
  teamsOf(login: string): Promise<string[]>;
  /** GitHub logins of a team's members, to find approvers. */
  membersOf(team: string): Promise<string[]>;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const role = (v: unknown): Role | undefined => (ROLES as readonly unknown[]).includes(v) ? (v as Role) : undefined;
const visibility = (v: unknown): Visibility | undefined => (VISIBILITIES as readonly unknown[]).includes(v) ? (v as Visibility) : undefined;
const ms = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Translates a job into the question the policy answers. Undefined for jobs that only remove access. */
export function toPolicyRequest(job: Pick<Job, 'type' | 'params'>, requester: Subject): PolicyRequest | undefined {
  const p = job.params;
  const opt = <K extends string, V>(key: K, value: V | undefined) => (value === undefined ? {} : ({ [key]: value } as Record<K, V>));
  switch (job.type) {
    case 'create_repository':
      return { action: 'create_repository', requester, ...opt('visibility', visibility(p.visibility)) };
    case 'archive_repository':
      return { action: 'archive_repository', requester, ...opt('repository', str(p.repository) ?? str(p.name)) };
    case 'add_collaborator':
    case 'grant_team_repository':
      return { action: 'repository_access', requester, ...opt('repository', str(p.repository)), ...opt('role', role(p.role)) };
    case 'remove_collaborator':
    case 'revoke_team_repository':
      // Removals are checked by the same rules, without the role.
      return { action: 'repository_access', requester, ...opt('repository', str(p.repository)), removal: true };
    case 'add_team_member':
      return { action: 'team_membership', requester, ...opt('team', str(p.team)) };
    case 'remove_team_member':
      return { action: 'team_membership', requester, ...opt('team', str(p.team)), removal: true };
    case 'grant_temporary_access':
      return {
        action: 'temporary_access',
        requester,
        ...opt('repository', str(p.repository)),
        ...opt('role', role(p.role)),
        ...opt('durationMs', ms(p.duration_ms)),
        ...(p.emergency === true && { emergency: true }),
      };
    case 'remove_temporary_access':
    case 'record_decision':
      return undefined;
  }
}

