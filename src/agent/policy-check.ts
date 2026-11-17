import type { Job } from '../core/job.js';
import { checkApprover, evaluate, type PolicyRequest, type Subject } from '../policy/evaluate.js';
import { ROLES, VISIBILITIES, type Role, type Visibility } from '../policy/schema.js';
import type { PolicyStore } from '../policy/store.js';
import type { PolicyCheck } from './agent.js';

/** Looks up GitHub team membership. The GitHub implementation comes with the executor (S1-07). */
export interface Directory {
  teamsOf(login: string): Promise<string[]>;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const role = (v: unknown): Role | undefined => (ROLES as readonly unknown[]).includes(v) ? (v as Role) : undefined;
const visibility = (v: unknown): Visibility | undefined => (VISIBILITIES as readonly unknown[]).includes(v) ? (v as Visibility) : undefined;
const ms = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Translates a job into the question the policy answers. Undefined for jobs that only remove access. */
export function toPolicyRequest(job: Job, requester: Subject): PolicyRequest | undefined {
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
    case 'add_team_member':
      return { action: 'team_membership', requester, ...opt('team', str(p.team)) };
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
      return undefined;
  }
}

/**
 * The agent's own policy check (record 0001). It uses the policy the agent
 * read itself from the protected branch, and looks up team membership itself;
 * nothing the control plane decided is trusted.
 */
export class StorePolicyCheck implements PolicyCheck {
  constructor(private readonly options: { store: PolicyStore; directory: Directory }) {}

  async check(job: Job): Promise<{ allowed: true } | { allowed: false; reason: string }> {
    const loaded = this.options.store.current;
    if (!loaded) return { allowed: false, reason: 'No valid policy loaded' };
    const at = ` (policy ${loaded.commitSha.slice(0, 7)})`;

    const requester: Subject = { login: job.requester, teams: await this.options.directory.teamsOf(job.requester) };
    const request = toPolicyRequest(job, requester);
    if (!request) return { allowed: true }; // removing access is always allowed

    const verdict = evaluate(loaded.policy, request);
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason + at };

    const reviewOnly = verdict.matched === 'emergency';
    if (verdict.approver === 'none' || reviewOnly) return { allowed: true };

    if (!job.approver) return { allowed: false, reason: `Needs approval from ${verdict.approver}${at}` };
    const approver: Subject = { login: job.approver, teams: await this.options.directory.teamsOf(job.approver) };
    const ok = checkApprover(loaded.policy, verdict.approver, job.requester, approver);
    return ok.ok ? { allowed: true } : { allowed: false, reason: ok.reason + at };
  }
}
