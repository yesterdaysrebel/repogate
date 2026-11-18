import { InMemoryResultStore, type ResultStore } from '../store/types.js';
import type { Job, JobResult, JobStatus } from '../core/job.js';
import type { JobQueue } from '../core/queue.js';
import type { Logger } from '../logger.js';

/**
 * The agent's own policy check (record 0001). It reads the policy itself and
 * never trusts the control plane's decision.
 */
export interface PolicyCheck {
  check(job: Job): Promise<{ allowed: true } | { allowed: false; reason: string }>;
}

/** Applies an allowed job: commit to the settings repository, then call GitHub (record 0002). */
export interface JobExecutor {
  execute(job: Job): Promise<{ commitSha?: string; links?: Readonly<Record<string, string>>; detail?: string }>;
  /** Finishes or reverts jobs left between commit and apply by a crash. */
  recover?(): Promise<ReadonlyArray<{ job: Job; outcome: { commitSha?: string; links?: Readonly<Record<string, string>>; detail?: string } | { error: string } }>>;
}

/** Until the policy engine exists (S1-06), the agent refuses everything. */
export const denyAllPolicy: PolicyCheck = {
  async check() {
    return { allowed: false, reason: 'No policy loaded' };
  },
};

export interface AgentOptions {
  queue: JobQueue;
  policy: PolicyCheck;
  executor: JobExecutor;
  logger: Logger;
  now?: () => Date;
  /** How long one `receive` call waits for a job. */
  pollWaitMs?: number;
  /** Results by idempotency key; SQLite in production, kept 30 days (record 0005). */
  results?: ResultStore;
}

/**
 * Takes jobs from the queue, re-checks them, applies them and acknowledges the
 * result. Delivery is at least once, so results are remembered by
 * idempotency key and returned again for a repeated job.
 */
export class Agent {
  private readonly results: ResultStore;
  private running = false;
  private loop: Promise<void> | undefined;

  constructor(private readonly options: AgentOptions) {
    this.results = options.results ?? new InMemoryResultStore();
  }

  /**
   * Run once at start, before taking new jobs: finishes or reverts jobs a
   * crash left between commit and apply, and stores their results so a
   * repeated job (for example from the request flow resuming) gets them.
   */
  async recoverUnfinished(): Promise<number> {
    const recovered = (await this.options.executor.recover?.()) ?? [];
    for (const { job, outcome } of recovered) {
      const result: JobResult =
        'error' in outcome
          ? this.result(job, 'failed', outcome.error)
          : { ...this.result(job, 'applied', undefined, outcome.commitSha), ...(outcome.links && { links: outcome.links }), ...(outcome.detail && { detail: outcome.detail }) };
      await this.results.set(result);
    }
    if (recovered.length) this.options.logger.info({ jobs: recovered.length }, 'unfinished jobs recovered after restart');
    return recovered.length;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  /** Handles one job. Exposed for tests; normally called by the loop. */
  async handle(job: Job): Promise<JobResult> {
    const log = this.options.logger.child({ jobId: job.id, type: job.type });

    const previous = await this.results.get(job.idempotencyKey);
    if (previous) {
      log.info({ status: previous.status }, 'repeated job; returning stored result');
      return { ...previous, jobId: job.id };
    }

    const now = this.now();
    let result: JobResult;
    if (Date.parse(job.notAfter) < now.getTime()) {
      result = this.result(job, 'refused', `Job expired at ${job.notAfter}; ask again`);
    } else {
      const decision = await this.options.policy.check(job);
      if (!decision.allowed) {
        // The control plane let this through, but the agent's own reading of
        // the policy does not (record 0001). Worth a warning: either the two
        // policies differ for a moment, or the job did not come from RepoGate.
        log.warn({ requester: job.requester, approver: job.approver, policyCommitSeen: job.policyCommitSeen, reason: decision.reason }, "job refused by the agent's own policy check");
        result = this.result(job, 'refused', decision.reason);
      } else {
        try {
          const { commitSha, links, detail } = await this.options.executor.execute(job);
          result = { ...this.result(job, 'applied', undefined, commitSha), ...(links && { links }), ...(detail && { detail }) };
        } catch (e) {
          // A simulated crash (tests, S2-04) stops here like a dead process: no result, no acknowledgement.
          if ((e as Error).name === 'SimulatedCrash') throw e;
          result = this.result(job, 'failed', (e as Error).message);
        }
      }
    }

    await this.results.set(result);
    log.info({ status: result.status, reason: result.reason, commitSha: result.commitSha }, 'job handled');
    return result;
  }

  private async run(): Promise<void> {
    const { queue, logger } = this.options;
    while (this.running) {
      const job = await queue.receive({ waitMs: this.options.pollWaitMs ?? 1_000 });
      if (!job) continue;
      try {
        await queue.acknowledge(await this.handle(job));
      } catch (e) {
        // Not acknowledged: the queue redelivers it later.
        logger.error({ jobId: job.id, err: e }, 'could not handle job');
      }
    }
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private result(job: Job, status: JobStatus, reason?: string, commitSha?: string): JobResult {
    return {
      jobId: job.id,
      idempotencyKey: job.idempotencyKey,
      status,
      ...(reason !== undefined && { reason }),
      ...(commitSha !== undefined && { commitSha }),
      finishedAt: this.now().toISOString(),
    };
  }
}
