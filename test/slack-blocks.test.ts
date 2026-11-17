import { describe, expect, it } from 'vitest';
import { APPROVE_ACTION, DENY_ACTION, OPEN_FORM_ACTION, escape, formLauncher, parseCommand, readValues, toBlocks, toErrors, toModal } from '../src/adapters/slack/blocks.js';
import type { Form } from '../src/adapters/chat/index.js';

const form: Form = {
  id: 'create_repository',
  title: 'New repository',
  submitLabel: 'Request',
  metadata: 'C123',
  fields: [
    { kind: 'text', id: 'name', label: 'Repository name', required: true, maxLength: 100 },
    { kind: 'select', id: 'visibility', label: 'Visibility', required: true, initial: 'private', choices: [{ value: 'private', label: 'Private' }, { value: 'internal', label: 'Internal' }] },
    { kind: 'text', id: 'reason', label: 'Why', required: false, multiline: true, hint: 'Shown to approvers' },
  ],
};

describe('toModal', () => {
  it('turns the field list into a Slack modal', () => {
    const modal = toModal(form);
    expect(modal).toMatchObject({ type: 'modal', callback_id: 'create_repository', private_metadata: 'C123', title: { text: 'New repository' }, submit: { text: 'Request' } });
    expect(modal.blocks).toEqual([
      { type: 'input', block_id: 'name', optional: false, label: { type: 'plain_text', text: 'Repository name', emoji: true }, element: { type: 'plain_text_input', action_id: 'value', multiline: false, max_length: 100 } },
      {
        type: 'input',
        block_id: 'visibility',
        optional: false,
        label: { type: 'plain_text', text: 'Visibility', emoji: true },
        element: {
          type: 'static_select',
          action_id: 'value',
          options: [
            { text: { type: 'plain_text', text: 'Private', emoji: true }, value: 'private' },
            { text: { type: 'plain_text', text: 'Internal', emoji: true }, value: 'internal' },
          ],
          initial_option: { text: { type: 'plain_text', text: 'Private', emoji: true }, value: 'private' },
        },
      },
      { type: 'input', block_id: 'reason', optional: true, label: { type: 'plain_text', text: 'Why', emoji: true }, hint: { type: 'plain_text', text: 'Shown to approvers', emoji: true }, element: { type: 'plain_text_input', action_id: 'value', multiline: true } },
    ]);
  });

  it('shortens a title longer than Slack allows', () => {
    expect(toModal({ ...form, title: 'A title that is far too long for Slack' }).title.text).toHaveLength(24);
  });
});

describe('readValues', () => {
  it('reads text and select values by field id and drops empty optional fields', () => {
    expect(
      readValues({
        name: { value: { value: 'billing' } },
        visibility: { value: { selected_option: { value: 'internal' } } },
        reason: { value: { value: null } },
      }),
    ).toEqual({ name: 'billing', visibility: 'internal' });
  });
});

describe('toErrors', () => {
  it('maps field errors, and puts a form-level error on the first field', () => {
    expect(toErrors({ fieldIds: ['name', 'visibility'] }, { visibility: 'Choose one', _form: 'Link first' })).toEqual({ visibility: 'Choose one', name: 'Link first' });
  });
});

describe('toBlocks', () => {
  it('renders status in words as well as an emoji, title, text and fields', () => {
    const blocks = toBlocks({ title: 'Create repository billing', text: 'Done', status: 'applied', fields: [{ label: 'Requested by', value: 'alice' }] });
    expect(blocks[0]).toEqual({ type: 'section', text: { type: 'mrkdwn', text: ':white_check_mark: Done\n*Create repository billing*' } });
    expect(blocks[2]).toEqual({ type: 'section', fields: [{ type: 'mrkdwn', text: '*Requested by*\nalice' }] });
  });

  it('adds approve and deny buttons carrying the request id', () => {
    const blocks = toBlocks({ title: 't' }, { requestId: 'req-1' });
    expect(blocks.at(-1)).toMatchObject({
      type: 'actions',
      elements: [
        { action_id: APPROVE_ACTION, value: 'req-1', style: 'primary' },
        { action_id: DENY_ACTION, value: 'req-1', style: 'danger' },
      ],
    });
  });

  it('escapes user text so it cannot inject mentions or links', () => {
    expect(escape('<!channel> & <https://evil|click>')).toBe('&lt;!channel&gt; &amp; &lt;https://evil|click&gt;');
    expect(JSON.stringify(toBlocks({ title: '<!here>', fields: [{ label: 'Why', value: '<@U1>' }] }))).not.toContain('<!here>');
  });
});

describe('formLauncher', () => {
  it('is a message with an Open form button carrying the launch id', () => {
    expect(formLauncher('New repository', 'L1').at(-1)).toMatchObject({ type: 'actions', elements: [{ action_id: OPEN_FORM_ACTION, value: 'L1', text: { text: 'Open form' } }] });
  });
});

describe('parseCommand', () => {
  it('accepts what people type in the app chat', () => {
    for (const text of ['create-repo', '/create-repo', '/repogate create-repo', '  /RepoGate   Create-Repo ']) {
      expect(parseCommand(text)).toEqual({ subcommand: 'create-repo', args: '' });
    }
  });

  it('splits the subcommand from its arguments, case-insensitively', () => {
    expect(parseCommand('  Create-Repo  billing private ')).toEqual({ subcommand: 'create-repo', args: 'billing private' });
    expect(parseCommand('')).toEqual({ subcommand: '', args: '' });
  });
});
