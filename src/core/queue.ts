import type { Job, JobResult } from './job.js';

/**
 * The only channel between the control plane and the agent.
 *
 * In the self-hosted editions both parts run in one process and use
 * {@link InMemoryJobQueue}. In Cloud a network transport implements the same
 * interface (S6-02): the agent long-polls `receive` over an outbound HTTPS
 * connection and posts `acknowledge`. Keeping the semantics identical means
 * the agent code does not change between editions.
 *
 * Delivery is **at least once**:
 * - A received job that is not acknowledged within the redelivery timeout is
 *   delivered again. The agent must therefore be idempotent, using
 *   `Job.idempotencyKey`.
 * - Acknowledging a job removes it from the queue and publishes its result to
 *   result listeners. Acknowledging an unknown or already-acknowledged job is
 *   a no-op that returns `false`.
 */
export interface JobQueue {
  /** Control plane: add an approved job. Resolves once the job is stored. */
  enqueue(job: Job): Promise<void>;

  /**
   * Agent: wait up to `waitMs` for the next job. Resolves `undefined` if none
   * arrived in time, or if the queue is closed.
   */
  receive(options?: { waitMs?: number }): Promise<Job | undefined>;

  /** Agent: report the outcome of a job and remove it from the queue. */
  acknowledge(result: JobResult): Promise<boolean>;

  /** Control plane: be told about every acknowledged result. Returns an unsubscribe function. */
  onResult(listener: (result: JobResult) => void): () => void;

  /** Stop delivering jobs; pending `receive` calls resolve `undefined`. */
  close(): Promise<void>;
}

interface Entry {
  job: Job;
  /** Epoch ms after which an unacknowledged delivered job is redelivered; undefined while waiting. */
  redeliverAt?: number;
  deliveries: number;
}

/** In-process {@link JobQueue} for the single-container editions and for tests. */
export class InMemoryJobQueue implements JobQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly waiters: Array<(job: Job | undefined) => void> = [];
  private readonly listeners = new Set<(result: JobResult) => void>();
  private closed = false;

  constructor(
    private readonly options: { redeliveryMs?: number; now?: () => number } = {},
  ) {}

  private get redeliveryMs(): number {
    return this.options.redeliveryMs ?? 60_000;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  async enqueue(job: Job): Promise<void> {
    if (this.closed) throw new Error('Queue is closed');
    if (this.entries.has(job.id)) return; // enqueueing the same job twice is a no-op
    const entry: Entry = { job, deliveries: 0 };
    this.entries.set(job.id, entry);
    const waiter = this.waiters.shift();
    if (waiter) waiter(this.deliver(entry));
  }

  async receive(options: { waitMs?: number } = {}): Promise<Job | undefined> {
    if (this.closed) return undefined;
    const ready = this.nextReady();
    if (ready) return this.deliver(ready);

    const waitMs = options.waitMs ?? 30_000;
    return new Promise((resolve) => {
      const waiter = (job: Job | undefined) => {
        clearTimeout(timer);
        resolve(job);
      };
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        // A job may have become due for redelivery while waiting.
        const due = this.closed ? undefined : this.nextReady();
        resolve(due ? this.deliver(due) : undefined);
      }, waitMs);
      this.waiters.push(waiter);
    });
  }

  async acknowledge(result: JobResult): Promise<boolean> {
    if (!this.entries.delete(result.jobId)) return false;
    for (const listener of this.listeners) listener(result);
    return true;
  }

  onResult(listener: (result: JobResult) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter(undefined);
  }

  /** Number of jobs not yet acknowledged. */
  get size(): number {
    return this.entries.size;
  }

  private nextReady(): Entry | undefined {
    const now = this.now();
    for (const entry of this.entries.values()) {
      if (entry.redeliverAt === undefined || entry.redeliverAt <= now) return entry;
    }
    return undefined;
  }

  private deliver(entry: Entry): Job {
    entry.deliveries += 1;
    entry.redeliverAt = this.now() + this.redeliveryMs;
    return entry.job;
  }
}
