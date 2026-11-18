/**
 * The GitHub App permissions RepoGate needs, from design record 0003 and
 * spike S2. The single source for the app manifests (S2-05) and for the
 * start-up check that each installed app has exactly these, no more.
 */
export type AppKind = 'access' | 'access-no-members' | 'settings';

export type Level = 'read' | 'write';

export const EXPECTED: Readonly<Record<AppKind, Readonly<Record<string, Level>>>> = {
  // Changes access. No Contents: it cannot change code (record 0003).
  access: { administration: 'write', members: 'write', metadata: 'read' },
  // The same without Members: no team changes, and no way to make someone an
  // organization owner (threat model T1).
  'access-no-members': { administration: 'write', metadata: 'read' },
  // Writes the settings repository and reads the policy. No Pull requests: a
  // bot's approval must never count as a review (spike S2).
  settings: { contents: 'write', metadata: 'read' },
};

export const DESCRIPTION: Readonly<Record<AppKind, string>> = {
  access: 'RepoGate access app: creates repositories and changes access. Install on selected repositories, not the policy or settings repository.',
  'access-no-members': 'RepoGate access app without team changes: creates repositories and changes repository access. Install on selected repositories, not the policy or settings repository.',
  settings: 'RepoGate settings app: records every change in the settings repository and reads the policy. Install on the settings and policy repositories only.',
};

export interface PermissionCheck {
  /** Permissions the app has beyond what it needs. */
  readonly extra: string[];
  /** Permissions it needs but lacks or has at a lower level. */
  readonly missing: string[];
}

/** Compares an installation's permissions with what this kind of app needs. */
export function checkPermissions(kind: AppKind, actual: Readonly<Record<string, string | undefined>>): PermissionCheck {
  const expected = EXPECTED[kind];
  const extra = Object.entries(actual)
    .filter(([name, level]) => level !== undefined && !(name in expected))
    .map(([name, level]) => `${name}: ${level}`)
    .sort();
  const missing = Object.entries(expected)
    .filter(([name, level]) => !(actual[name] === level || (level === 'read' && actual[name] === 'write')))
    .map(([name, level]) => `${name}: ${level}`)
    .sort();
  return { extra, missing };
}

/** Which access-app kind an installation is: with or without Members. */
export function accessKind(actual: Readonly<Record<string, string | undefined>>): AppKind {
  return actual.members === 'write' ? 'access' : 'access-no-members';
}

/** A GitHub App manifest (https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). */
export function manifest(kind: AppKind, options: { name: string; url: string; redirectUrl: string }) {
  return {
    name: options.name,
    url: options.url,
    description: DESCRIPTION[kind],
    // No webhooks: the agent calls GitHub; GitHub never calls it.
    hook_attributes: { url: 'https://example.invalid/repogate-has-no-webhook', active: false },
    redirect_url: options.redirectUrl,
    public: false,
    request_oauth_on_install: false,
    setup_on_update: false,
    default_events: [],
    default_permissions: { ...EXPECTED[kind] },
  };
}
