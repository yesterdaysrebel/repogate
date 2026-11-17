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
  }),
  policy: z.object({
    /** Path of the policy file in the policy repository. */
    path: z.string().min(1),
    /** Run even if the policy branch is unprotected (record 0003). Not recommended. */
    allowUnprotected: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Where each setting can be given: its environment variable and file key. */
const SETTINGS: ReadonlyArray<{ path: string; env: string; default?: string }> = [
  { path: 'mode', env: 'REPOGATE_MODE', default: 'all-in-one' },
  { path: 'logLevel', env: 'REPOGATE_LOG_LEVEL', default: 'info' },
  { path: 'github.org', env: 'REPOGATE_GITHUB_ORG' },
  { path: 'github.policyRepository', env: 'REPOGATE_POLICY_REPOSITORY' },
  { path: 'github.policyBranch', env: 'REPOGATE_POLICY_BRANCH', default: 'main' },
  { path: 'github.settingsRepository', env: 'REPOGATE_SETTINGS_REPOSITORY' },
  { path: 'policy.path', env: 'REPOGATE_POLICY_PATH', default: 'policy.yaml' },
  { path: 'policy.allowUnprotected', env: 'REPOGATE_ALLOW_UNPROTECTED_POLICY', default: 'false' },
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
