import { z } from 'zod';

/**
 * Policy file, version 1 (PLAN.md section 10). It lives in the policy
 * repository on a fixed, protected branch, and says who may ask for what and
 * who approves.
 */

export const ROLES = ['read', 'triage', 'write', 'maintain', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  'create_repository',
  'archive_repository',
  'repository_access',
  'temporary_access',
  'team_membership',
] as const;
export type Action = (typeof ACTIONS)[number];

export const VISIBILITIES = ['private', 'internal', 'public'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

const login = z.string().regex(/^[A-Za-z0-9-]{1,39}$/, 'must be a GitHub login');
const teamSlug = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, 'must be a team slug (lower case)');

/** A set of people: members of a GitHub team, or listed logins. */
export const PrincipalSchema = z.union([
  z.strictObject({ github_team: teamSlug }),
  z.strictObject({ github_users: z.array(login).min(1) }),
]);
export type Principal = z.infer<typeof PrincipalSchema>;

/** `8h`, `30m`, `2d`. */
export const DurationSchema = z
  .string()
  .regex(/^[1-9][0-9]*(m|h|d)$/, 'must be a duration like 30m, 8h or 2d')
  .transform((s) => {
    const n = Number(s.slice(0, -1));
    const unit = s.at(-1) === 'm' ? 60_000 : s.at(-1) === 'h' ? 3_600_000 : 86_400_000;
    return n * unit;
  });

const repositories = z.union([z.literal('*'), z.array(z.string().min(1)).min(1)]);

export const RuleSchema = z.strictObject({
  action: z.enum(ACTIONS),
  who: PrincipalSchema,
  /** Repository names or patterns with `*`; `"*"` means all. Not used by create_repository. */
  repositories: repositories.optional(),
  /** Roles that may be granted (repository_access, temporary_access). */
  roles: z.array(z.enum(ROLES)).min(1).optional(),
  /** Longest grant allowed (temporary_access). */
  max_duration: DurationSchema.optional(),
  /** Visibilities allowed (create_repository). */
  visibility: z.array(z.enum(VISIBILITIES)).min(1).optional(),
  /** Teams that may be joined (team_membership); `"*"` means any. */
  teams: z.union([z.literal('*'), z.array(teamSlug).min(1)]).optional(),
  /** Approver group name, or `none`. */
  approver: z.string().min(1),
});
export type Rule = z.infer<typeof RuleSchema>;

export const EmergencySchema = z.strictObject({
  who: PrincipalSchema,
  max_role: z.enum(ROLES),
  max_duration: DurationSchema,
  allow_admin: z.boolean().default(false),
  /** Approver group that reviews emergency grants afterwards. */
  review_by: z.string().min(1),
});
export type Emergency = z.infer<typeof EmergencySchema>;

export const PolicySchema = z.strictObject({
  version: z.literal(1),
  approvers: z.record(z.string().regex(/^[a-z0-9_-]+$/, 'approver group names use a-z, 0-9, - and _'), PrincipalSchema),
  rules: z.array(RuleSchema),
  emergency: EmergencySchema.optional(),
});
export type Policy = z.infer<typeof PolicySchema>;

/** What each action needs in a rule, checked after the schema. */
export const RULE_FIELDS: Readonly<Record<Action, { required: ReadonlyArray<keyof Rule>; allowed: ReadonlyArray<keyof Rule> }>> = {
  create_repository: { required: ['visibility'], allowed: ['visibility'] },
  archive_repository: { required: ['repositories'], allowed: ['repositories'] },
  repository_access: { required: ['repositories', 'roles'], allowed: ['repositories', 'roles'] },
  temporary_access: { required: ['repositories', 'roles', 'max_duration'], allowed: ['repositories', 'roles', 'max_duration'] },
  team_membership: { required: ['teams'], allowed: ['teams'] },
};
