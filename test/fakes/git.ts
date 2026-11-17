import { createHash } from 'node:crypto';

/**
 * An in-memory git repository behind GitHub's git data and contents API, for
 * recorder tests. Files are a flat path → text map per commit. Branch
 * updates without `force` are rejected unless they fast-forward, like GitHub.
 */
interface Commit {
  sha: string;
  parent: string | undefined;
  files: Map<string, string>;
  message: string;
}

export class FakeGitRepo {
  readonly commits = new Map<string, Commit>();
  private readonly trees = new Map<string, Map<string, string>>();
  head: string;
  /** Delay for each request, so concurrent recorders interleave. */
  latencyMs = 0;

  constructor(
    readonly owner = 'acme',
    readonly repo = 'admin',
    readonly branch = 'main',
    files: Record<string, string> = { 'README.md': 'settings\n' },
  ) {
    const root = this.addCommit(undefined, new Map(Object.entries(files)), 'Initial commit');
    this.head = root.sha;
  }

  /** Files at the branch head. */
  get files(): Map<string, string> {
    return this.commits.get(this.head)!.files;
  }

  /** Commits from the head back to the root, newest first. */
  log(): Commit[] {
    const out: Commit[] = [];
    for (let c = this.commits.get(this.head); c; c = c.parent ? this.commits.get(c.parent) : undefined) out.push(c);
    return out;
  }

  /** Simulates someone else pushing a commit. */
  pushOther(path: string, content: string): void {
    const files = new Map(this.files);
    files.set(path, content);
    this.head = this.addCommit(this.head, files, `other: ${path}`).sha;
  }

  private addCommit(parent: string | undefined, files: Map<string, string>, message: string): Commit {
    const sha = createHash('sha1').update(`${parent}${message}${[...files].join()}${this.commits.size}`).digest('hex');
    const c = { sha, parent, files, message };
    this.commits.set(sha, c);
    this.trees.set(`t${sha}`, files);
    return c;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const base = `/repos/${this.owner}/${this.repo}`;
    const path = decodeURIComponent(url.pathname);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (method === 'GET' && path === `${base}/git/ref/heads/${this.branch}`) return this.json(200, { object: { sha: this.head } });
    const commitGet = path.match(new RegExp(`^${base}/git/commits/([0-9a-f]+)$`));
    if (method === 'GET' && commitGet) {
      const c = this.commits.get(commitGet[1]!);
      return c ? this.json(200, { sha: c.sha, tree: { sha: `t${c.sha}` } }) : this.json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && path === `${base}/git/trees`) {
      const baseFiles = this.trees.get(String(body.base_tree));
      if (!baseFiles) return this.json(422, { message: 'base_tree not found' });
      const files = new Map(baseFiles);
      for (const e of body.tree as Array<{ path: string; content?: string; sha?: null }>) {
        if (e.sha === null) files.delete(e.path);
        else files.set(e.path, e.content ?? '');
      }
      const sha = `t${createHash('sha1').update([...files].join() + Math.random()).digest('hex')}`;
      this.trees.set(sha, files);
      return this.json(201, { sha });
    }
    if (method === 'POST' && path === `${base}/git/commits`) {
      const files = this.trees.get(String(body.tree));
      const parents = body.parents as string[];
      if (!files) return this.json(422, { message: 'tree not found' });
      const c = this.addCommit(parents[0], files, String(body.message));
      // An app's API commit is signed by GitHub.
      return this.json(201, { sha: c.sha, verification: { verified: true, reason: 'valid' } });
    }
    if (method === 'PATCH' && path === `${base}/git/refs/heads/${this.branch}`) {
      const c = this.commits.get(String(body.sha));
      if (!c) return this.json(422, { message: 'Object does not exist' });
      if (!body.force && c.parent !== this.head) return this.json(422, { message: 'Update is not a fast forward' });
      this.head = c.sha;
      return this.json(200, { object: { sha: c.sha } });
    }
    const content = path.match(new RegExp(`^${base}/contents/(.+)$`));
    if (method === 'GET' && content) {
      const at = this.commits.get(url.searchParams.get('ref') ?? this.head) ?? this.commits.get(this.head)!;
      const text = at.files.get(content[1]!);
      return text === undefined ? this.json(404, { message: 'Not Found' }) : new Response(text, { status: 200, headers: { 'content-type': 'application/vnd.github.raw+json' } });
    }
    if (method === 'GET' && path === `${base}/commits`) {
      const filePath = url.searchParams.get('path');
      const hits = this.log().filter((c) => {
        if (!filePath) return true;
        const parent = c.parent ? this.commits.get(c.parent) : undefined;
        return c.files.get(filePath) !== parent?.files.get(filePath);
      });
      return this.json(200, hits.slice(0, Number(url.searchParams.get('per_page') ?? 30)).map((c) => ({ sha: c.sha })));
    }
    return this.json(404, { message: `Fake git has no route for ${method} ${path}` });
  }) as typeof fetch;

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }
}
