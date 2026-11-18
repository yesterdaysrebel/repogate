import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/**
 * Settings come from an optional YAML file (`REPOGATE_CONFIG_FILE`) and from
 * environment variables; environment variables win. Everything is validated
 * at start, and an invalid or missing setting stops the program with a
 * message naming it.
 */

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;

const ConfigSchema = z.object({
  /** Only `all-in-one` exists until the network transport (S6-02). */
  mode: z.enum(['all-in-one']),
  logLevel: z.enum(LOG_LEVELS),
  github: z.object({
    org: z.string().min(1),
    policyRepository: z.string().min(1),
    /** Fixed branch the agent reads the policy from; never "the default branch" (record 0001). */
    policyBranch: z.string().min(1),
    settingsRepository: z.string().min(1),
    /** Branch of the settings repository the recorder commits to. */
    settingsBranch: z.string().min(1),
    /** Changes access (record 0003): Administration and Members, no Contents. */
    accessApp: z.object({ appId: z.string().regex(/^\d+$/, 'must be the numeric App ID'), privateKeyFile: z.string().min(1), clientId: z.string().min(1).optional() }),
    /** Writes the settings repository and reads the policy: Contents only. May be the same app in tests. */
    settingsApp: z.object({ appId: z.string().regex(/^\d+$/, 'must be the numeric App ID'), privateKeyFile: z.string().min(1) }),
  }),
  slack: z.object({
    botToken: z.string().regex(/^xoxb-/, 'must be a bot token (xoxb-…)'),
    appToken: z.string().regex(/^xapp-/, 'must be an app-level token (xapp-…)'),
  }),
  health: z.object({ port: z.coerce.number().int().min(0).max(65535) }),
  approvals: z.object({
    /** Undecided requests expire after this long: `24h`, `30m`. */
    timeoutMs: z.string().regex(/^[1-9][0-9]*(m|h)$/, 'must be a duration like 30m or 24h').transform((v) => Number(v.slice(0, -1)) * (v.endsWith('h') ? 3_600_000 : 60_000)),
    /** Optional channel that also receives approval requests. */
    channel: z.string().min(1).optional(),
  }),
  /** SQLite file on a persistent volume (record 0005); `:memory:` keeps nothing. */
  store: z.object({ path: z.string().min(1) }),
  policy: z.object({
    /** Path of the policy file in the policy repository. */
    path: z.string().min(1),
    /** Run even if the policy branch is unprotected (record 0003). Not recommended. */
    allowUnprotected: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]),
  }),
  setup: z.object({
    /** Start despite failed start-up checks (one app for both roles, etc.). Test setups only. */
    allowInsecure: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Where each setting can be given: its environment variable and file key. */
const SETTINGS: ReadonlyArray<{ path: string; env: string; default?: string; optional?: true }> = [
  { path: 'mode', env: 'REPOGATE_MODE', default: 'all-in-one' },
  { path: 'logLevel', env: 'REPOGATE_LOG_LEVEL', default: 'info' },
  { path: 'github.org', env: 'REPOGATE_GITHUB_ORG' },
  { path: 'github.policyRepository', env: 'REPOGATE_POLICY_REPOSITORY' },
  { path: 'github.policyBranch', env: 'REPOGATE_POLICY_BRANCH', default: 'main' },
  { path: 'github.settingsRepository', env: 'REPOGATE_SETTINGS_REPOSITORY' },
  { path: 'github.settingsBranch', env: 'REPOGATE_SETTINGS_BRANCH', default: 'main' },
  { path: 'github.accessApp.appId', env: 'REPOGATE_ACCESS_APP_ID' },
  { path: 'github.accessApp.privateKeyFile', env: 'REPOGATE_ACCESS_APP_PRIVATE_KEY_FILE' },
  { path: 'github.accessApp.clientId', env: 'REPOGATE_ACCESS_APP_CLIENT_ID', optional: true },
  { path: 'github.settingsApp.appId', env: 'REPOGATE_SETTINGS_APP_ID' },
  { path: 'github.settingsApp.privateKeyFile', env: 'REPOGATE_SETTINGS_APP_PRIVATE_KEY_FILE' },
  { path: 'slack.botToken', env: 'REPOGATE_SLACK_BOT_TOKEN' },
  { path: 'slack.appToken', env: 'REPOGATE_SLACK_APP_TOKEN' },
  { path: 'health.port', env: 'REPOGATE_HEALTH_PORT', default: '8080' },
  { path: 'store.path', env: 'REPOGATE_STORE_PATH', default: '/data/repogate.db' },
  { path: 'approvals.timeoutMs', env: 'REPOGATE_APPROVAL_TIMEOUT', default: '24h' },
  { path: 'approvals.channel', env: 'REPOGATE_APPROVAL_CHANNEL', optional: true },
  { path: 'policy.path', env: 'REPOGATE_POLICY_PATH', default: 'policy.yaml' },
  { path: 'policy.allowUnprotected', env: 'REPOGATE_ALLOW_UNPROTECTED_POLICY', default: 'false' },
  { path: 'setup.allowInsecure', env: 'REPOGATE_ALLOW_INSECURE_SETUP', default: 'false' },
];

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined),
    obj,
  );
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  let cur = obj;
  for (const key of keys.slice(0, -1)) {
    if (typeof cur[key] !== 'object' || cur[key] === null) cur[key] = {};
    cur = cur[key] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]!] = value;
}

function readFile(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new ConfigError([`Cannot read config file ${file}: ${(e as Error).message}`]);
  }
  const parsed: unknown = parseYaml(text);
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError([`Config file ${file} must contain a YAML mapping`]);
  }
  return parsed as Record<string, unknown>;
}

/** Loads and validates the configuration. Throws {@link ConfigError}. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const file = env.REPOGATE_CONFIG_FILE ? readFile(env.REPOGATE_CONFIG_FILE) : {};
  const merged: Record<string, unknown> = {};
  const problems: string[] = [];

  for (const s of SETTINGS) {
    const fromEnv = env[s.env];
    const value = fromEnv !== undefined && fromEnv !== '' ? fromEnv : (getPath(file, s.path) ?? s.default);
    if (value === undefined) {
      if (s.optional) continue;
      problems.push(`Missing required setting ${s.path}: set ${s.env}, or ${s.path} in the config file`);
      continue;
    }
    setPath(merged, s.path, value);
  }
  if (problems.length) throw new ConfigError(problems);

  const result = ConfigSchema.safeParse(merged);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => {
        const path = issue.path.join('.');
        const env = SETTINGS.find((s) => s.path === path)?.env;
        return `Invalid setting ${path}${env ? ` (${env})` : ''}: ${issue.message}`;
      }),
    );
  }
  return result.data;
}
