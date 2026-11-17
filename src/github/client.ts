import { App, Octokit } from 'octokit';
import type { Logger } from '../logger.js';

export type GitHubClient = InstanceType<typeof Octokit>;

export interface ClientOverrides {
  fetch?: typeof fetch;
  /** Milliseconds per retry step; tests shorten it. */
  retryAfterBaseValue?: number;
  /** Tests switch off the throttle, which spaces writes about a second apart. */
  throttle?: boolean;
}

/**
 * Retries server errors (5xx) up to 3 times with growing waits; never retries
 * 400, 401, 403, 404, 410, 422 or 451 (Octokit's defaults). Rate limits are
 * waited out twice before giving up (S4-02 refines this).
 */
export function clientOptions(logger: Logger, overrides: ClientOverrides = {}) {
  const log = logger.child({ component: 'github' });
  return {
    userAgent: 'repogate',
    log: {
      // Octokit's own log lines never include the token; they go through the
      // redacting logger anyway.
      debug: (msg: string) => log.debug(msg),
      info: (msg: string) => log.debug(msg),
      warn: (msg: string) => log.warn(msg),
      error: (msg: string) => log.error(msg),
    },
    retry: { retries: 3, ...(overrides.retryAfterBaseValue !== undefined && { retryAfterBaseValue: overrides.retryAfterBaseValue }) },
    throttle: {
      enabled: overrides.throttle ?? true,
      onRateLimit: (retryAfter: number, options: { method: string; url: string }, _o: unknown, retryCount: number) => {
        log.warn({ retryAfter, method: options.method, url: options.url }, 'GitHub rate limit hit');
        return retryCount < 2;
      },
      onSecondaryRateLimit: (retryAfter: number, options: { method: string; url: string }, _o: unknown, retryCount: number) => {
        log.warn({ retryAfter, method: options.method, url: options.url }, 'GitHub secondary rate limit hit');
        return retryCount < 2;
      },
    },
    ...(overrides.fetch && { request: { fetch: overrides.fetch } }),
  };
}

/**
 * A client authenticated as a GitHub App installation on `org`. Installation
 * tokens last an hour; Octokit caches them and requests a new one before
 * expiry. The private key and tokens are never logged.
 */
export async function installationClient(options: {
  appId: string;
  privateKey: string;
  org: string;
  logger: Logger;
  overrides?: ClientOverrides;
}): Promise<GitHubClient> {
  const app = new App({
    appId: options.appId,
    privateKey: options.privateKey,
    Octokit: Octokit.defaults(clientOptions(options.logger, options.overrides)),
  });
  const { data } = await app.octokit.request('GET /orgs/{org}/installation', { org: options.org });
  options.logger.info({ org: options.org, installationId: data.id, appSlug: data.app_slug }, 'GitHub App installation found');
  return app.getInstallationOctokit(data.id);
}
