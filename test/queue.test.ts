import { describe, expect, it } from 'vitest';
import { newJob, type JobResult } from '../src/core/job.js';
import { InMemoryJobQueue } from '../src/core/queue.js';

const job = (id: string) =>
  newJob({ id, idempotencyKey: `key-${id}`, type: 'create_repository', params: { name: id }, requester: 'alice' });

const ack = (id: string): JobResult => ({
  jobId: id,
  idempotencyKey: `key-${id}`,
  status: 'applied',
  finishedAt: new Date().toISOString(),
});

describe('InMemoryJobQueue', () => {
  it('delivers a queued job to a waiting receiver', async () => {
    const q = new InMemoryJobQueue();
    const waiting = q.receive({ waitMs: 1_000 });
    await q.enqueue(job('a'));
    expect((await waiting)?.id).toBe('a');
  });

  it('returns undefined when nothing arrives in time', async () => {
    const q = new InMemoryJobQueue();
    expect(await q.receive({ waitMs: 10 })).toBeUndefined();
  });

  it('redelivers a job that was not acknowledged in time', async () => {
    let now = 0;
    const q = new InMemoryJobQueue({ redeliveryMs: 100, now: () => now });
    await q.enqueue(job('a'));
    expect((await q.receive({ waitMs: 0 }))?.id).toBe('a');
    expect(await q.receive({ waitMs: 0 })).toBeUndefined(); // still within the timeout
    now = 101;
    expect((await q.receive({ waitMs: 0 }))?.id).toBe('a');
  });

  it('removes a job on acknowledgement and publishes the result once', async () => {
    const q = new InMemoryJobQueue();
    const results: JobResult[] = [];
    q.onResult((r) => results.push(r));
    await q.enqueue(job('a'));
    await q.receive({ waitMs: 0 });
    expect(await q.acknowledge(ack('a'))).toBe(true);
    expect(await q.acknowledge(ack('a'))).toBe(false);
    expect(results).toHaveLength(1);
    expect(q.size).toBe(0);
  });

  it('ignores a second enqueue of the same job id', async () => {
    const q = new InMemoryJobQueue();
    await q.enqueue(job('a'));
    await q.enqueue(job('a'));
    expect(q.size).toBe(1);
  });

  it('releases waiting receivers on close and refuses new jobs', async () => {
    const q = new InMemoryJobQueue();
    const waiting = q.receive({ waitMs: 10_000 });
    await q.close();
    expect(await waiting).toBeUndefined();
    await expect(q.enqueue(job('a'))).rejects.toThrow('closed');
  });
});
