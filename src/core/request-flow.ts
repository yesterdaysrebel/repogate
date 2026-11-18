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
/** Roles whose approval must be re-confirmed with GitHub (threat model T4). */
const HIGH_RISK_ROLES = new Set(['admin', 'maintain']);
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
  text: '/repogate create-repo: ask for a new repository\n/repogate link: link your GitHub account (once)\n/repogate help: this message',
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
      default:
        await this.tell(e.context.user.id, { ...HELP, title: `Unknown command "${e.subcommand}"` });
    }
  }

  private async onFormSubmit(e: FormSubmitEvent): Promise<FormResponse> {
    if (e.formId === DENY_NOTE_FORM) {
      this.track(this.decide(e.context, e.metadata ?? '', 'deny', e.values.note?.trim() || undefined));
      return { ok: true };
    }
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
        ? `Done${result.commitSha ? ` (recorded in commit ${result.commitSha.slice(0, 7)})` : ''}`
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
    const fields = [
      { label: 'Repository', value: request.params.name ?? '' },
      { label: 'Visibility', value: request.params.visibility ?? '' },
      ...(request.params.team ? [{ label: 'Owning team', value: request.params.team }] : []),
      ...(request.params.template ? [{ label: 'Template', value: request.params.template }] : []),
      { label: 'Requested by', value: request.requester },
      ...(request.reason ? [{ label: 'Why', value: request.reason }] : []),
    ];
    return { title: `Create repository ${request.params.name ?? ''}`, text: detail, fields, status, summary: `${detail}: create repository ${request.params.name ?? ''}` };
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
