import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startHealthServer } from '../src/health.js';

let close: (() => void) | undefined;
afterEach(() => close?.());

async function serve(slack: () => string, policyOk = () => true, warnings: string[] = []) {
  const server = await startHealthServer({
    port: 0,
    host: '127.0.0.1',
    ready: [
      { name: 'slack', check: () => ({ ok: slack() === 'connected', state: slack() }) },
      { name: 'policy', check: () => (policyOk() ? { ok: true, state: 'loaded abc1234' } : { ok: false, state: 'invalid: line 9' }) },
    ],
    warnings: () => warnings,
  });
  close = () => server.close();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('/healthz and /readyz', () => {
  it('/healthz is 200 while the process is alive, even when a dependency is down', async () => {
    const url = await serve(() => 'reconnecting');
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'alive', components: { slack: 'reconnecting', policy: 'loaded abc1234' } });
  });

  it('/readyz is 200 when every dependency is ready, and lists warnings', async () => {
    const url = await serve(() => 'connected', () => true, ['2 people can write to admin']);
    const res = await fetch(`${url}/readyz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', components: { slack: 'connected', policy: 'loaded abc1234' }, warnings: ['2 people can write to admin'] });
  });

  it('/readyz is 503 and names the failing dependency (Gate A: Socket Mode state)', async () => {
    let slack = 'connected';
    let policy = true;
    const url = await serve(() => slack, () => policy);
    slack = 'reconnecting';
    policy = false;
    const res = await fetch(`${url}/readyz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not ready', failing: ['slack', 'policy'], components: { slack: 'reconnecting', policy: 'invalid: line 9' } });
  });

  it('answers 404 for anything else', async () => {
    const url = await serve(() => 'connected');
    expect((await fetch(`${url}/`)).status).toBe(404);
    expect((await fetch(`${url}/readyz`, { method: 'POST' })).status).toBe(404);
  });
});
