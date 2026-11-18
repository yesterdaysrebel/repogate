import type { Destination } from '../adapters/chat/index.js';
import type { IdentityLinks } from '../core/identity.js';
import type { ChangeRequest, RequestPolicy, RequestVerdict } from '../core/request-flow.js';
import { checkApprover, evaluate } from '../policy/evaluate.js';
import type { Principal } from '../policy/schema.js';
import { toPolicyRequest, type Directory } from '../policy/requests.js';
import type { PolicyStore } from '../policy/store.js';

/**
 * The control plane's policy check: "is this allowed, and who approves?".
 * The agent checks every job again with its own reading of the policy
 * (record 0001), so this check is for people's convenience, not for safety.
 */
export class StoreRequestPolicy implements RequestPolicy {
  constructor(
    private readonly options: {
      store: PolicyStore;
      directory: Directory;
      identities: IdentityLinks;
      /** Also post approval requests to this channel (optional; record 0004). */
      approvalChannel?: string;
    },
  ) {}

  /** GitHub logins in an approver group. */
  private async approverLogins(principal: Principal): Promise<string[]> {
    return 'github_team' in principal ? this.options.directory.membersOf(principal.github_team) : [...principal.github_users];
  }

  /** Each approver's own app chat (never the requester's), plus the approvals channel if set. */
  private async destinations(principal: Principal, requester: string): Promise<Destination[]> {
    const out: Destination[] = [];
    const seen = new Set<string>();
    for (const login of await this.approverLogins(principal)) {
      if (login.toLowerCase() === requester.toLowerCase()) continue;
      for (const u of await this.options.identities.chatUsers(login)) {
        if (seen.has(u.chatUserId)) continue;
        seen.add(u.chatUserId);
        out.push({ kind: 'user', id: u.chatUserId });
      }
    }
    if (this.options.approvalChannel && out.length) out.push({ kind: 'channel', id: this.options.approvalChannel });
    return out;
  }

  async evaluate(request: ChangeRequest): Promise<RequestVerdict> {
    const loaded = this.options.store.current;
    if (!loaded) return { allowed: false, reason: 'RepoGate has no valid policy loaded. Ask your RepoGate administrator.' };
    const requester = { login: request.requester, teams: await this.options.directory.teamsOf(request.requester) };
    const policyRequest = toPolicyRequest({ type: request.type, params: request.params }, requester);
    if (!policyRequest) return { allowed: true, approval: 'none' };
    const verdict = evaluate(loaded.policy, policyRequest);
    if (!verdict.allowed) return { allowed: false, reason: verdict.reason };
    if (verdict.approver === 'none' || verdict.matched === 'emergency') return { allowed: true, approval: 'none' };
    const principal = loaded.policy.approvers[verdict.approver];
    if (!principal) return { allowed: false, reason: `Approver group ${verdict.approver} is not defined in the policy` };
    return { allowed: true, approval: 'required', approverGroup: verdict.approver, approverDestinations: await this.destinations(principal, request.requester) };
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
