import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const required = {
  REPOGATE_GITHUB_ORG: 'acme',
  REPOGATE_POLICY_REPOSITORY: 'repogate-policy',
  REPOGATE_SETTINGS_REPOSITORY: 'admin',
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
      github: { org: 'acme', policyRepository: 'repogate-policy', policyBranch: 'main', settingsRepository: 'admin' },
      policy: { path: 'policy.yaml', allowUnprotected: false },
    });
  });

  it('names each missing required setting and how to set it', () => {
    const found = problems({ REPOGATE_GITHUB_ORG: 'acme' });
    expect(found).toEqual([
      'Missing required setting github.policyRepository: set REPOGATE_POLICY_REPOSITORY, or github.policyRepository in the config file',
      'Missing required setting github.settingsRepository: set REPOGATE_SETTINGS_REPOSITORY, or github.settingsRepository in the config file',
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
    const config = loadConfig({ REPOGATE_CONFIG_FILE: file, REPOGATE_GITHUB_ORG: 'from-env' });
    expect(config.logLevel).toBe('debug');
    expect(config.github).toEqual({ org: 'from-env', policyRepository: 'policy', policyBranch: 'release', settingsRepository: 'admin' });
  });

  it('parses the unprotected-policy override, and rejects other values', () => {
    expect(loadConfig({ ...required, REPOGATE_ALLOW_UNPROTECTED_POLICY: 'true' }).policy.allowUnprotected).toBe(true);
    expect(problems({ ...required, REPOGATE_ALLOW_UNPROTECTED_POLICY: 'yes' })[0]).toMatch(/^Invalid setting policy.allowUnprotected \(REPOGATE_ALLOW_UNPROTECTED_POLICY\)/);
  });

  it('reports an unreadable config file', () => {
    expect(problems({ ...required, REPOGATE_CONFIG_FILE: '/nonexistent/config.yaml' })[0]).toMatch(/^Cannot read config file/);
  });
});
