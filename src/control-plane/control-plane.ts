import type { Job, JobResult } from '../core/job.js';
import type { JobQueue } from '../core/queue.js';
import type { Logger } from '../logger.js';

/**
 * Talks to people and queues approved jobs. Chat, forms and the approval
 * flow arrive in later Sprint 1 tasks; for now it only submits jobs and
 * waits for their results.
 */
export class ControlPlane {
  private readonly pending = new Map<string, (result: JobResult) => void>();
  private readonly unsubscribe: () => void;

  constructor(private readonly options: { queue: JobQueue; logger: Logger }) {
    this.unsubscribe = options.queue.onResult((result) => {
      options.logger.info({ jobId: result.jobId, status: result.status }, 'job result received');
      this.pending.get(result.jobId)?.(result);
      this.pending.delete(result.jobId);
    });
  }

  /** Queues an approved job and resolves with its result. */
  async submit(job: Job, options: { timeoutMs?: number } = {}): Promise<JobResult> {
    const timeoutMs = options.timeoutMs ?? 5 * 60_000;
    const result = new Promise<JobResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(job.id);
        reject(new Error(`No result for job ${job.id} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(job.id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
    });
    await this.options.queue.enqueue(job);
    this.options.logger.info({ jobId: job.id, type: job.type }, 'job queued');
    return result;
  }

  close(): void {
    this.unsubscribe();
  }
}
