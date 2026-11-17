import type { ChangeRequest, RequestPolicy, RequestVerdict } from '../core/request-flow.js';
import { checkApprover, evaluate } from '../policy/evaluate.js';
import { toPolicyRequest, type Directory } from '../policy/requests.js';
import type { PolicyStore } from '../policy/store.js';

/**
 * The control plane's policy check: "is this allowed, and who approves?".
 * The agent checks every job again with its own reading of the policy
 * (record 0001), so this check is for people's convenience, not for safety.
 */
export class StoreRequestPolicy implements RequestPolicy {
  constructor(private readonly options: { store: PolicyStore; directory: Directory }) {}

  async evaluate(request: ChangeRequest): Promise<RequestVerdict> {
    const loaded = this.options.store.current;
    if (!loaded) return { allowed: false, reason: 'RepoGate has no valid policy loaded. Ask your RepoGate administrator.' };
    const requester = { login: request.requester, teams: await this.options.directory.teamsOf(request.requester) };
    const policyRequest = toPolicyRequest({ type: request.type, params: request.params }, requester);
    if (!policyRequest) return { allowed: true, approval: 'none' };
    const verdict = evaluate(loaded.policy, policyRequest);
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason };
    if (verdict.approver === 'none' || verdict.matched === 'emergency') return { allowed: true, approval: 'none' };
    // Approval requests go to each approver's app chat (S2-03, record 0004).
    return { allowed: false, reason: `This needs approval from ${verdict.approver}, and approvals arrive in the next release.` };
  }

  async canApprove(githubLogin: string, request: ChangeRequest): Promise<boolean> {
    const loaded = this.options.store.current;
    if (!loaded) return false;
    const requester = { login: request.requester, teams: await this.options.directory.teamsOf(request.requester) };
    const policyRequest = toPolicyRequest({ type: request.type, params: request.params }, requester);
    if (!policyRequest) return false;
    const verdict = evaluate(loaded.policy, policyRequest);
    if (!verdict.allowed || verdict.approver === 'none') return false;
    const approver = { login: githubLogin, teams: await this.options.directory.teamsOf(githubLogin) };
    return checkApprover(loaded.policy, verdict.approver, request.requester, approver).ok;
  }
}
