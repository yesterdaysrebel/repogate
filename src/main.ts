import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { PolicyUnprotectedError } from './policy/store.js';
import { StartupCheckError } from './setup/checks.js';

async function main(): Promise<void> {
  // `repogate setup …` creates the GitHub Apps from their manifests (S2-05).
  if (process.argv[2] === 'setup') {
    const { runSetup } = await import('./setup/cli.js');
    process.exit(await runSetup(process.argv.slice(3)));
  }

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
  const app = await buildApp(config, logger);
  try {
    await app.start();
  } catch (e) {
    if (e instanceof PolicyUnprotectedError || e instanceof StartupCheckError) {
      logger.fatal({ err: e }, e.message);
      process.exit(3);
    }
    throw e;
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    await app.stop();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

void main();
