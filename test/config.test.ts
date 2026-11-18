import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const required = {
  REPOGATE_GITHUB_ORG: 'acme',
  REPOGATE_POLICY_REPOSITORY: 'repogate-policy',
  REPOGATE_SETTINGS_REPOSITORY: 'admin',
  REPOGATE_ACCESS_APP_ID: '101',
  REPOGATE_ACCESS_APP_PRIVATE_KEY_FILE: '/keys/access.pem',
  REPOGATE_SETTINGS_APP_ID: '102',
  REPOGATE_SETTINGS_APP_PRIVATE_KEY_FILE: '/keys/settings.pem',
  REPOGATE_SLACK_BOT_TOKEN: 'xoxb-1',
  REPOGATE_SLACK_APP_TOKEN: 'xapp-1',
};

function problems(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) return e.problems;
    throw e;
  }
  return [];
}

describe('loadConfig', () => {
  it('loads required settings from the environment and applies defaults', () => {
    expect(loadConfig(required)).toEqual({
      mode: 'all-in-one',
      logLevel: 'info',
      github: {
        org: 'acme',
        policyRepository: 'repogate-policy',
        policyBranch: 'main',
        settingsRepository: 'admin',
        settingsBranch: 'main',
        accessApp: { appId: '101', privateKeyFile: '/keys/access.pem' },
        settingsApp: { appId: '102', privateKeyFile: '/keys/settings.pem' },
      },
      slack: { botToken: 'xoxb-1', appToken: 'xapp-1' },
      health: { port: 8080 },
      store: { path: '/data/repogate.db' },
      approvals: { timeoutMs: 86_400_000 },
      policy: { path: 'policy.yaml', allowUnprotected: false },
      setup: { allowInsecure: false },
    });
  });

  it('reads the optional device-flow client id, and checks token shapes', () => {
    expect(loadConfig({ ...required, REPOGATE_ACCESS_APP_CLIENT_ID: 'Iv23abc' }).github.accessApp.clientId).toBe('Iv23abc');
    expect(problems({ ...required, REPOGATE_SLACK_BOT_TOKEN: 'xapp-wrong' })[0]).toMatch(/^Invalid setting slack.botToken \(REPOGATE_SLACK_BOT_TOKEN\): must be a bot token/);
  });

  it('names each missing required setting and how to set it', () => {
    const { REPOGATE_POLICY_REPOSITORY: _p, REPOGATE_SLACK_APP_TOKEN: _s, ...rest } = required;
    expect(problems(rest)).toEqual([
      'Missing required setting github.policyRepository: set REPOGATE_POLICY_REPOSITORY, or github.policyRepository in the config file',
      'Missing required setting slack.appToken: set REPOGATE_SLACK_APP_TOKEN, or slack.appToken in the config file',
    ]);
  });

  it('rejects an invalid value and names the variable', () => {
    const found = problems({ ...required, REPOGATE_LOG_LEVEL: 'loud' });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^Invalid setting logLevel \(REPOGATE_LOG_LEVEL\)/);
  });

  it('reads a YAML file, with environment variables taking precedence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'repogate-config-'));
    const file = join(dir, 'config.yaml');
    writeFileSync(file, 'logLevel: debug\ngithub:\n  org: from-file\n  policyRepository: policy\n  policyBranch: release\n  settingsRepository: admin\n');
    const { REPOGATE_GITHUB_ORG: _o, REPOGATE_POLICY_REPOSITORY: _p, REPOGATE_SETTINGS_REPOSITORY: _s, ...apps } = required;
    const config = loadConfig({ ...apps, REPOGATE_CONFIG_FILE: file, REPOGATE_GITHUB_ORG: 'from-env' });
    expect(config.logLevel).toBe('debug');
    expect(config.github).toMatchObject({ org: 'from-env', policyRepository: 'policy', policyBranch: 'release', settingsRepository: 'admin' });
  });

  it('parses the unprotected-policy override, and rejects other values', () => {
    expect(loadConfig({ ...required, REPOGATE_ALLOW_UNPROTECTED_POLICY: 'true' }).policy.allowUnprotected).toBe(true);
    expect(problems({ ...required, REPOGATE_ALLOW_UNPROTECTED_POLICY: 'yes' })[0]).toMatch(/^Invalid setting policy.allowUnprotected \(REPOGATE_ALLOW_UNPROTECTED_POLICY\)/);
  });

  it('reports an unreadable config file', () => {
    expect(problems({ ...required, REPOGATE_CONFIG_FILE: '/nonexistent/config.yaml' })[0]).toMatch(/^Cannot read config file/);
  });
});
