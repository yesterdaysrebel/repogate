import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { manifest, type AppKind } from '../github/permissions.js';

/**
 * `repogate setup github-app`: creates one of RepoGate's GitHub Apps from its
 * manifest (S2-05). It serves a page on localhost that posts the manifest to
 * GitHub; GitHub creates the app in the organization and redirects back with
 * a one-time code, which is exchanged for the app's ID and private key. The
 * key is written to a file only its owner can read, and never printed.
 */
export interface SetupOptions {
  org: string;
  kind: AppKind;
  /** Where to write the private key (PEM). */
  keyFile: string;
  name?: string;
  port?: number;
  /** Overwrite an existing key file. */
  force?: boolean;
  githubUrl?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
  out?: (line: string) => void;
}

export interface CreatedApp {
  id: number;
  slug: string;
  clientId: string;
  htmlUrl: string;
  keyFile: string;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Page that sends the manifest to GitHub with one click. */
export function startPage(options: { org: string; manifestJson: string; state: string; githubUrl: string }): string {
  const action = `${options.githubUrl}/organizations/${encodeURIComponent(options.org)}/settings/apps/new?state=${encodeURIComponent(options.state)}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Create RepoGate GitHub App</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; line-height: 1.5">
<h1>Create the RepoGate GitHub App</h1>
<p>This creates the app in <strong>${escapeHtml(options.org)}</strong> with exactly the permissions RepoGate needs. GitHub asks you to confirm.</p>
<form action="${escapeHtml(action)}" method="post">
<input type="hidden" name="manifest" value="${escapeHtml(options.manifestJson)}">
<button type="submit" style="font-size: 1.1rem; padding: .5rem 1rem">Create the app on GitHub</button>
</form>
</body></html>`;
}

/** Exchanges the one-time code for the app's details and private key. */
export async function convert(code: string, options: { apiUrl?: string; fetch?: typeof fetch }): Promise<{ id: number; slug: string; client_id: string; html_url: string; pem: string }> {
  const res = await (options.fetch ?? fetch)(`${options.apiUrl ?? 'https://api.github.com'}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'repogate', 'x-github-api-version': '2022-11-28' },
  });
  if (!res.ok) throw new Error(`GitHub refused the app code: HTTP ${res.status}. The code is valid for one hour; start again.`);
  const data = (await res.json()) as { id: number; slug: string; client_id: string; html_url: string; pem: string };
  if (!data.pem || !data.id) throw new Error('GitHub did not return the app ID and key');
  return data;
}

/** Writes the key so only the owner can read it (mode 600). Refuses to overwrite unless forced. */
export function writeKey(file: string, pem: string, force = false): void {
  if (existsSync(file) && !force) throw new Error(`${file} already exists; pass --force to overwrite it`);
  writeFileSync(file, pem, { mode: 0o600, flag: force ? 'w' : 'wx' });
}

/** Runs the flow: resolves when the app has been created and its key saved. */
export function createApp(options: SetupOptions): { url: string; done: Promise<CreatedApp>; server: Server } {
  const port = options.port ?? 3000;
  const githubUrl = options.githubUrl ?? 'https://github.com';
  const out = options.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const state = randomBytes(16).toString('hex');
  const name = options.name ?? `RepoGate ${options.kind === 'settings' ? 'settings' : 'access'} ${options.org}`.slice(0, 34);
  const manifestJson = JSON.stringify(manifest(options.kind, { name, url: 'https://github.com/yesterdaysrebel/repogate', redirectUrl: `http://localhost:${port}/callback` }));

  let resolve!: (a: CreatedApp) => void;
  let reject!: (e: Error) => void;
  const done = new Promise<CreatedApp>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(startPage({ org: options.org, manifestJson, state, githubUrl }));
      return;
    }
    if (url.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get('code');
    if (url.searchParams.get('state') !== state || !code) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('This link does not belong to this setup run. Start again.\n');
      return;
    }
    void (async () => {
      try {
        const app = await convert(code, { ...(options.apiUrl && { apiUrl: options.apiUrl }), ...(options.fetch && { fetch: options.fetch }) });
        writeKey(options.keyFile, app.pem, options.force);
        const created: CreatedApp = { id: app.id, slug: app.slug, clientId: app.client_id, htmlUrl: app.html_url, keyFile: options.keyFile };
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><p style="font-family: system-ui">App <strong>${escapeHtml(app.slug)}</strong> created. Return to the terminal for the next steps.</p>`);
        server.close();
        resolve(created);
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain' }).end(`${(e as Error).message}\n`);
        server.close();
        reject(e as Error);
      }
    })();
  });
  server.listen(port, '0.0.0.0');
  out(`Open http://localhost:${port} in your browser to create the ${options.kind} app in ${options.org}.`);
  return { url: `http://localhost:${port}`, done, server };
}

/** What to do after the app exists: the parts a manifest cannot do. */
export function nextSteps(kind: AppKind, app: CreatedApp, org: string): string[] {
  const steps = [
    `Created ${app.slug} (App ID ${app.id}). Private key saved to ${app.keyFile} (readable by you only).`,
    '',
    'Next:',
  ];
  if (kind === 'settings') {
    steps.push(`1. Install it on ${org}: ${app.htmlUrl}/installations/new`, '   Choose "Only select repositories" and pick the settings and policy repositories only.');
    steps.push(`2. Set REPOGATE_SETTINGS_APP_ID=${app.id} and REPOGATE_SETTINGS_APP_PRIVATE_KEY_FILE to the key file.`);
  } else {
    steps.push(`1. Turn on device flow (a manifest cannot): https://github.com/organizations/${org}/settings/apps/${app.slug} → "Enable Device Flow" → Save.`);
    steps.push(`2. Install it on ${org}: ${app.htmlUrl}/installations/new`, '   Choose "Only select repositories" and pick every repository RepoGate may manage, but NOT the settings or policy repository.');
    steps.push(`3. Set REPOGATE_ACCESS_APP_ID=${app.id}, REPOGATE_ACCESS_APP_CLIENT_ID=${app.clientId}, and REPOGATE_ACCESS_APP_PRIVATE_KEY_FILE to the key file.`);
    if (kind === 'access-no-members') steps.push('   This app has no Members permission: team changes are turned off (threat model T1).');
  }
  return steps;
}
