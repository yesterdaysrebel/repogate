/**
 * A job is one approved change, sent from the control plane to the agent
 * (design record 0001). The agent re-checks every field it relies on; nothing
 * here is trusted just because the control plane sent it.
 */

export const JOB_TYPES = [
  'create_repository',
  'add_collaborator',
  'remove_collaborator',
  'add_team_member',
  'remove_team_member',
  'grant_team_repository',
  'revoke_team_repository',
  'archive_repository',
  'grant_temporary_access',
  'remove_temporary_access',
  /** Audit only: records a denial or an expiry as a commit; changes nothing on GitHub. */
  'record_decision',
] as const;

export type JobType = (typeof JOB_TYPES)[number];

/** Jobs older than this are refused by the agent (record 0001). */
export const JOB_MAX_AGE_MS = 15 * 60 * 1000;

export interface Job {
  /** Unique per job. */
  readonly id: string;
  /** Running a job twice with the same key has the same effect as once. */
  readonly idempotencyKey: string;
  readonly type: JobType;
  /** Inputs for the action; validated by the agent per job type. */
  readonly params: Readonly<Record<string, unknown>>;
  /** GitHub login of the person who asked. */
  readonly requester: string;
  /** GitHub login of the approver; absent when the policy needs no approval. */
  readonly approver?: string;
  readonly approvedAt?: string;
  /** Policy commit the control plane used. Logged on mismatch; the agent always uses its own reading. */
  readonly policyCommitSeen?: string;
  /** ISO 8601 timestamps. */
  readonly createdAt: string;
  readonly notAfter: string;
}

export type JobStatus = 'applied' | 'refused' | 'failed';

export interface JobResult {
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly status: JobStatus;
  /** Why the job was refused or failed, in words a requester can act on. */
  readonly reason?: string;
  /** Commit in the settings repository that records the change. */
  readonly commitSha?: string;
  /** Links worth showing people, for example `repository` and `commit`. */
  readonly links?: Readonly<Record<string, string>>;
  /** A note for the requester, for example "already not a member: nothing changed". */
  readonly detail?: string;
  readonly finishedAt: string;
}

/** Builds a job with `createdAt` and `notAfter` filled in. */
export function newJob(
  fields: Omit<Job, 'createdAt' | 'notAfter'>,
  now: Date = new Date(),
): Job {
  return {
    ...fields,
    createdAt: now.toISOString(),
    notAfter: new Date(now.getTime() + JOB_MAX_AGE_MS).toISOString(),
  };
}
