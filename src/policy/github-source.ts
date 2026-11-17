import type { PolicySource } from './store.js';

/**
 * Reads the policy file from GitHub, on the branch named in configuration,
 * never "the default branch" (record 0001; spike S2 showed the default branch
 * can be moved). The token comes from the settings app's installation; the
 * executor (S1-07) provides it.
 */
export class GitHubPolicySource implements PolicySource {
  readonly location: string;

  constructor(
    private readonly options: {
      owner: string;
      repo: string;
      branch: string;
      path: string;
      token: () => Promise<string>;
      apiUrl?: string;
      fetch?: typeof fetch;
    },
  ) {
    this.location = `${options.owner}/${options.repo}@${options.branch}:${options.path}`;
  }

  private async get(path: string, accept = 'application/vnd.github+json'): Promise<Response> {
    const base = this.options.apiUrl ?? 'https://api.github.com';
    const res = await (this.options.fetch ?? fetch)(`${base}${path}`, {
      headers: {
        accept,
        authorization: `Bearer ${await this.options.token()}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'repogate',
      },
    });
    return res;
  }

  async fetch(): Promise<{ text: string; commitSha: string }> {
    const { owner, repo, branch, path } = this.options;
    const enc = encodeURIComponent;
    // Resolve the branch to a commit first, then read the file at that exact
    // commit, so the text and the SHA always belong together.
    const ref = await this.get(`/repos/${enc(owner)}/${enc(repo)}/commits/${enc(branch)}`, 'application/vnd.github.sha');
    if (!ref.ok) throw new Error(`branch ${branch}: HTTP ${ref.status}`);
    const commitSha = (await ref.text()).trim();
    const file = await this.get(
      `/repos/${enc(owner)}/${enc(repo)}/contents/${path.split('/').map(enc).join('/')}?ref=${commitSha}`,
      'application/vnd.github.raw+json',
    );
    if (!file.ok) throw new Error(`${path} at ${commitSha.slice(0, 7)}: HTTP ${file.status}`);
    return { text: await file.text(), commitSha };
  }

  async protection(): Promise<{ protected: boolean; detail: string }> {
    const { owner, repo, branch } = this.options;
    const enc = encodeURIComponent;
    const res = await this.get(`/repos/${enc(owner)}/${enc(repo)}/rules/branches/${enc(branch)}`);
    if (!res.ok) return { protected: false, detail: `could not read branch rules: HTTP ${res.status}` };
    const rules = (await res.json()) as Array<{ type: string }>;
    const types = new Set(rules.map((r) => r.type));
    if (!types.has('pull_request')) return { protected: false, detail: 'no active ruleset requires a pull request' };
    return { protected: true, detail: `active rules: ${[...types].sort().join(', ')}` };
  }
}
