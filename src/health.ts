import { createServer, type Server } from 'node:http';

export interface HealthCheck {
  readonly name: string;
  /** `ok` false makes /healthz return 503. */
  check(): { ok: boolean; state: string };
}

/**
 * GET /healthz: 200 when every check is ok, 503 otherwise, with each
 * component's state as JSON, for example `{ "slack": "reconnecting" }`
 * (Gate A: report the Socket Mode state). No secrets, no request details.
 */
export function startHealthServer(options: { port: number; host?: string; checks: readonly HealthCheck[] }): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || (req.url !== '/healthz' && req.url !== '/healthz/')) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found\n');
      return;
    }
    const results = options.checks.map((c) => ({ name: c.name, ...c.check() }));
    const ok = results.every((r) => r.ok);
    const body = { status: ok ? 'ok' : 'unhealthy', components: Object.fromEntries(results.map((r) => [r.name, r.state])) };
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(`${JSON.stringify(body)}\n`);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => resolve(server));
  });
}
