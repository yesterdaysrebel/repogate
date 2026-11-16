// Spike S1 (S0-04): does a Socket Mode app receive a slash command, a modal
// submission and a button click with no public address, and does it reconnect
// by itself after a network drop? Throwaway code: not part of the product.
import bolt from '@slack/bolt';
import { appendFileSync } from 'node:fs';

const { App, LogLevel } = bolt;
const LOG = process.env.SPIKE_LOG ?? 'spike-events.log';

function record(event, detail = '') {
  const line = `${new Date().toISOString()} ${event} ${detail}`.trim();
  console.log(line);
  appendFileSync(LOG, line + '\n');
}

for (const name of ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']) {
  if (!process.env[name]) {
    console.error(`Missing ${name}. See README.md.`);
    process.exit(1);
  }
}

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true,
  logLevel: LogLevel.INFO,
});

// 1. Slash command -> open a modal.
app.command('/repogate-spike', async ({ ack, body, client }) => {
  await ack();
  record('slash_command', `user=${body.user_id}`);
  await client.views.open({
    trigger_id: body.trigger_id,
    view: {
      type: 'modal',
      callback_id: 'spike_form',
      private_metadata: body.channel_id,
      title: { type: 'plain_text', text: 'Spike form' },
      submit: { type: 'plain_text', text: 'Submit' },
      blocks: [
        {
          type: 'input',
          block_id: 'repo',
          label: { type: 'plain_text', text: 'Repository name' },
          element: { type: 'plain_text_input', action_id: 'value' },
        },
      ],
    },
  });
});

// 2. Modal submission -> post a message with a button.
app.view('spike_form', async ({ ack, view, body, client }) => {
  await ack();
  const repo = view.state.values.repo.value.value;
  record('modal_submission', `user=${body.user.id} repo=${repo}`);
  await client.chat.postMessage({
    channel: view.private_metadata,
    text: `Request for ${repo}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `Request: create *${repo}*` } },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'spike_approve',
            style: 'primary',
            text: { type: 'plain_text', text: 'Approve' },
            value: repo,
          },
        ],
      },
    ],
  });
});

// 3. Button click -> update the message.
app.action('spike_approve', async ({ ack, body, action, client }) => {
  await ack();
  record('button_click', `user=${body.user.id} repo=${action.value}`);
  await client.chat.update({
    channel: body.channel.id,
    ts: body.message.ts,
    text: `Approved ${action.value}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `Approved by <@${body.user.id}>: *${action.value}*` } },
    ],
  });
});

// Connection lifecycle, for the reconnection test.
const socket = app.receiver.client;
for (const state of ['connecting', 'connected', 'reconnecting', 'disconnecting', 'disconnected']) {
  socket.on(state, () => record(`socket_${state}`));
}

await app.start();
record('app_started');
