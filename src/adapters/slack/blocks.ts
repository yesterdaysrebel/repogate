import type { KnownBlock, ModalView } from '@slack/types';
import type { DecisionRequest, Form, FormField, FormValues, MessageContent, MessageStatus } from '../chat/index.js';

/**
 * Translation between the chat-neutral forms and messages of the chat
 * interface and Slack's Block Kit. Pure functions, unit-tested without Slack.
 */

export const APPROVE_ACTION = 'repogate_approve';
export const DENY_ACTION = 'repogate_deny';
/** Button that opens a form requested by a typed message in the app chat. */
export const OPEN_FORM_ACTION = 'repogate_open_form';
/** action_id of every form input; the block_id is the field id. */
export const VALUE_ACTION = 'value';

/** Readable without colour (docs/adapters.md). */
const STATUS: Record<MessageStatus, string> = {
  pending: ':hourglass_flowing_sand: Waiting for approval',
  approved: ':white_check_mark: Approved',
  denied: ':no_entry_sign: Denied',
  applied: ':white_check_mark: Done',
  refused: ':no_entry: Refused',
  failed: ':warning: Failed',
  expired: ':alarm_clock: Expired',
  info: ':information_source: Info',
};

/** Slack's mrkdwn treats &, < and > specially; user text must not inject links or mentions. */
export function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const plain = (text: string, max = 150) => ({ type: 'plain_text' as const, text: text.length > max ? `${text.slice(0, max - 1)}…` : text, emoji: true });

function input(field: FormField): KnownBlock {
  const base = {
    type: 'input' as const,
    block_id: field.id,
    optional: !field.required,
    label: plain(field.label, 2000),
    ...(field.hint !== undefined && { hint: plain(field.hint, 2000) }),
  };
  if (field.kind === 'text') {
    return {
      ...base,
      element: {
        type: 'plain_text_input',
        action_id: VALUE_ACTION,
        multiline: field.multiline ?? false,
        ...(field.maxLength !== undefined && { max_length: field.maxLength }),
        ...(field.placeholder !== undefined && { placeholder: plain(field.placeholder) }),
        ...(field.initial !== undefined && { initial_value: field.initial }),
      },
    };
  }
  const options = field.choices.map((c) => ({ text: plain(c.label, 75), value: c.value }));
  const initial = options.find((o) => o.value === field.initial);
  return {
    ...base,
    element: { type: 'static_select', action_id: VALUE_ACTION, options, ...(initial && { initial_option: initial }) },
  };
}

export function toModal(form: Form): ModalView {
  return {
    type: 'modal',
    callback_id: form.id,
    title: plain(form.title, 24),
    submit: plain(form.submitLabel, 24),
    close: plain('Cancel', 24),
    ...(form.metadata !== undefined && { private_metadata: form.metadata }),
    blocks: form.fields.map(input),
  };
}

/** Shape of `view.state.values` that we read. */
export type ViewStateValues = Record<string, Record<string, { value?: string | null; selected_option?: { value: string } | null }>>;

/** Reads submitted values by field id; empty optional fields are left out. */
export function readValues(values: ViewStateValues): FormValues {
  const out: Record<string, string> = {};
  for (const [blockId, actions] of Object.entries(values)) {
    const a = actions[VALUE_ACTION];
    const v = a?.selected_option?.value ?? a?.value ?? undefined;
    if (v !== undefined && v !== null && v !== '') out[blockId] = v;
  }
  return out;
}

/**
 * Form errors for Slack's `response_action: errors`. Slack attaches errors to
 * input blocks, so a form-level error (`_form`) goes on the first field.
 */
export function toErrors(form: { fieldIds: readonly string[] }, errors: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, message] of Object.entries(errors)) {
    const target = form.fieldIds.includes(key) ? key : form.fieldIds[0];
    if (target) out[target] = out[target] ? `${out[target]} ${message}` : message;
  }
  return out;
}

/** Message blocks, plus approve and deny buttons when `request` is given. */
export function toBlocks(content: MessageContent, request?: DecisionRequest): KnownBlock[] {
  const status = content.status ? `${STATUS[content.status]}\n` : '';
  const blocks: KnownBlock[] = [{ type: 'section', text: { type: 'mrkdwn', text: `${status}*${escape(content.title)}*` } }];
  if (content.text) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: escape(content.text) } });
  const fields = (content.fields ?? []).slice(0, 10).map((f) => ({ type: 'mrkdwn' as const, text: `*${escape(f.label)}*\n${escape(f.value) || '–'}` }));
  if (fields.length) blocks.push({ type: 'section', fields });
  if (request) {
    blocks.push({
      type: 'actions',
      block_id: 'decision',
      elements: [
        { type: 'button', action_id: APPROVE_ACTION, style: 'primary', text: plain(request.approveLabel ?? 'Approve', 75), value: request.requestId },
        { type: 'button', action_id: DENY_ACTION, style: 'danger', text: plain(request.denyLabel ?? 'Deny', 75), value: request.requestId },
      ],
    });
  }
  return blocks;
}

/** Plain-text fallback for notifications and screen readers. */
export function fallbackText(content: MessageContent): string {
  return content.summary ?? content.title;
}

/**
 * Splits `<subcommand> <args>`. Accepts what people type in the app chat too:
 * a leading `/repogate` or `/` is ignored, so `create-repo`, `/create-repo`
 * and `/repogate create-repo` are the same.
 */
export function parseCommand(text: string): { subcommand: string; args: string } {
  const cleaned = text.trim().replace(/^\/repogate\b/i, '').trim().replace(/^\//, '');
  const [subcommand = '', ...rest] = cleaned.split(/\s+/);
  return { subcommand: subcommand.toLowerCase(), args: rest.join(' ') };
}

/** Message with a button that opens a form; used when the request came from a typed message. */
export function formLauncher(formTitle: string, launchId: string): KnownBlock[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: `*${escape(formTitle)}*\nClick the button to fill in the form.` } },
    { type: 'actions', block_id: 'launch', elements: [{ type: 'button', action_id: OPEN_FORM_ACTION, style: 'primary', text: plain('Open form', 75), value: launchId }] },
  ];
}
