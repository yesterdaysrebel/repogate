/**
 * Manual test harness for the Slack adapter (S1-05). Not part of the product.
 *
 * Runs the real Slack adapter, request flow and device-flow linking, with a
 * stand-in policy (every request needs approval, posted to one channel) and a
 * stand-in agent that reports success without touching GitHub. The full
 * program is wired in S1-09.
 *
 *   SLACK_BOT_TOKEN, SLACK_APP_TOKEN   from the Slack app
 *   APPROVER_CHANNEL                   channel id for approval messages (C…)
 *   GITHUB_CLIENT_ID                   access app client id, device flow enabled
 *   HEALTH_PORT                        default 8080
 */
import { SlackAdapter } from '../adapters/slack/index.js';
import { DeviceFlowLinker } from '../core/device-link.js';
import { InMemoryIdentityLinks } from '../core/identity.js';
import { RequestFlow } from '../core/request-flow.js';
import { startHealthServer } from '../health.js';
import { createLogger } from '../logger.js';

const need = (name: string): string => {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`Missing ${name}\n`);
    process.exit(2);
  }
  return v;
};

const logger = createLogger({ level: 'debug' });
const chat = new SlackAdapter({ botToken: need('SLACK_BOT_TOKEN'), appToken: need('SLACK_APP_TOKEN'), logger });
const identities = new InMemoryIdentityLinks();
const linker = new DeviceFlowLinker({ clientId: need('GITHUB_CLIENT_ID'), identities, chat, logger });
const approverChannel = need('APPROVER_CHANNEL');

new RequestFlow({
  chat,
  identities,
  linker,
  logger,
  policy: {
    evaluate: async () => ({ allowed: true, approval: 'required', approverGroup: 'demo approvers', approverDestinations: [{ kind: 'channel', id: approverChannel }] }),
    canApprove: async () => true,
  },
  jobs: {
    submit: async (job) => {
      logger.info({ job }, 'demo: job would go to the agent');
      return { jobId: job.id, idempotencyKey: job.idempotencyKey, status: 'applied', commitSha: 'demo0000000', finishedAt: new Date().toISOString() };
    },
  },
});

await startHealthServer({
  port: Number(process.env.HEALTH_PORT ?? 8080),
  checks: [{ name: 'slack', check: () => ({ ok: chat.connectionState === 'connected', state: chat.connectionState }) }],
});
await chat.start();
logger.info('Slack demo running: try /repogate help, /repogate link, /repogate create-repo');
