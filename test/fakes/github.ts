/**
 * A tiny in-memory GitHub REST API, served through a `fetch` function, for
 * unit tests. It knows repositories, installations and installation tokens,
 * records every request, and can fail on demand.
 */
export interface FakeRepo {
  name: string;
  visibility: 'private' | 'internal' | 'public';
  archived?: boolean;
}

export interface FakeFailure {
  method: string;
  /** Path prefix, for example `/orgs/acme/repos`. */
  path: string;
  status: number;
  /** How many times to fail before behaving normally. */
  times: number;
  /** Apply the request first, then fail (a response lost after the change was made). */
  afterApplying?: boolean;
}

export class FakeGitHub {
  readonly repos = new Map<string, FakeRepo>();
  readonly requests: Array<{ method: string; path: string; authorization: string | null }> = [];
  readonly failures: FakeFailure[] = [];
  /** Team slug → repository name → permission. */
  readonly teamAccess = new Map<string, Map<string, string>>();
  /** GitHub login → team slugs, for the GraphQL team lookup. */
  readonly teamsOf = new Map<string, string[]>();
  readonly teams = new Set<string>();
  /** Repository name → login → permission (direct collaborators). */
  readonly collaborators = new Map<string, Map<string, string>>();
  /** Team slug → login → role. */
  readonly memberships = new Map<string, Map<string, 'member' | 'maintainer'>>();
  /** Logins in the organization; others get invitations. */
  readonly orgMembers = new Set<string>();
  token = 'ghs_FAKE_INSTALLATION_TOKEN_123';
  /** What the app installation reports (start-up checks). */
  installationPermissions: Record<string, string> = { administration: 'write', members: 'write', metadata: 'read' };
  repositorySelection: 'all' | 'selected' = 'selected';
  /** Repositories the installation can reach (for GET /installation/repositories). */
  installationRepos: string[] = [];

  constructor(readonly org = 'acme') {}

  fail(failure: FakeFailure): void {
    this.failures.push(failure);
  }

  count(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.path === path).length;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    const headers = new Headers(init?.headers);
    this.requests.push({ method, path, authorization: headers.get('authorization') });

    // Real responses carry their URL; Octokit's pagination reads it.
    const withUrl = (res: Response) => Object.defineProperty(res, 'url', { value: url.toString() });
    const failure = this.failures.find((f) => f.times > 0 && f.method === method && path.startsWith(f.path));
    if (failure) {
      failure.times -= 1;
      if (failure.afterApplying) this.handle(method, path, init);
      return withUrl(this.json(failure.status, { message: `Injected ${failure.status}` }));
    }
    return withUrl(this.handle(method, path, init));
  }) as typeof fetch;

  private handle(method: string, path: string, init?: RequestInit): Response {
    const org = this.org;
    if (method === 'GET' && path === `/orgs/${org}/installation`) return this.json(200, { id: 42, app_slug: 'repogate-test' });
    if (method === 'POST' && path === '/app/installations/42/access_tokens') {
      return this.json(201, { token: this.token, expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: this.installationPermissions, repository_selection: this.repositorySelection });
    }
    if (method === 'GET' && path === '/installation/repositories') {
      return this.json(200, { total_count: this.installationRepos.length, repositories: this.installationRepos.map((name) => ({ name, full_name: `${this.org}/${name}` })) });
    }
    if (method === 'POST' && path === `/orgs/${org}/repos`) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; visibility?: FakeRepo['visibility'] };
      if (this.repos.has(body.name.toLowerCase())) {
        return this.json(422, { message: 'Repository creation failed.', errors: [{ field: 'name', message: 'name already exists on this account' }] });
      }
      const repo: FakeRepo = { name: body.name, visibility: body.visibility ?? 'private' };
      this.repos.set(body.name.toLowerCase(), repo);
      return this.json(201, this.repoJson(repo));
    }
    if (method === 'POST' && path === '/graphql') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { variables: { login: string } };
      const slugs = this.teamsOf.get(body.variables.login.toLowerCase()) ?? [];
      return this.json(200, { data: { organization: { teams: { nodes: slugs.map((slug) => ({ slug })), pageInfo: { hasNextPage: false, endCursor: null } } } } });
    }
    const teamRepo = path.match(new RegExp(`^/orgs/${org}/teams/([^/]+)/repos/${org}/([^/]+)$`));
    if (method === 'PUT' && teamRepo) {
      const [, team, repo] = teamRepo as unknown as [string, string, string];
      if (!this.teams.has(team) || !this.repos.has(repo.toLowerCase())) return this.json(404, { message: 'Not Found' });
      const body = JSON.parse(String(init?.body ?? '{}')) as { permission?: string };
      if (!this.teamAccess.has(team)) this.teamAccess.set(team, new Map());
      this.teamAccess.get(team)!.set(repo.toLowerCase(), body.permission ?? 'pull');
      return new Response(null, { status: 204 });
    }
    const collab = path.match(new RegExp(`^/repos/${org}/([^/]+)/collaborators(?:/([^/]+))?$`));
    if (collab) {
      const repo = collab[1]!.toLowerCase();
      if (!this.repos.has(repo)) return this.json(404, { message: 'Not Found' });
      if (!this.collaborators.has(repo)) this.collaborators.set(repo, new Map());
      const list = this.collaborators.get(repo)!;
      const user = collab[2]?.toLowerCase();
      if (method === 'GET' && !user) {
        const roleName: Record<string, string> = { pull: 'read', triage: 'triage', push: 'write', maintain: 'maintain', admin: 'admin' };
        return this.json(200, [...list].map(([login, perm]) => ({ login, role_name: roleName[perm], permissions: { pull: true, push: perm === 'push' || perm === 'maintain' || perm === 'admin', admin: perm === 'admin' } })));
      }
      if (method === 'PUT' && user) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { permission?: string };
        list.set(user, body.permission ?? 'push');
        return new Response(this.orgMembers.has(user) ? null : JSON.stringify({ id: 1 }), { status: this.orgMembers.has(user) ? 204 : 201 });
      }
      if (method === 'DELETE' && user) {
        list.delete(user);
        return new Response(null, { status: 204 });
      }
    }
    const membership = path.match(new RegExp(`^/orgs/${org}/teams/([^/]+)/memberships/([^/]+)$`));
    if (membership) {
      const [, team, user] = membership as unknown as [string, string, string];
      if (!this.teams.has(team)) return this.json(404, { message: 'Not Found' });
      if (!this.memberships.has(team)) this.memberships.set(team, new Map());
      const list = this.memberships.get(team)!;
      const login = user.toLowerCase();
      if (method === 'GET') return list.has(login) ? this.json(200, { role: list.get(login), state: 'active' }) : this.json(404, { message: 'Not Found' });
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { role?: 'member' | 'maintainer' };
        list.set(login, body.role ?? 'member');
        return this.json(200, { role: body.role ?? 'member', state: this.orgMembers.has(login) ? 'active' : 'pending' });
      }
      if (method === 'DELETE') {
        list.delete(login);
        return new Response(null, { status: 204 });
      }
    }
    const repoTeams = path.match(new RegExp(`^/repos/${org}/([^/]+)/teams$`));
    if (method === 'GET' && repoTeams) {
      const repo = repoTeams[1]!.toLowerCase();
      const out = [...this.teamAccess].filter(([, repos]) => repos.has(repo)).map(([slug, repos]) => ({ slug, permission: repos.get(repo) }));
      return this.json(200, out);
    }
    if (method === 'DELETE' && teamRepo) {
      const [, team, repo] = teamRepo as unknown as [string, string, string];
      this.teamAccess.get(team)?.delete(repo.toLowerCase());
      return new Response(null, { status: 204 });
    }
    const m = path.match(new RegExp(`^/repos/${org}/([^/]+)$`));
    if (m) {
      const repo = this.repos.get(m[1]!.toLowerCase());
      if (method === 'GET') return repo ? this.json(200, this.repoJson(repo)) : this.json(404, { message: 'Not Found' });
      if (method === 'PATCH') {
        if (!repo) return this.json(404, { message: 'Not Found' });
        const body = JSON.parse(String(init?.body ?? '{}')) as { archived?: boolean; visibility?: FakeRepo['visibility'] };
        if (body.archived !== undefined) repo.archived = body.archived;
        if (body.visibility !== undefined) repo.visibility = body.visibility;
        return this.json(200, this.repoJson(repo));
      }
      if (method === 'DELETE') {
        if (!repo) return this.json(404, { message: 'Not Found' });
        this.repos.delete(m[1]!.toLowerCase());
        return new Response(null, { status: 204 });
      }
    }
    return this.json(404, { message: `Fake GitHub has no route for ${method} ${path}` });
  }

  private repoJson(repo: FakeRepo) {
    return { name: repo.name, full_name: `${this.org}/${repo.name}`, visibility: repo.visibility, private: repo.visibility !== 'public', archived: Boolean(repo.archived), html_url: `https://github.com/${this.org}/${repo.name}` };
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }
}
