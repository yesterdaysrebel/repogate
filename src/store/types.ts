import type { MessageRef } from '../adapters/chat/index.js';
import type { JobResult } from '../core/job.js';
import type { ChangeRequest } from '../core/request-flow.js';

/**
 * Working state that should survive a restart (record 0005). Durable facts
 * (changes, grants, audit) are in git, not here; losing this store loses
 * only pending requests and chat links, never a grant record.
 */

/** Job results by idempotency key, so a redelivered job returns its earlier result (record 0001). */
export interface ResultStore {
  get(idempotencyKey: string): Promise<JobResult | undefined>;
  set(result: JobResult): Promise<void>;
  /** Removes results older than `before`. Returns how many were removed. */
  prune(before: Date): Promise<number>;
}

/** A request waiting for a decision or for its job to finish. */
export interface PendingRequest {
  readonly request: ChangeRequest;
  readonly requesterChatId: string;
  /** One message per approver (their app chat), plus the approvals channel if set. */
  readonly approvalMessages?: readonly MessageRef[];
  readonly state: 'waiting' | 'decided';
  /** GitHub login of whoever decided, for "already decided by …". */
  readonly decidedBy?: string;
  readonly createdAt: string;
}

export interface PendingStore {
  get(id: string): Promise<PendingRequest | undefined>;
  put(pending: PendingRequest): Promise<void>;
  delete(id: string): Promise<void>;
  /**
   * Moves a request from `waiting` to `decided` only if it is still waiting.
   * Returns false if someone else decided it first, so two approvers clicking
   * at once cannot both act.
   */
  decide(id: string): Promise<boolean>;
  list(): Promise<PendingRequest[]>;
}

export class InMemoryResultStore implements ResultStore {
  private readonly results = new Map<string, JobResult>();
  async get(key: string) {
    return this.results.get(key);
  }
  async set(result: JobResult) {
    this.results.set(result.idempotencyKey, result);
  }
  async prune(before: Date) {
    let n = 0;
    for (const [k, r] of this.results) {
      if (Date.parse(r.finishedAt) < before.getTime()) {
        this.results.delete(k);
        n++;
      }
    }
    return n;
  }
}

export class InMemoryPendingStore implements PendingStore {
  private readonly items = new Map<string, PendingRequest>();
  async get(id: string) {
    return this.items.get(id);
  }
  async put(p: PendingRequest) {
    this.items.set(p.request.id, p);
  }
  async delete(id: string) {
    this.items.delete(id);
  }
  async decide(id: string) {
    const p = this.items.get(id);
    if (!p || p.state !== 'waiting') return false;
    this.items.set(id, { ...p, state: 'decided' });
    return true;
  }
  async list() {
    return [...this.items.values()];
  }
}
