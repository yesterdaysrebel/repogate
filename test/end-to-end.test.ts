import { afterEach, describe, expect, it } from 'vitest';
import { Agent, denyAllPolicy, type JobExecutor, type PolicyCheck } from '../src/agent/agent.js';
import { ControlPlane } from '../src/control-plane/control-plane.js';
import { newJob, type Job } from '../src/core/job.js';
import { InMemoryJobQueue } from '../src/core/queue.js';
import { captureLogger } from './helpers.js';

const allowAll: PolicyCheck = { check: async () => ({ allowed: true }) };

function setup(policy: PolicyCheck, executor: JobExecutor) {
  const { logger, lines } = captureLogger();
  const queue = new InMemoryJobQueue({ redeliveryMs: 50 });
  const agent = new Agent({ queue, policy, executor, logger, pollWaitMs: 20 });
  const controlPlane = new ControlPlane({ queue, logger });
  agent.start();
  const stop = async () => {
    controlPlane.close();
    await queue.close();
    await agent.stop();
  };
  return { queue, agent, controlPlane, lines, stop };
}

const job = (over: Partial<Job> = {}) =>
  ({
    ...newJob({ id: 'job-1', idempotencyKey: 'idem-1', type: 'create_repository', params: { name: 'payments-api' }, requester: 'alice', approver: 'bob' }),
    ...over,
  }) as Job;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe('control plane → queue → agent → result', () => {
  it('applies an allowed job end to end', async () => {
    const executed: Job[] = [];
    const s = setup(allowAll, { execute: async (j) => (executed.push(j), { commitSha: 'abc123' }) });
    cleanup = s.stop;

    const result = await s.controlPlane.submit(job(), { timeoutMs: 2_000 });

    expect(result).toMatchObject({ jobId: 'job-1', status: 'applied', commitSha: 'abc123' });
    expect(executed.map((j) => j.id)).toEqual(['job-1']);
    expect(s.queue.size).toBe(0);
  });

  it('refuses everything while no policy is loaded', async () => {
    const s = setup(denyAllPolicy, { execute: async () => ({}) });
    cleanup = s.stop;
    const result = await s.controlPlane.submit(job(), { timeoutMs: 2_000 });
    expect(result).toMatchObject({ status: 'refused', reason: 'No policy loaded' });
  });

  it('refuses an expired job without checking policy or executing', async () => {
    let checked = false;
    const s = setup({ check: async () => ((checked = true), { allowed: true }) }, { execute: async () => ({}) });
    cleanup = s.stop;
    const old = job({ notAfter: new Date(Date.now() - 1_000).toISOString() });
    const result = await s.controlPlane.submit(old, { timeoutMs: 2_000 });
    expect(result.status).toBe('refused');
    expect(result.reason).toMatch(/expired/);
    expect(checked).toBe(false);
  });

  it('reports an executor error as failed', async () => {
    const s = setup(allowAll, {
      execute: async () => {
        throw new Error('GitHub said no');
      },
    });
    cleanup = s.stop;
    const result = await s.controlPlane.submit(job(), { timeoutMs: 2_000 });
    expect(result).toMatchObject({ status: 'failed', reason: 'GitHub said no' });
  });
});

describe('agent idempotency', () => {
  it('runs a repeated job only once and returns the stored result', async () => {
    let runs = 0;
    const { logger } = captureLogger();
    const agent = new Agent({
      queue: new InMemoryJobQueue(),
      policy: allowAll,
      executor: { execute: async () => (runs++, { commitSha: 'sha' }) },
      logger,
    });
    const first = await agent.handle(job());
    const again = await agent.handle(job({ id: 'job-1-redelivered' }));
    expect(runs).toBe(1);
    expect(again).toMatchObject({ jobId: 'job-1-redelivered', status: 'applied', commitSha: 'sha' });
    expect(again.finishedAt).toBe(first.finishedAt);
  });
});
