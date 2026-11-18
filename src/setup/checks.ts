import type { GitHubClient } from '../github/client.js';
import { accessKind, checkPermissions, type AppKind } from '../github/permissions.js';
import type { Logger } from '../logger.js';

/**
 * Checks run at start (S2-05, S2-06, Gate A, threat-model review). Problems
 * stop RepoGate unless REPOGATE_ALLOW_INSECURE_SETUP is set (test setups where
 * one app plays both roles); warnings are logged and shown on /readyz.
 */
export interface StartupCheckResult {
  /** The access app's kind: without Members, team changes are off. */
  readonly accessKind: AppKind;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export class StartupCheckError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`RepoGate will not start until these are fixed:\n${problems.map((p) => `  - ${p}`).join('\n')}\nSee docs/install.md. For a test setup only, REPOGATE_ALLOW_INSECURE_SETUP=true starts anyway.`);
    this.name = 'StartupCheckError';
  }
}

interface Installation {
  permissions: Record<string, string | undefined>;
  repositorySelection: 'all' | 'selected';
}

async function installation(client: GitHubClient): Promise<Installation> {
  const auth = (await client.auth({ type: 'installation' })) as { permissions?: Record<string, string>; repositorySelection?: 'all' | 'selected' };
  if (!auth.permissions) throw new Error('could not read the app installation (is the client an app installation?)');
  return { permissions: auth.permissions, repositorySelection: auth.repositorySelection ?? 'selected' };
}

export async function runStartupChecks(options: {
  accessClient: GitHubClient;
  settingsClient: GitHubClient;
  org: string;
  policyRepository: string;
  settingsRepository: string;
  /** True when one app is configured as both (test setups). */
  sameApp: boolean;
  logger: Logger;
}): Promise<StartupCheckResult> {
  const { accessClient, settingsClient, org, policyRepository, settingsRepository } = options;
  const problems: string[] = [];
  const warnings: string[] = [];

  // 1. Each app has exactly the permissions it needs (record 0003).
  const access = await installation(accessClient);
  const kind = accessKind(access.permissions);
  if (options.sameApp) {
    problems.push('The access app and the settings app are the same app. They must be two apps so that neither key can both change access and rewrite the record (record 0003).');
  } else {
    const a = checkPermissions(kind, access.permissions);
    if (a.extra.length) problems.push(`The access app has permissions it must not have: ${a.extra.join(', ')}. Remove them in the app's settings, then accept the change on the installation.`);
    if (a.missing.length) problems.push(`The access app is missing: ${a.missing.join(', ')}.`);
    const settings = await installation(settingsClient);
    const s = checkPermissions('settings', settings.permissions);
    if (s.extra.length) problems.push(`The settings app has permissions it must not have: ${s.extra.join(', ')}. In particular it must not have Pull requests: a bot's approval would count as a review (spike S2).`);
    if (s.missing.length) problems.push(`The settings app is missing: ${s.missing.join(', ')}.`);
  }

  // 2. The access app cannot reach the policy or settings repository (spike S2 run F).
  if (access.repositorySelection === 'all') {
    problems.push(`The access app is installed on all repositories, which includes ${policyRepository} and ${settingsRepository}. Install it on selected repositories instead, leaving those two out: otherwise it could switch off the policy branch's protection.`);
  } else {
    const repos = await accessClient.paginate('GET /installation/repositories', { per_page: 100 });
    const names = new Set(repos.map((r) => r.name.toLowerCase()));
    for (const r of [policyRepository, settingsRepository]) {
      if (names.has(r.toLowerCase())) problems.push(`The access app can reach ${r}. Remove ${r} from the access app's installation: it could otherwise change its rules (spike S2).`);
    }
  }

  // 3. The settings repository is private: it holds requesters and their reasons.
  try {
    const { data } = await settingsClient.request('GET /repos/{owner}/{repo}', { owner: org, repo: settingsRepository });
    if (!data.private) problems.push(`The settings repository ${settingsRepository} is public. Make it private: it records who asked for access and why.`);
  } catch (e) {
    problems.push(`The settings app cannot read ${settingsRepository} (${(e as Error).message}). Install the settings app on it.`);
  }

  // 4. Only administrators can write to the settings repository (threat model T6).
  try {
    const people = await settingsClient.paginate('GET /repos/{owner}/{repo}/collaborators', { owner: org, repo: settingsRepository, affiliation: 'all', per_page: 100 });
    const writers = people.filter((p) => p.permissions?.push && !p.permissions?.admin).map((p) => p.login);
    if (writers.length) warnings.push(`People who can write to ${settingsRepository} but are not administrators: ${writers.join(', ')}. Anyone who can write there can change access through safe-settings without RepoGate.`);
  } catch {
    warnings.push(`Could not list who can write to ${settingsRepository}. Make sure only administrators can (threat model T6).`);
  }

  for (const w of warnings) options.logger.warn(w);
  return { accessKind: kind, problems, warnings };
}
