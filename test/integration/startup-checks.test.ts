/**
 * Start-up checks against the real test organization. The test app plays
 * both roles and is installed on all repositories, which is exactly what the
 * checks must refuse; this confirms they catch it on real GitHub.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { installationClient } from '../../src/github/client.js';
import { runStartupChecks } from '../../src/setup/checks.js';
import { captureLogger } from '../helpers.js';

const env = process.env;
const key = env.REPOGATE_IT_PRIVATE_KEY ?? (env.REPOGATE_IT_PRIVATE_KEY_PATH ? readFileSync(env.REPOGATE_IT_PRIVATE_KEY_PATH, 'utf8') : undefined);
const configured = Boolean(env.REPOGATE_IT_ORG && env.REPOGATE_IT_APP_ID && key);

describe.skipIf(!configured)('start-up checks, live', () => {
  it('refuse the test setup: one app for both roles, installed on all repositories', async () => {
    const { logger } = captureLogger();
    const client = await installationClient({ appId: env.REPOGATE_IT_APP_ID!, privateKey: key!, org: env.REPOGATE_IT_ORG!, logger });
    const result = await runStartupChecks({ accessClient: client, settingsClient: client, org: env.REPOGATE_IT_ORG!, policyRepository: 'repogate-policy', settingsRepository: 'admin', sameApp: true, logger });
    expect(result.accessKind).toBe('access');
    expect(result.problems).toEqual(
      expect.arrayContaining([expect.stringMatching(/are the same app/), expect.stringMatching(/installed on all repositories/)]),
    );
    // The settings repository (admin) is private in the test organization.
    expect(result.problems.some((p) => p.includes('is public'))).toBe(false);
  }, 60_000);
});
