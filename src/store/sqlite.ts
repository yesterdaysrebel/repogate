import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { JobResult } from '../core/job.js';
import type { IdentityLinks } from '../core/identity.js';
import type { JobProgress, PendingRequest, PendingStore, ProgressStore, ResultStore } from './types.js';
import type { Job } from '../core/job.js';

/**
 * One SQLite file on a persistent volume, for the self-hosted edition
 * (record 0005). One process only: the Helm chart runs a single replica with
 * the Recreate strategy. Uses Node's built-in `node:sqlite`, so there is no
 * native build step.
 */

/** Forward-only migrations; index + 1 is the schema version. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE identity_links (
     workspace_id TEXT NOT NULL,
     chat_user_id TEXT NOT NULL,
     github_login TEXT NOT NULL,
     linked_at    TEXT NOT NULL,
     PRIMARY KEY (workspace_id, chat_user_id)
   );
   CREATE TABLE job_results (
     idempotency_key TEXT PRIMARY KEY,
     result          TEXT NOT NULL,
     finished_at     TEXT NOT NULL
   );
   CREATE INDEX job_results_finished ON job_results (finished_at);
   CREATE TABLE pending_requests (
     id         TEXT PRIMARY KEY,
     state      TEXT NOT NULL CHECK (state IN ('waiting', 'decided')),
     data       TEXT NOT NULL,
     created_at TEXT NOT NULL
   );`,
  // 2: find approvers' chat accounts from their GitHub login.
  `CREATE INDEX identity_links_login ON identity_links (github_login COLLATE NOCASE);`,
  // 3: jobs between commit and apply, finished or reverted after a crash (S2-04).
  `CREATE TABLE job_progress (
     job_id     TEXT PRIMARY KEY,
     job        TEXT NOT NULL,
     stage      TEXT NOT NULL CHECK (stage IN ('started', 'recorded')),
     commit_sha TEXT,
     updated_at TEXT NOT NULL
   );`,
];

export class SqliteStore {
  readonly db: DatabaseSync;

  /** `path` is a file, or `:memory:` for tests. */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  /** Current schema version. */
  get version(): number {
    return Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  }

  private migrate(): void {
    for (let v = this.version; v < MIGRATIONS.length; v++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw new Error(`Store migration ${v + 1} failed: ${(e as Error).message}`, { cause: e });
      }
    }
  }

  close(): void {
    this.db.close();
  }

  identities(): IdentityLinks {
    const get = this.db.prepare('SELECT github_login FROM identity_links WHERE workspace_id = ? AND chat_user_id = ?');
    const put = this.db.prepare(
      `INSERT INTO identity_links (workspace_id, chat_user_id, github_login, linked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id, chat_user_id) DO UPDATE SET github_login = excluded.github_login, linked_at = excluded.linked_at`,
    );
    const byLogin = this.db.prepare('SELECT workspace_id, chat_user_id FROM identity_links WHERE github_login = ? COLLATE NOCASE');
    return {
      async chatUsers(githubLogin) {
        return (byLogin.all(githubLogin) as Array<{ workspace_id: string; chat_user_id: string }>).map((r) => ({ workspaceId: r.workspace_id, chatUserId: r.chat_user_id }));
      },
      async githubLogin(workspaceId, chatUserId) {
        const row = get.get(workspaceId, chatUserId) as { github_login: string } | undefined;
        return row?.github_login;
      },
      async link(workspaceId, chatUserId, githubLogin) {
        put.run(workspaceId, chatUserId, githubLogin, new Date().toISOString());
      },
    };
  }

  results(): ResultStore {
    const get = this.db.prepare('SELECT result FROM job_results WHERE idempotency_key = ?');
    const put = this.db.prepare('INSERT OR REPLACE INTO job_results (idempotency_key, result, finished_at) VALUES (?, ?, ?)');
    const prune = this.db.prepare('DELETE FROM job_results WHERE finished_at < ?');
    return {
      async get(key) {
        const row = get.get(key) as { result: string } | undefined;
        return row ? (JSON.parse(row.result) as JobResult) : undefined;
      },
      async set(result) {
        put.run(result.idempotencyKey, JSON.stringify(result), result.finishedAt);
      },
      async prune(before) {
        return Number(prune.run(before.toISOString()).changes);
      },
    };
  }

  progress(): ProgressStore {
    const start = this.db.prepare("INSERT OR REPLACE INTO job_progress (job_id, job, stage, commit_sha, updated_at) VALUES (?, ?, 'started', NULL, ?)");
    const recorded = this.db.prepare("UPDATE job_progress SET stage = 'recorded', commit_sha = ?, updated_at = ? WHERE job_id = ?");
    const done = this.db.prepare('DELETE FROM job_progress WHERE job_id = ?');
    const all = this.db.prepare('SELECT job, stage, commit_sha, updated_at FROM job_progress ORDER BY updated_at');
    return {
      async start(job) {
        start.run(job.id, JSON.stringify(job), new Date().toISOString());
      },
      async recorded(jobId, commitSha) {
        recorded.run(commitSha, new Date().toISOString(), jobId);
      },
      async done(jobId) {
        done.run(jobId);
      },
      async unfinished() {
        return (all.all() as Array<{ job: string; stage: string; commit_sha: string | null; updated_at: string }>).map(
          (r): JobProgress => ({ job: JSON.parse(r.job) as Job, stage: r.stage as JobProgress['stage'], ...(r.commit_sha ? { commitSha: r.commit_sha } : {}), updatedAt: r.updated_at }),
        );
      },
    };
  }

  pending(): PendingStore {
    const get = this.db.prepare('SELECT data, state FROM pending_requests WHERE id = ?');
    const put = this.db.prepare('INSERT OR REPLACE INTO pending_requests (id, state, data, created_at) VALUES (?, ?, ?, ?)');
    const del = this.db.prepare('DELETE FROM pending_requests WHERE id = ?');
    const decide = this.db.prepare("UPDATE pending_requests SET state = 'decided' WHERE id = ? AND state = 'waiting'");
    const list = this.db.prepare('SELECT data, state FROM pending_requests ORDER BY created_at');
    const row = (r: { data: string; state: string } | undefined): PendingRequest | undefined =>
      r ? { ...(JSON.parse(r.data) as PendingRequest), state: r.state as PendingRequest['state'] } : undefined;
    return {
      async get(id) {
        return row(get.get(id) as { data: string; state: string } | undefined);
      },
      async put(p) {
        put.run(p.request.id, p.state, JSON.stringify(p), p.createdAt);
      },
      async delete(id) {
        del.run(id);
      },
      async decide(id) {
        // One statement, so two approvers clicking at once cannot both win.
        return Number(decide.run(id).changes) === 1;
      },
      async list() {
        return (list.all() as Array<{ data: string; state: string }>).map((r) => row(r)!);
      },
    };
  }
}
