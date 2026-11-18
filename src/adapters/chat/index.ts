/**
 * Chat adapter interface (design record 0004).
 *
 * This is the contract every chat app implements: Slack first, then
 * Microsoft Teams and community adapters. The core works only with the types
 * in this file. Nothing here may mention a specific chat app, and
 * `src/core`, `src/policy` and `src/agent` may import only this module, never
 * an adapter (a lint rule enforces it). Guide for adapter authors:
 * docs/adapters.md.
 *
 * Handlers are async. Chat apps expect an acknowledgement within a few
 * seconds (Slack: 3 s), so an adapter acknowledges the event first and then
 * awaits the handler. The only exception is form validation, where the
 * handler's answer must go back in the acknowledgement; form handlers must
 * therefore only validate and return quickly, and do slow work afterwards.
 */

// ---------------------------------------------------------------------------
// People and places

/** A person as the chat app knows them. `id` is stable for the workspace. */
export interface ChatUser {
  readonly id: string;
  readonly displayName: string;
}

/** Where an event happened. `workspaceId` identifies the chat workspace or tenant. */
export interface ChatContext {
  readonly workspaceId: string;
  /** Absent for events outside a channel, such as a form submission. */
  readonly channelId?: string;
  readonly user: ChatUser;
}

/** Where to post a message: a channel, or a direct message to one person. */
export type Destination =
  | { readonly kind: 'channel'; readonly id: string }
  | { readonly kind: 'user'; readonly id: string };

/** Identifies a posted message so it can be updated later. Opaque to the core. */
export interface MessageRef {
  readonly destination: Destination;
  readonly id: string;
}

// ---------------------------------------------------------------------------
// Forms

/**
 * Permission to open a form, granted by a user action (for example a slash
 * command). Opaque to the core; chat apps typically let it be used once and
 * only for a few seconds.
 */
export interface FormTrigger {
  readonly token: string;
}

export interface Choice {
  readonly value: string;
  readonly label: string;
}

interface FieldBase {
  /** Key of the value in the submission. */
  readonly id: string;
  readonly label: string;
  readonly required: boolean;
  readonly hint?: string;
  /** Pre-filled value. */
  readonly initial?: string;
}

export interface TextField extends FieldBase {
  readonly kind: 'text';
  readonly multiline?: boolean;
  readonly maxLength?: number;
  readonly placeholder?: string;
}

export interface SelectField extends FieldBase {
  readonly kind: 'select';
  readonly choices: readonly Choice[];
}

/** A form field described in chat-neutral terms; each adapter renders it in its own UI. */
export type FormField = TextField | SelectField;

export interface Form {
  /** Identifies the form in the submission event. */
  readonly id: string;
  readonly title: string;
  readonly submitLabel: string;
  readonly fields: readonly FormField[];
  /**
   * Opaque string returned unchanged with the submission, for example the
   * channel the command came from. Adapters must not interpret it. Keep it
   * short (Slack allows 3,000 characters).
   */
  readonly metadata?: string;
}

/** Values keyed by field id. Empty optional fields are absent. */
export type FormValues = Readonly<Record<string, string>>;

/** A form handler's answer: accept, or show errors next to fields and keep the form open. */
export type FormResponse = { readonly ok: true } | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

// ---------------------------------------------------------------------------
// Messages

export type MessageStatus = 'pending' | 'approved' | 'denied' | 'applied' | 'refused' | 'failed' | 'expired' | 'info';

/** Message content in chat-neutral terms; each adapter renders it. */
export interface MessageContent {
  readonly title: string;
  readonly text?: string;
  readonly fields?: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly status?: MessageStatus;
  /** Plain-text fallback for notifications and screen readers; defaults to the title. */
  readonly summary?: string;
}

/** Approve and deny buttons attached to a message. */
export interface DecisionRequest {
  /** Returned with the click so the core can find the request. */
  readonly requestId: string;
  readonly approveLabel?: string;
  readonly denyLabel?: string;
}

export type Decision = 'approve' | 'deny';

// ---------------------------------------------------------------------------
// Events

export interface CommandEvent {
  readonly context: ChatContext;
  /** First word after the command, for example `access` in `/repogate access`. Empty if none. */
  readonly subcommand: string;
  /** The rest of the text after the subcommand, trimmed. */
  readonly args: string;
  readonly trigger: FormTrigger;
}

export interface FormSubmitEvent {
  readonly context: ChatContext;
  readonly formId: string;
  readonly metadata?: string;
  readonly values: FormValues;
}

export interface DecisionEvent {
  readonly context: ChatContext;
  readonly requestId: string;
  readonly decision: Decision;
  readonly message: MessageRef;
  /** Lets the core open a form in reply to the click (for example a note when denying). */
  readonly trigger?: FormTrigger;
}

// ---------------------------------------------------------------------------
// The adapter

export interface ChatAdapter {
  /** Short lower-case name, for logs and configuration, for example `slack`. */
  readonly name: string;

  /** Connect to the chat app. Handlers must be registered before this is called. */
  start(): Promise<void>;
  stop(): Promise<void>;

  /** Receive the product's command (`/repogate …` in Slack). One handler; a second call replaces it. */
  onCommand(handler: (event: CommandEvent) => Promise<void>): void;

  /** Show a form to the person whose action produced `trigger`. */
  openForm(trigger: FormTrigger, form: Form): Promise<void>;

  /**
   * Receive form submissions. The handler's response decides whether the form
   * closes (`ok: true`) or shows field errors. It must return quickly.
   */
  onFormSubmit(handler: (event: FormSubmitEvent) => Promise<FormResponse>): void;

  /** Post a message. */
  postMessage(destination: Destination, content: MessageContent): Promise<MessageRef>;

  /** Post a message with approve and deny buttons. */
  postDecision(destination: Destination, content: MessageContent, request: DecisionRequest): Promise<MessageRef>;

  /** Receive approve and deny clicks. */
  onDecision(handler: (event: DecisionEvent) => Promise<void>): void;

  /** Replace a message's content. Buttons on it are removed. */
  updateMessage(ref: MessageRef, content: MessageContent): Promise<void>;

  /**
   * Look up a chat user. Linking a chat user to a GitHub login is done by the
   * core, not the adapter (record 0004, device flow).
   */
  resolveUser(workspaceId: string, userId: string): Promise<ChatUser>;
}
