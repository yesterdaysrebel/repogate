import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startHealthServer } from '../src/health.js';

let close: (() => void) | undefined;
afterEach(() => close?.());

async function serve(state: () => string) {
  const server = await startHealthServer({ port: 0, host: '127.0.0.1', checks: [{ name: 'slack', check: () => ({ ok: state() === 'connected', state: state() }) }] });
  close = () => server.close();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('/healthz', () => {
  it('is 200 with the Socket Mode state when connected, 503 while reconnecting', async () => {
    let state = 'connected';
    const url = await serve(() => state);
    let res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', components: { slack: 'connected' } });

    state = 'reconnecting';
    res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unhealthy', components: { slack: 'reconnecting' } });
  });

  it('answers 404 for anything else', async () => {
    const url = await serve(() => 'connected');
    expect((await fetch(`${url}/`)).status).toBe(404);
    expect((await fetch(`${url}/healthz`, { method: 'POST' })).status).toBe(404);
  });
});
