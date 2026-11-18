import { createServer, type Server } from 'node:http';

export interface HealthCheck {
  readonly name: string;
  /** `ok` false makes /readyz return 503. */
  check(): { ok: boolean; state: string };
}

/**
 * `GET /healthz`: the process is alive (always 200 while it can answer).
 * `GET /readyz`: 200 when GitHub, Slack and the policy are all reachable,
 * 503 otherwise, naming each dependency's state and listing start-up
 * warnings (S2-06; Gate A: the Slack Socket Mode state). No secrets.
 */
export function startHealthServer(options: { port: number; host?: string; ready: readonly HealthCheck[]; warnings?: () => readonly string[] }): Promise<Server> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '').replace(/\/$/, '');
    if (req.method !== 'GET' || (path !== '/healthz' && path !== '/readyz')) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n');
      return;
    }
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    const results = options.ready.map((c) => ({ name: c.name, ...c.check() }));
    const components = Object.fromEntries(results.map((r) => [r.name, r.state]));
    if (path === '/healthz') {
      res.writeHead(200, headers).end(`${JSON.stringify({ status: 'alive', components })}\n`);
      return;
    }
    const ok = results.every((r) => r.ok);
    const failing = results.filter((r) => !r.ok).map((r) => r.name);
    const warnings = options.warnings?.() ?? [];
    res.writeHead(ok ? 200 : 503, headers).end(`${JSON.stringify({ status: ok ? 'ready' : 'not ready', ...(failing.length && { failing }), components, ...(warnings.length && { warnings }) })}\n`);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => resolve(server));
  });
}
