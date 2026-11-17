import { Agent, denyAllPolicy, type JobExecutor } from './agent/agent.js';
import { ConfigError, loadConfig } from './config.js';
import { ControlPlane } from './control-plane/control-plane.js';
import { InMemoryJobQueue } from './core/queue.js';
import { createLogger } from './logger.js';

/** Until the executor exists (S1-07), applying anything is an error. */
const notYetExecutor: JobExecutor = {
  async execute() {
    throw new Error('Executor not implemented yet');
  },
};

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`${e.message}\n`);
      process.exit(2);
    }
    throw e;
  }

  const logger = createLogger({ level: config.logLevel });
  const queue = new InMemoryJobQueue();
  const agent = new Agent({ queue, policy: denyAllPolicy, executor: notYetExecutor, logger: logger.child({ part: 'agent' }) });
  const controlPlane = new ControlPlane({ queue, logger: logger.child({ part: 'control-plane' }) });

  agent.start();
  logger.info({ mode: config.mode, org: config.github.org, policyBranch: config.github.policyBranch }, 'RepoGate started');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    controlPlane.close();
    await queue.close();
    await agent.stop();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

void main();
