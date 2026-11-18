import { ROLES, type Action, type Policy, type Principal, type Role, type Rule, type Visibility } from './schema.js';

/** The person asking, as GitHub knows them. Callers look up team membership. */
export interface Subject {
  readonly login: string;
  /** Slugs of the GitHub teams the person belongs to. */
  readonly teams: readonly string[];
}

/** What is being asked for. Only the fields the action needs are read. */
export interface PolicyRequest {
  readonly action: Action;
  readonly requester: Subject;
  readonly repository?: string;
  readonly role?: Role;
  /** Requested duration in milliseconds (temporary_access). */
  readonly durationMs?: number;
  readonly visibility?: Visibility;
  readonly team?: string;
  /** Uses the emergency block instead of the rules. */
  readonly emergency?: boolean;
  /** Removing access: the same rules apply, but the role is not checked. */
  readonly removal?: boolean;
}

export type Verdict =
  | {
      readonly allowed: true;
      /** Approver group, or `none`. */
      readonly approver: string;
      /** Index of the matching rule in `rules`, or `emergency`. */
      readonly matched: number | 'emergency';
      /** For emergency grants: the group that reviews afterwards. */
      readonly reviewBy?: string;
    }
  | {
      readonly allowed: false;
      /** Plain-language reason for the requester. */
      readonly reason: string;
      /** A rule (as YAML) that would allow the request, for the policy owners. */
      readonly neededRule?: string;
    };

const rank = (role: Role) => ROLES.indexOf(role);

export function isMember(subject: Subject, principal: Principal): boolean {
  return 'github_team' in principal ? subject.teams.includes(principal.github_team) : principal.github_users.includes(subject.login);
}

function matchesName(patterns: '*' | readonly string[] | undefined, name: string | undefined): boolean {
  if (patterns === undefined || name === undefined) return false;
  if (patterns === '*') return true;
  return patterns.some((p) => new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(name));
}

export function formatDuration(ms: number): string {
  if (ms % 86_400_000 === 0) return `${ms / 86_400_000}d`;
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  return `${Math.ceil(ms / 60_000)}m`;
}

function describe(req: PolicyRequest): string {
  switch (req.action) {
    case 'create_repository':
      return `a new ${req.visibility ?? ''} repository`.replace('  ', ' ');
    case 'archive_repository':
      return `archive ${req.repository ?? 'a repository'}`;
    case 'repository_access':
      return req.removal ? `removing access to ${req.repository ?? 'a repository'}` : `${req.role ?? ''} access to ${req.repository ?? 'a repository'}`;
    case 'temporary_access':
      return `${req.role ?? ''} access to ${req.repository ?? 'a repository'} for ${req.durationMs ? formatDuration(req.durationMs) : 'an unstated time'}`;
    case 'team_membership':
      return req.removal ? `removing someone from team ${req.team ?? ''}` : `membership of team ${req.team ?? ''}`;
  }
}

/** Why a rule with the right action and person does not match, or undefined if it does. */
function mismatch(rule: Rule, req: PolicyRequest): string | undefined {
  switch (req.action) {
    case 'create_repository':
      return req.visibility && rule.visibility?.includes(req.visibility) ? undefined : `visibility ${req.visibility ?? '(none)'} is not one of ${rule.visibility?.join(', ')}`;
    case 'archive_repository':
      return matchesName(rule.repositories, req.repository) ? undefined : `repository ${req.repository ?? '(none)'} is not covered`;
    case 'repository_access':
    case 'temporary_access': {
      if (!matchesName(rule.repositories, req.repository)) return `repository ${req.repository ?? '(none)'} is not covered`;
      if (req.removal) return undefined;
      if (!req.role || !rule.roles?.includes(req.role)) return `role ${req.role ?? '(none)'} is not one of ${rule.roles?.join(', ')}`;
      if (req.action === 'temporary_access') {
        if (req.durationMs === undefined || req.durationMs <= 0) return 'a duration is required';
        if (rule.max_duration !== undefined && req.durationMs > rule.max_duration) {
          return `${formatDuration(req.durationMs)} is longer than the ${formatDuration(rule.max_duration)} allowed`;
        }
      }
      return undefined;
    }
    case 'team_membership':
      return matchesName(rule.teams, req.team) ? undefined : `team ${req.team ?? '(none)'} is not covered`;
  }
}

function neededRule(req: PolicyRequest): string {
  const who = req.requester.teams[0] ? `{ github_team: ${req.requester.teams[0]} }` : `{ github_users: [${req.requester.login}] }`;
  const lines = [`- action: ${req.action}`, `  who: ${who}`];
  if (req.action === 'create_repository') lines.push(`  visibility: [${req.visibility ?? 'private'}]`);
  if (req.action === 'archive_repository') lines.push(`  repositories: [${req.repository ?? '"*"'}]`);
  if (req.action === 'repository_access' || req.action === 'temporary_access') {
    lines.push(`  repositories: [${req.repository ?? '"*"'}]`, `  roles: [${req.role ?? 'read'}]`);
  }
  if (req.action === 'temporary_access') lines.push(`  max_duration: ${req.durationMs ? formatDuration(req.durationMs) : '8h'}`);
  if (req.action === 'team_membership') lines.push(`  teams: [${req.team ?? '"*"'}]`);
  lines.push('  approver: <group>');
  return lines.join('\n');
}

function evaluateEmergency(policy: Policy, req: PolicyRequest): Verdict {
  const e = policy.emergency;
  if (!e) return { allowed: false, reason: 'This organization has no emergency access set up' };
  if (req.action !== 'temporary_access') return { allowed: false, reason: 'Emergency requests can only be for temporary access' };
  if (!isMember(req.requester, e.who)) return { allowed: false, reason: 'You are not in the group allowed to use emergency access' };
  if (!req.role) return { allowed: false, reason: 'A role is required' };
  if (req.role === 'admin' && !e.allow_admin) return { allowed: false, reason: 'Emergency access cannot grant admin in this organization' };
  if (rank(req.role) > rank(e.max_role) && !(req.role === 'admin' && e.allow_admin)) {
    return { allowed: false, reason: `Emergency access is capped at ${e.max_role}` };
  }
  if (req.durationMs === undefined || req.durationMs <= 0) return { allowed: false, reason: 'A duration is required' };
  if (req.durationMs > e.max_duration) {
    return { allowed: false, reason: `Emergency access is capped at ${formatDuration(e.max_duration)}` };
  }
  return { allowed: true, approver: 'none', matched: 'emergency', reviewBy: e.review_by };
}

/**
 * Decides whether a request is allowed and who approves it.
 *
 * Always applied, whatever the file says:
 * - anything no rule matches is refused, and the refusal names the rule that would be needed;
 * - emergency requests above the cap are refused, and admin through emergency only if `allow_admin` is true;
 * - the requester can never approve their own request (see {@link checkApprover}).
 *
 * When several rules match, the first one in the file wins.
 */
export function evaluate(policy: Policy, req: PolicyRequest): Verdict {
  if (req.emergency) return evaluateEmergency(policy, req);

  const near: string[] = [];
  for (const [i, rule] of policy.rules.entries()) {
    if (rule.action !== req.action || !isMember(req.requester, rule.who)) continue;
    const why = mismatch(rule, req);
    if (!why) return { allowed: true, approver: rule.approver, matched: i };
    near.push(why);
  }
  const reason = near.length
    ? `No rule allows ${describe(req)}: ${near[0]}`
    : `No rule allows ${req.requester.login} to ask for ${describe(req)}`;
  return { allowed: false, reason, neededRule: neededRule(req) };
}

/**
 * Checks that `approver` may approve a request from `requester` that needs
 * approval from `group`. Self-approval is always refused.
 */
export function checkApprover(
  policy: Policy,
  group: string,
  requester: string,
  approver: Subject,
): { ok: true } | { ok: false; reason: string } {
  if (approver.login.toLowerCase() === requester.toLowerCase()) return { ok: false, reason: 'You cannot approve your own request' };
  const principal = policy.approvers[group];
  if (!principal) return { ok: false, reason: `Approver group "${group}" is not defined` };
  if (!isMember(approver, principal)) return { ok: false, reason: `${approver.login} is not in the approver group ${group}` };
  return { ok: true };
}
