import type {
  ChatAdapter,
  ChatContext,
  ChatUser,
  CommandEvent,
  Decision,
  DecisionEvent,
  DecisionRequest,
  Destination,
  Form,
  FormResponse,
  FormSubmitEvent,
  FormTrigger,
  MessageContent,
  MessageRef,
} from '../../src/adapters/chat/index.js';

export type FakeCall =
  | { op: 'openForm'; trigger: FormTrigger; form: Form }
  | { op: 'postMessage'; destination: Destination; content: MessageContent; ref: MessageRef }
  | { op: 'postDecision'; destination: Destination; content: MessageContent; request: DecisionRequest; ref: MessageRef }
  | { op: 'updateMessage'; ref: MessageRef; content: MessageContent };

export interface FakeMessage {
  ref: MessageRef;
  content: MessageContent;
  request?: DecisionRequest;
  /** Every content the message has had, oldest first. */
  history: MessageContent[];
}

/**
 * In-memory chat adapter for tests. It records every call, and lets a test
 * play the user: run a command, submit the open form, click a button.
 * Core tests use it by default instead of a real chat app.
 */
export class FakeChatAdapter implements ChatAdapter {
  readonly name = 'fake';
  readonly calls: FakeCall[] = [];
  readonly messages = new Map<string, FakeMessage>();
  readonly users = new Map<string, ChatUser>();
  /** Forms opened, most recent last, with the trigger used. */
  readonly openForms: Array<{ trigger: FormTrigger; form: Form }> = [];
  started = false;

  private commandHandler?: (e: CommandEvent) => Promise<void>;
  private formHandler?: (e: FormSubmitEvent) => Promise<FormResponse>;
  private decisionHandler?: (e: DecisionEvent) => Promise<void>;
  private nextId = 1;

  constructor(readonly workspaceId = 'W-TEST') {}

  // --- ChatAdapter --------------------------------------------------------

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  onCommand(handler: (event: CommandEvent) => Promise<void>): void {
    this.commandHandler = handler;
  }

  async openForm(trigger: FormTrigger, form: Form): Promise<void> {
    this.calls.push({ op: 'openForm', trigger, form });
    this.openForms.push({ trigger, form });
  }

  onFormSubmit(handler: (event: FormSubmitEvent) => Promise<FormResponse>): void {
    this.formHandler = handler;
  }

  async postMessage(destination: Destination, content: MessageContent): Promise<MessageRef> {
    const ref = this.newRef(destination);
    this.messages.set(ref.id, { ref, content, history: [content] });
    this.calls.push({ op: 'postMessage', destination, content, ref });
    return ref;
  }

  async postDecision(destination: Destination, content: MessageContent, request: DecisionRequest): Promise<MessageRef> {
    const ref = this.newRef(destination);
    this.messages.set(ref.id, { ref, content, request, history: [content] });
    this.calls.push({ op: 'postDecision', destination, content, request, ref });
    return ref;
  }

  onDecision(handler: (event: DecisionEvent) => Promise<void>): void {
    this.decisionHandler = handler;
  }

  async updateMessage(ref: MessageRef, content: MessageContent): Promise<void> {
    const message = this.messages.get(ref.id);
    if (!message) throw new Error(`Unknown message ${ref.id}`);
    message.content = content;
    delete message.request; // buttons are removed on update
    message.history.push(content);
    this.calls.push({ op: 'updateMessage', ref, content });
  }

  async resolveUser(_workspaceId: string, userId: string): Promise<ChatUser> {
    return this.users.get(userId) ?? { id: userId, displayName: userId };
  }

  // --- Test helpers: act as a person --------------------------------------

  /** Adds a user so `resolveUser` returns a display name. */
  addUser(id: string, displayName = id): ChatUser {
    const user = { id, displayName };
    this.users.set(id, user);
    return user;
  }

  /** Runs `/repogate <text>` as `userId` in `channelId`. Returns the trigger used. */
  async runCommand(userId: string, text: string, channelId = 'C-TEST'): Promise<FormTrigger> {
    if (!this.commandHandler) throw new Error('No command handler registered');
    const [subcommand = '', ...rest] = text.trim().split(/\s+/);
    const trigger = { token: `trigger-${this.nextId++}` };
    await this.commandHandler({ context: this.context(userId, channelId), subcommand, args: rest.join(' '), trigger });
    return trigger;
  }

  /** Submits the most recently opened form (or the one with `formId`) with `values`. */
  async submitForm(userId: string, values: Record<string, string>, formId?: string): Promise<FormResponse> {
    if (!this.formHandler) throw new Error('No form handler registered');
    const open = [...this.openForms].reverse().find((f) => !formId || f.form.id === formId);
    if (!open) throw new Error(`No open form${formId ? ` with id ${formId}` : ''}`);
    const event: FormSubmitEvent = {
      context: this.context(userId),
      formId: open.form.id,
      ...(open.form.metadata !== undefined && { metadata: open.form.metadata }),
      values,
    };
    return this.formHandler(event);
  }

  /** Clicks approve or deny on the message carrying `requestId`, as `userId`. */
  async click(userId: string, requestId: string, decision: Decision): Promise<void> {
    if (!this.decisionHandler) throw new Error('No decision handler registered');
    const message = [...this.messages.values()].find((m) => m.request?.requestId === requestId);
    if (!message) throw new Error(`No message with buttons for request ${requestId}`);
    const channelId = message.ref.destination.kind === 'channel' ? message.ref.destination.id : undefined;
    await this.decisionHandler({ context: this.context(userId, channelId), requestId, decision, message: message.ref, trigger: { token: `trigger-${this.nextId++}` } });
  }

  /** Messages sent to a destination, oldest first. */
  messagesTo(destination: Destination): FakeMessage[] {
    return [...this.messages.values()].filter(
      (m) => m.ref.destination.kind === destination.kind && m.ref.destination.id === destination.id,
    );
  }

  private context(userId: string, channelId?: string): ChatContext {
    const user = this.users.get(userId) ?? { id: userId, displayName: userId };
    return { workspaceId: this.workspaceId, ...(channelId !== undefined && { channelId }), user };
  }

  private newRef(destination: Destination): MessageRef {
    return { destination, id: `m${this.nextId++}` };
  }
}
