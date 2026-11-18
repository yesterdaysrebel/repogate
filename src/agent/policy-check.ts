import type { Job } from '../core/job.js';
import { checkApprover, evaluate, type Subject } from '../policy/evaluate.js';
import { toPolicyRequest, type Directory } from '../policy/requests.js';
import type { PolicyStore } from '../policy/store.js';
import type { PolicyCheck } from './agent.js';

export { toPolicyRequest, type Directory };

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
