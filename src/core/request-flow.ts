import { randomUUID } from 'node:crypto';
import type {
  ChatAdapter,
  ChatContext,
  CommandEvent,
  DecisionEvent,
  Destination,
  Form,
  FormResponse,
  FormSubmitEvent,
  MessageContent,
} from '../adapters/chat/index.js';
import type { Logger } from '../logger.js';
import type { IdentityLinks } from './identity.js';
import { newJob, type JobResult, type JobType } from './job.js';
import { InMemoryPendingStore, type PendingRequest, type PendingStore } from '../store/types.js';

/** A change someone asked for, before approval. */
export interface ChangeRequest {
  readonly id: string;
  readonly type: JobType;
  readonly params: Readonly<Record<string, string>>;
  /** GitHub login. */
  readonly requester: string;
  readonly reason?: string;
}

/** What the policy says about a request (from the policy engine, S1-06). */
export type RequestVerdict =
  | { readonly allowed: false; readonly reason: string }
  | { readonly allowed: true; readonly approval: 'none' }
  | {
      readonly allowed: true;
      readonly approval: 'required';
      /** Name of the approver group, shown to people. */
      readonly approverGroup: string;
      /**
       * Where approval messages go: each approver's own app chat (record
       * 0004), plus an approvals channel if one is configured. Never the
       * requester. Empty means nobody can approve yet.
       */
      readonly approverDestinations: readonly Destination[];
    };

export interface RequestPolicy {
  evaluate(request: ChangeRequest): Promise<RequestVerdict>;
  /** Is `githubLogin` allowed to approve this request? Self-approval is refused before this is called. */
  canApprove(githubLogin: string, request: ChangeRequest): Promise<boolean>;
}

/** Sends an approved job to the agent and waits for its result (the control plane). */
export interface JobSubmitter {
  submit(job: ReturnType<typeof newJob>): Promise<JobResult>;
}

export const CREATE_REPOSITORY_FORM = 'create_repository';
export const DENY_NOTE_FORM = 'deny_note';
export const TEAM_FORM = 'team_membership';
export const ACCESS_FORM = 'repository_access';
export const ARCHIVE_FORM = 'archive_repository';
/**
 * Roles whose approval must be re-confirmed with GitHub (threat model T4).
 * A team maintainer can add people to the team, so it counts too.
 */
const HIGH_RISK_ROLES = new Set(['admin', 'maintain', 'maintainer']);
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ROLES = ['read', 'triage', 'write', 'maintain', 'admin'] as const;
const DEFAULT_APPROVAL_TIMEOUT_MS = 24 * 3_600_000;

function describeDuration(ms: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return ms >= 3_600_000 ? unit(Math.round(ms / 3_600_000), 'hour') : unit(Math.round(ms / 60_000), 'minute');
}

/** Re-confirms a person's GitHub identity at the moment it matters (device flow). */
export interface IdentityVerifier {
  /** Resolves with the GitHub login the person just proved, or undefined if they did not finish. */
  verify(context: ChatContext, purpose: string): Promise<string | undefined>;
}
const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const TEAM_SLUG = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const TEMPLATE = /^([A-Za-z0-9-]{1,39}\/)?[A-Za-z0-9._-]{1,100}$/;

const HELP: MessageContent = {
  title: 'RepoGate commands',
  text: '/repogate create-repo: ask for a new repository\n/repogate access: give, change or remove access to a repository\n/repogate team: add or remove someone from a team\n/repogate archive: archive a repository\n/repogate link: link your GitHub account (once)\n/repogate help: this message',
  status: 'info',
};

/**
 * The request flow, chat-app neutral: a command opens a form, the policy is
 * checked, approvers decide, the job goes to the agent, and everyone is told
 * the result. Sprint 1 supports "create a repository"; other request types
 * plug in the same way.
 */
export class RequestFlow {
  private readonly pending: PendingStore;
  private readonly background = new Set<Promise<void>>();

  constructor(
    private readonly options: {
      chat: ChatAdapter;
      identities: IdentityLinks;
      policy: RequestPolicy;
      jobs: JobSubmitter;
      logger: Logger;
      newId?: () => string;
      /** Handles `/repogate link`; without it, linking is not offered. */
      linker?: { start(context: ChatContext): Promise<void> };
      /** Checks whether a repository name is taken, while the form is open. */
      repositories?: { exists(name: string): Promise<boolean> };
      /** Requests waiting for a decision; SQLite in production, so they survive a restart (record 0005). */
      pending?: PendingStore;
      /** Re-confirms approvers of high-risk requests with GitHub; without it, those approvals are refused. */
      verifier?: IdentityVerifier;
      /** Undecided requests expire after this long (default 24 hours). */
      approvalTimeoutMs?: number;
      now?: () => Date;
      /** Shared switches; team changes are off when the access app has no Members permission. */
      features?: { teamChanges: boolean };
    },
  ) {
    this.pending = options.pending ?? new InMemoryPendingStore();
    const { chat } = options;
    chat.onCommand((e) => this.onCommand(e));
    chat.onFormSubmit((e) => this.onFormSubmit(e));
    chat.onDecision((e) => this.onDecision(e));
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /**
   * After a restart: re-sends the job of every request that was approved (or
   * needed no approval) but never got its result. The agent recognises the
   * job by its idempotency key and returns the stored or finished result, so
   * the requester and approvers are told what happened.
   */
  async resume(): Promise<number> {
    let n = 0;
    for (const p of await this.pending.list()) {
      if (p.state !== 'decided') continue;
      n++;
      this.track(this.run(p, p.decidedBy));
    }
    return n;
  }

  /**
   * Expires requests nobody decided in time: tells the requester, updates the
   * approvers' messages and records the expiry in git. Call periodically.
   */
  async expireOverdue(): Promise<number> {
    const limit = this.options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    const cutoff = this.now().getTime() - limit;
    let expired = 0;
    for (const p of await this.pending.list()) {
      if (p.state !== 'waiting' || Date.parse(p.createdAt) > cutoff) continue;
      if (!(await this.pending.decide(p.request.id))) continue; // decided meanwhile
      expired++;
      const text = `Nobody decided within ${describeDuration(limit)}. Ask again if it is still needed.`;
      await this.updateAll(p, this.describe(p.request, 'expired', text));
      await this.tell(p.requesterChatId, this.describe(p.request, 'expired', text));
      await this.recordDecision(p, 'expired', undefined, undefined);
      await this.pending.delete(p.request.id);
    }
    return expired;
  }

  /** Resolves when all work started by events so far has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.all([...this.background]);
  }

  // --- Events --------------------------------------------------------------

  private async onCommand(e: CommandEvent): Promise<void> {
    // Linking and help work before someone has linked their GitHub account.
    if (e.subcommand === 'link') {
      if (this.options.linker) await this.options.linker.start(e.context);
      else await this.tell(e.context.user.id, { title: 'Linking is not set up', text: 'Ask your RepoGate administrator to enable device flow.', status: 'failed' });
      return;
    }
    if (e.subcommand === '' || e.subcommand === 'help') {
      await this.tell(e.context.user.id, HELP);
      return;
    }
    const login = await this.loginOrPrompt(e.context);
    if (!login) return;
    switch (e.subcommand) {
      case 'create-repo':
      case 'repo':
        await this.options.chat.openForm(e.trigger, this.createRepositoryForm(e.context));
        return;
      case 'team':
      case 'team-member':
        if (this.options.features?.teamChanges === false) {
          await this.tell(e.context.user.id, { title: 'Team changes are turned off', text: 'This RepoGate is installed without the Members permission, so it cannot change team membership. Ask a GitHub organization owner.', status: 'info' });
          return;
        }
        await this.options.chat.openForm(e.trigger, TEAM_FORM_DEF);
        return;
      case 'access':
      case 'repo-access':
        await this.options.chat.openForm(e.trigger, ACCESS_FORM_DEF);
        return;
      case 'archive':
      case 'archive-repo':
        await this.options.chat.openForm(e.trigger, ARCHIVE_FORM_DEF);
        return;
      default:
        await this.tell(e.context.user.id, { ...HELP, title: `Unknown command "${e.subcommand}"` });
    }
  }

  private async onFormSubmit(e: FormSubmitEvent): Promise<FormResponse> {
    if (e.formId === DENY_NOTE_FORM) {
      this.track(this.decide(e.context, e.metadata ?? '', 'deny', e.values.note?.trim() || undefined));
      return { ok: true };
    }
    if (e.formId === TEAM_FORM || e.formId === ACCESS_FORM || e.formId === ARCHIVE_FORM) return this.onChangeForm(e);
    if (e.formId !== CREATE_REPOSITORY_FORM) return { ok: false, errors: { _form: 'Unknown form' } };

    const name = e.values.name?.trim() ?? '';
    const visibility = e.values.visibility ?? '';
    const team = e.values.team?.trim().toLowerCase() ?? '';
    const template = e.values.template?.trim() ?? '';
    const errors: Record<string, string> = {};
    if (!REPO_NAME.test(name) || name === '.' || name === '..') errors.name = 'Use letters, numbers, dots, hyphens and underscores (up to 100).';
    if (visibility !== 'private' && visibility !== 'internal') errors.visibility = 'Choose private or internal.';
    if (!TEAM_SLUG.test(team)) errors.team = 'Enter the team slug, as in the team\'s URL (for example platform-team).';
    if (template && !TEMPLATE.test(template)) errors.template = 'Enter a template repository as name or owner/name.';
    if (!errors.name && this.options.repositories) {
      try {
        if (await this.options.repositories.exists(name)) errors.name = `${name} already exists. Choose another name.`;
      } catch (err) {
        this.options.logger.warn({ err }, 'could not check whether the repository name is taken');
      }
    }
    if (Object.keys(errors).length) return { ok: false, errors };

    const login = await this.options.identities.githubLogin(e.context.workspaceId, e.context.user.id);
    if (!login) return { ok: false, errors: { name: 'Link your GitHub account first: /repogate link' } };

    const reason = e.values.reason?.trim();
    const request: ChangeRequest = {
      id: this.options.newId?.() ?? randomUUID(),
      type: 'create_repository',
      params: { name, visibility, team, ...(template ? { template } : {}) },
      requester: login,
      ...(reason ? { reason } : {}),
    };
    // Answer the form straight away; the rest happens after the acknowledgement.
    this.track(this.process(request, e.context.user.id));
    return { ok: true };
  }

  /** Team membership and repository access forms. */
  private async onChangeForm(e: FormSubmitEvent): Promise<FormResponse> {
    const v = e.values;
    const errors: Record<string, string> = {};
    let type: JobType;
    let params: Record<string, string>;

    if (e.formId === ARCHIVE_FORM) {
      const repository = v.repository?.trim() ?? '';
      if (!REPO_NAME.test(repository)) errors.repository = 'Enter a repository name.';
      else if ((v.confirm?.trim() ?? '') !== repository) errors.confirm = `Type ${repository} exactly to confirm.`;
      if (!v.reason?.trim()) errors.reason = 'Say why it is being archived; approvers and the record see it.';
      if (!errors.repository && this.options.repositories) {
        try {
          if (!(await this.options.repositories.exists(repository))) errors.repository = `${repository} does not exist.`;
        } catch (err) {
          this.options.logger.warn({ err }, 'could not check whether the repository exists');
        }
      }
      if (Object.keys(errors).length) return { ok: false, errors };
      type = 'archive_repository';
      params = { repository };
    } else if (e.formId === TEAM_FORM) {
      const team = v.team?.trim().toLowerCase() ?? '';
      const username = v.person?.trim().replace(/^@/, '') ?? '';
      if (!TEAM_SLUG.test(team)) errors.team = "Enter the team slug, as in the team's URL (for example platform-team).";
      if (!LOGIN.test(username)) errors.person = 'Enter a GitHub login.';
      if (v.action !== 'add' && v.action !== 'remove') errors.action = 'Choose add or remove.';
      const role = v.role === 'maintainer' ? 'maintainer' : 'member';
      if (Object.keys(errors).length) return { ok: false, errors };
      type = v.action === 'add' ? 'add_team_member' : 'remove_team_member';
      params = v.action === 'add' ? { team, username, role } : { team, username };
    } else {
      const repository = v.repository?.trim() ?? '';
      const kind = v.grantee_kind === 'team' ? 'team' : 'person';
      const grantee = v.grantee?.trim().replace(/^@/, '') ?? '';
      const role = v.role ?? '';
      if (!REPO_NAME.test(repository)) errors.repository = 'Enter a repository name.';
      if (kind === 'team' ? !TEAM_SLUG.test(grantee.toLowerCase()) : !LOGIN.test(grantee)) errors.grantee = kind === 'team' ? 'Enter a team slug.' : 'Enter a GitHub login.';
      if (v.action !== 'grant' && v.action !== 'remove') errors.action = 'Choose give or remove.';
      if (v.action === 'grant' && !(ROLES as readonly string[]).includes(role)) errors.role = 'Choose a role.';
      if (!errors.repository && this.options.repositories) {
        try {
          if (!(await this.options.repositories.exists(repository))) errors.repository = `${repository} does not exist.`;
        } catch (err) {
          this.options.logger.warn({ err }, 'could not check whether the repository exists');
        }
      }
      if (Object.keys(errors).length) return { ok: false, errors };
      const granting = v.action === 'grant';
      type = kind === 'team' ? (granting ? 'grant_team_repository' : 'revoke_team_repository') : granting ? 'add_collaborator' : 'remove_collaborator';
      params = { repository, ...(kind === 'team' ? { team: grantee.toLowerCase() } : { username: grantee }), ...(granting ? { role } : {}) };
    }

    const login = await this.options.identities.githubLogin(e.context.workspaceId, e.context.user.id);
    if (!login) return { ok: false, errors: { [e.formId === TEAM_FORM ? 'team' : 'repository']: 'Link your GitHub account first: /repogate link' } };
    const reason = v.reason?.trim();
    const request: ChangeRequest = { id: this.options.newId?.() ?? randomUUID(), type, params, requester: login, ...(reason ? { reason } : {}) };
    this.track(this.process(request, e.context.user.id));
    return { ok: true };
  }

  private async onDecision(e: DecisionEvent): Promise<void> {
    // Deny asks for an optional note first, when the chat app can show a form.
    if (e.decision === 'deny' && e.trigger) {
      const p = await this.pending.get(e.requestId);
      if (!p || p.state !== 'waiting') return this.alreadyDecided(e.context.user.id, p);
      await this.options.chat.openForm(e.trigger, {
        id: DENY_NOTE_FORM,
        title: 'Deny request',
        submitLabel: 'Deny',
        metadata: e.requestId,
        fields: [{ kind: 'text', id: 'note', label: 'Note for the requester', required: false, multiline: true, maxLength: 500 }],
      });
      return;
    }
    await this.decide(e.context, e.requestId, e.decision, undefined);
  }

  /** Checks who is deciding, then records the first decision only. */
  private async decide(context: ChatContext, requestId: string, decision: 'approve' | 'deny', note: string | undefined): Promise<void> {
    const p = await this.pending.get(requestId);
    if (!p || p.state !== 'waiting') return this.alreadyDecided(context.user.id, p);
    const approver = await this.loginOrPrompt(context);
    if (!approver) return;
    if (approver.toLowerCase() === p.request.requester.toLowerCase()) {
      await this.tell(context.user.id, { title: 'You cannot decide your own request.', status: 'refused' });
      return;
    }
    if (!(await this.options.policy.canApprove(approver, p.request))) {
      await this.tell(context.user.id, { title: 'You are not an approver for this request.', status: 'refused' });
      return;
    }

    // Threat model T4: a hijacked chat account must not be enough to approve
    // admin or maintain. The approver proves their GitHub account now.
    if (decision === 'approve' && HIGH_RISK_ROLES.has(p.request.params.role ?? '')) {
      if (!this.options.verifier) {
        await this.tell(context.user.id, { title: 'This approval needs GitHub confirmation, which is not set up.', text: 'Ask your RepoGate administrator to enable device flow.', status: 'refused' });
        return;
      }
      const proved = await this.options.verifier.verify(context, `approve ${p.request.params.role} access`);
      if (!proved) {
        await this.tell(context.user.id, { title: 'Approval not confirmed with GitHub', text: 'The request is still waiting. Click Approve again to retry.', status: 'info' });
        return;
      }
      if (proved.toLowerCase() !== approver.toLowerCase()) {
        this.options.logger.warn({ requestId, linked: approver, proved }, 'approver confirmed a different GitHub account');
        await this.tell(context.user.id, { title: 'Approval refused', text: `You confirmed GitHub account ${proved}, but this chat account is linked to ${approver}.`, status: 'refused' });
        return;
      }
    }

    // Atomic: if two approvers click at once, only one decision counts.
    if (!(await this.pending.decide(requestId))) return this.alreadyDecided(context.user.id, await this.pending.get(requestId));
    const decided: PendingRequest = { ...p, state: 'decided', decidedBy: approver };
    await this.pending.put(decided);

    if (decision === 'deny') {
      const text = `Denied by ${approver}${note ? `: ${note}` : ''}`;
      await this.updateAll(decided, this.describe(p.request, 'denied', text));
      await this.tell(p.requesterChatId, this.describe(p.request, 'denied', text));
      await this.recordDecision(decided, 'denied', approver, note);
      await this.pending.delete(requestId);
      return;
    }
    await this.updateAll(decided, this.describe(p.request, 'approved', `Approved by ${approver}`));
    await this.run(decided, approver);
  }

  private async alreadyDecided(chatUserId: string, p: PendingRequest | undefined): Promise<void> {
    await this.tell(chatUserId, { title: p?.decidedBy ? `This request has already been decided by ${p.decidedBy}.` : 'This request has already been decided.', status: 'info' });
  }

  // --- Steps ---------------------------------------------------------------

  private async process(request: ChangeRequest, requesterChatId: string): Promise<void> {
    const verdict = await this.options.policy.evaluate(request);
    if (!verdict.allowed) {
      await this.tell(requesterChatId, this.describe(request, 'refused', verdict.reason));
      return;
    }
    const createdAt = this.now().toISOString();
    if (verdict.approval === 'none') {
      const p: PendingRequest = { request, requesterChatId, state: 'decided', createdAt };
      await this.pending.put(p);
      await this.run(p, undefined);
      return;
    }
    if (verdict.approverDestinations.length === 0) {
      await this.tell(requesterChatId, this.describe(request, 'refused', `Nobody in ${verdict.approverGroup} can approve yet: they need to run /repogate link first.`));
      return;
    }
    const content = this.describe(request, 'pending', `Needs approval from ${verdict.approverGroup}`);
    const approvalMessages = [];
    for (const destination of verdict.approverDestinations) {
      try {
        approvalMessages.push(await this.options.chat.postDecision(destination, content, { requestId: request.id }));
      } catch (e) {
        this.options.logger.warn({ requestId: request.id, destination, err: e }, 'could not send an approval request');
      }
    }
    if (approvalMessages.length === 0) {
      await this.tell(requesterChatId, this.describe(request, 'failed', 'RepoGate could not reach any approver. Please try again later.'));
      return;
    }
    await this.pending.put({ request, requesterChatId, approvalMessages, state: 'waiting', createdAt });
    await this.tell(requesterChatId, this.describe(request, 'pending', `Waiting for ${verdict.approverGroup} to approve`));
  }

  private async run(p: PendingRequest, approver: string | undefined): Promise<void> {
    const { request } = p;
    const job = newJob({
      id: request.id,
      idempotencyKey: request.id,
      type: request.type,
      params: request.params,
      requester: request.requester,
      ...(approver !== undefined && { approver, approvedAt: new Date().toISOString() }),
    });
    let result: JobResult;
    try {
      result = await this.options.jobs.submit(job);
    } catch (e) {
      this.options.logger.error({ requestId: request.id, err: e }, 'job submission failed');
      result = { jobId: job.id, idempotencyKey: job.idempotencyKey, status: 'failed', reason: 'RepoGate could not reach its agent', finishedAt: new Date().toISOString() };
    }
    const detail =
      result.status === 'applied'
        ? result.commitSha
          ? `Done (recorded in commit ${result.commitSha.slice(0, 7)})${result.detail ? `. ${result.detail}` : ''}`
          : (result.detail ?? 'Done')
        : (result.reason ?? result.status);
    const base = this.describe(request, result.status, detail);
    const linkFields = [
      ...(result.links?.repository ? [{ label: 'Repository link', value: result.links.repository }] : []),
      ...(result.links?.commit ? [{ label: 'Recorded in', value: result.links.commit }] : []),
    ];
    const content = linkFields.length ? { ...base, fields: [...(base.fields ?? []), ...linkFields] } : base;
    await this.updateAll(p, content);
    await this.tell(p.requesterChatId, content);
    await this.pending.delete(request.id);
  }

  // --- Helpers -------------------------------------------------------------

  private createRepositoryForm(context: ChatContext): Form {
    return {
      id: CREATE_REPOSITORY_FORM,
      title: 'New repository',
      submitLabel: 'Request',
      fields: [
        { kind: 'text', id: 'name', label: 'Repository name', required: true, maxLength: 100 },
        {
          kind: 'select',
          id: 'visibility',
          label: 'Visibility',
          required: true,
          initial: 'private',
          choices: [
            { value: 'private', label: 'Private' },
            { value: 'internal', label: 'Internal' },
          ],
        },
        { kind: 'text', id: 'team', label: 'Owning team', required: true, maxLength: 100, hint: 'Team slug, as in the team URL. The team gets maintain access.' },
        { kind: 'text', id: 'template', label: 'Template repository', required: false, maxLength: 140, hint: 'Optional: name or owner/name of a template repository.' },
        { kind: 'text', id: 'reason', label: 'Why', required: false, multiline: true, maxLength: 500 },
      ],
      ...(context.channelId !== undefined && { metadata: context.channelId }),
    };
  }

  private describe(request: ChangeRequest, status: MessageContent['status'] & string, detail: string): MessageContent {
    const p = request.params;
    const who = p.username ?? (p.team && request.type !== 'add_team_member' && request.type !== 'remove_team_member' ? `team ${p.team}` : '');
    let title: string;
    let fields: Array<{ label: string; value: string }>;
    switch (request.type) {
      case 'add_team_member':
        title = `Add ${p.username} to team ${p.team} as ${p.role ?? 'member'}`;
        fields = [{ label: 'Team', value: p.team ?? '' }, { label: 'Person', value: p.username ?? '' }, { label: 'Team role', value: p.role ?? 'member' }];
        break;
      case 'remove_team_member':
        title = `Remove ${p.username} from team ${p.team}`;
        fields = [{ label: 'Team', value: p.team ?? '' }, { label: 'Person', value: p.username ?? '' }];
        break;
      case 'add_collaborator':
      case 'grant_team_repository':
        title = `Give ${who} ${p.role} access to ${p.repository}`;
        fields = [{ label: 'Repository', value: p.repository ?? '' }, { label: request.type === 'add_collaborator' ? 'Person' : 'Team', value: p.username ?? p.team ?? '' }, { label: 'Role', value: p.role ?? '' }];
        break;
      case 'archive_repository':
        title = `Archive repository ${p.repository}`;
        fields = [{ label: 'Repository', value: p.repository ?? '' }];
        break;
      case 'remove_collaborator':
      case 'revoke_team_repository':
        title = `Remove ${who}'s access to ${p.repository}`;
        fields = [{ label: 'Repository', value: p.repository ?? '' }, { label: request.type === 'remove_collaborator' ? 'Person' : 'Team', value: p.username ?? p.team ?? '' }];
        break;
      default:
        title = `Create repository ${p.name ?? ''}`;
        fields = [
          { label: 'Repository', value: p.name ?? '' },
          { label: 'Visibility', value: p.visibility ?? '' },
          ...(p.team ? [{ label: 'Owning team', value: p.team }] : []),
          ...(p.template ? [{ label: 'Template', value: p.template }] : []),
        ];
    }
    fields.push({ label: 'Requested by', value: request.requester });
    if (request.reason) fields.push({ label: 'Why', value: request.reason });
    return { title, text: detail, fields, status, summary: `${detail}: ${title}` };
  }

  private async loginOrPrompt(context: ChatContext): Promise<string | undefined> {
    const login = await this.options.identities.githubLogin(context.workspaceId, context.user.id);
    if (!login) {
      await this.tell(context.user.id, {
        title: 'Link your GitHub account first',
        text: 'Run `/repogate link` once so RepoGate knows your GitHub login.',
        status: 'info',
      });
    }
    return login;
  }

  /** Updates every approver's copy of the approval message. */
  private async updateAll(p: PendingRequest, content: MessageContent): Promise<void> {
    for (const ref of p.approvalMessages ?? []) {
      await this.options.chat.updateMessage(ref, content).catch((e: unknown) => this.options.logger.warn({ err: e, ref }, 'could not update an approval message'));
    }
  }

  /**
   * Records a denial or expiry as an audit commit. Only the agent can commit,
   * so it goes as an audit-only job; approvals are recorded in the change's
   * own commit. A failure is logged, not shown: the decision already stands.
   */
  private async recordDecision(p: PendingRequest, decision: 'denied' | 'expired', by: string | undefined, note: string | undefined): Promise<void> {
    const job = newJob(
      {
        id: `decision-${p.request.id}`,
        idempotencyKey: `decision-${p.request.id}`,
        type: 'record_decision',
        params: {
          decision,
          request_id: p.request.id,
          request_type: p.request.type,
          ...p.request.params,
          ...(by !== undefined && { decided_by: by }),
          ...(note !== undefined && { note }),
          ...(p.request.reason !== undefined && { reason: p.request.reason }),
        },
        requester: p.request.requester,
      },
      this.now(),
    );
    try {
      const result = await this.options.jobs.submit(job);
      if (result.status !== 'applied') this.options.logger.error({ requestId: p.request.id, result }, 'decision not recorded in git');
    } catch (e) {
      this.options.logger.error({ requestId: p.request.id, err: e }, 'decision not recorded in git');
    }
  }

  private async tell(chatUserId: string, content: MessageContent): Promise<void> {
    await this.options.chat.postMessage({ kind: 'user', id: chatUserId }, content);
  }

  private track(work: Promise<void>): void {
    const p = work.catch((e: unknown) => this.options.logger.error({ err: e }, 'request flow step failed'));
    this.background.add(p);
    void p.finally(() => this.background.delete(p));
  }
}

const REASON_FIELD = { kind: 'text', id: 'reason', label: 'Why', required: false, multiline: true, maxLength: 500 } as const;

const TEAM_FORM_DEF: Form = {
  id: TEAM_FORM,
  title: 'Team membership',
  submitLabel: 'Request',
  fields: [
    { kind: 'text', id: 'team', label: 'Team', required: true, maxLength: 100, hint: 'Team slug, as in the team URL.' },
    { kind: 'text', id: 'person', label: 'Person', required: true, maxLength: 40, hint: 'GitHub login.' },
    { kind: 'select', id: 'action', label: 'Change', required: true, initial: 'add', choices: [{ value: 'add', label: 'Add to the team' }, { value: 'remove', label: 'Remove from the team' }] },
    { kind: 'select', id: 'role', label: 'Team role (when adding)', required: false, initial: 'member', choices: [{ value: 'member', label: 'Member' }, { value: 'maintainer', label: 'Maintainer' }] },
    REASON_FIELD,
  ],
};

const ACCESS_FORM_DEF: Form = {
  id: ACCESS_FORM,
  title: 'Repository access',
  submitLabel: 'Request',
  fields: [
    { kind: 'text', id: 'repository', label: 'Repository', required: true, maxLength: 100 },
    { kind: 'select', id: 'grantee_kind', label: 'For', required: true, initial: 'person', choices: [{ value: 'person', label: 'A person' }, { value: 'team', label: 'A team' }] },
    { kind: 'text', id: 'grantee', label: 'Who', required: true, maxLength: 100, hint: 'GitHub login, or team slug.' },
    { kind: 'select', id: 'action', label: 'Change', required: true, initial: 'grant', choices: [{ value: 'grant', label: 'Give or change access' }, { value: 'remove', label: 'Remove access' }] },
    {
      kind: 'select',
      id: 'role',
      label: 'Role (when giving access)',
      required: false,
      choices: [
        { value: 'read', label: 'Read' },
        { value: 'triage', label: 'Triage' },
        { value: 'write', label: 'Write' },
        { value: 'maintain', label: 'Maintain' },
        { value: 'admin', label: 'Admin' },
      ],
    },
    REASON_FIELD,
  ],
};

const ARCHIVE_FORM_DEF: Form = {
  id: ARCHIVE_FORM,
  title: 'Archive repository',
  submitLabel: 'Request',
  fields: [
    { kind: 'text', id: 'repository', label: 'Repository', required: true, maxLength: 100 },
    { kind: 'text', id: 'confirm', label: 'Type the repository name to confirm', required: true, maxLength: 100, hint: 'Archived repositories become read-only for everyone.' },
    { kind: 'text', id: 'reason', label: 'Why', required: true, multiline: true, maxLength: 500 },
  ],
};
