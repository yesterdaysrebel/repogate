import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SqliteStore } from '../src/store/sqlite.js';
import { InMemoryPendingStore, InMemoryResultStore, type PendingRequest, type PendingStore, type ResultStore } from '../src/store/types.js';
import type { JobResult } from '../src/core/job.js';

const file = () => join(mkdtempSync(join(tmpdir(), 'repogate-store-')), 'repogate.db');

const result = (key: string, finishedAt: string): JobResult => ({ jobId: `j-${key}`, idempotencyKey: key, status: 'applied', commitSha: 'abc', finishedAt });
const pending = (id: string, state: PendingRequest['state'] = 'waiting'): PendingRequest => ({
  request: { id, type: 'create_repository', params: { name: id, visibility: 'private' }, requester: 'alice' },
  requesterChatId: 'U-ALICE',
  approvalMessages: [{ destination: { kind: 'user', id: 'U-BOB' }, id: 'D1|1.2' }],
  state,
  createdAt: new Date().toISOString(),
});

describe('SqliteStore survives a restart', () => {
  it('keeps links, job results and pending requests after the file is closed and reopened', async () => {
    const path = file();
    const first = new SqliteStore(path);
    await first.identities().link('W1', 'U-ALICE', 'alice');
    await first.results().set(result('k1', new Date().toISOString()));
    await first.pending().put(pending('req-1'));
    first.close();

    const second = new SqliteStore(path);
    expect(await second.identities().githubLogin('W1', 'U-ALICE')).toBe('alice');
    expect((await second.results().get('k1'))?.commitSha).toBe('abc');
    expect(await second.pending().get('req-1')).toMatchObject({ state: 'waiting', requesterChatId: 'U-ALICE', request: { id: 'req-1', requester: 'alice' } });
    second.close();
  });

  it('runs migrations once and records the schema version', () => {
    const path = file();
    expect(new SqliteStore(path).version).toBe(3);
    expect(new SqliteStore(path).version).toBe(3);
  });

  it('finds chat users from a GitHub login, ignoring case', async () => {
    const ids = new SqliteStore(':memory:').identities();
    await ids.link('W1', 'U-BOB', 'Bob');
    await ids.link('W2', 'U-BOB2', 'bob');
    expect((await ids.chatUsers('BOB')).map((u) => u.chatUserId).sort()).toEqual(['U-BOB', 'U-BOB2']);
    expect(await ids.chatUsers('nobody')).toEqual([]);
  });

  it('relinks a user to a different login', async () => {
    const ids = new SqliteStore(':memory:').identities();
    await ids.link('W1', 'U1', 'old-login');
    await ids.link('W1', 'U1', 'new-login');
    expect(await ids.githubLogin('W1', 'U1')).toBe('new-login');
    expect(await ids.githubLogin('W2', 'U1')).toBeUndefined();
  });
});

describe.each<[string, () => { results: ResultStore; pending: PendingStore }]>([
  ['SQLite', () => {
    const db = new SqliteStore(':memory:');
    return { results: db.results(), pending: db.pending() };
  }],
  ['in memory', () => ({ results: new InMemoryResultStore(), pending: new InMemoryPendingStore() })],
])('%s stores', (_name, make) => {
  it('prunes job results older than a date', async () => {
    const { results } = make();
    await results.set(result('old', '2026-01-01T00:00:00.000Z'));
    await results.set(result('new', '2026-11-18T00:00:00.000Z'));
    expect(await results.prune(new Date('2026-06-01T00:00:00Z'))).toBe(1);
    expect(await results.get('old')).toBeUndefined();
    expect(await results.get('new')).toBeDefined();
  });

  it('decides a waiting request exactly once, even when two approvers click at once', async () => {
    const { pending: store } = make();
    await store.put(pending('req-1'));
    const outcomes = await Promise.all([store.decide('req-1'), store.decide('req-1'), store.decide('req-1')]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect((await store.get('req-1'))?.state).toBe('decided');
    expect(await store.decide('missing')).toBe(false);
  });

  it('lists and deletes pending requests', async () => {
    const { pending: store } = make();
    await store.put(pending('a'));
    await store.put(pending('b', 'decided'));
    expect((await store.list()).map((p) => p.request.id).sort()).toEqual(['a', 'b']);
    await store.delete('a');
    expect(await store.get('a')).toBeUndefined();
  });
});

describe('restart in the middle of an approval', () => {
  it('a request waiting for approval before a restart can still be approved after it', async () => {
    const { RequestFlow } = await import('../src/core/request-flow.js');
    const { FakeChatAdapter } = await import('./fakes/chat.js');
    const { captureLogger } = await import('./helpers.js');
    const path = file();
    const submitted: string[] = [];
    const make = (db: SqliteStore) => {
      const chat = new FakeChatAdapter();
      const flow = new RequestFlow({
        chat,
        identities: db.identities(),
        pending: db.pending(),
        logger: captureLogger().logger,
        newId: () => 'req-restart',
        policy: { evaluate: async () => ({ allowed: true, approval: 'required', approverGroup: 'platform', approverDestinations: [{ kind: 'channel', id: 'C1' }] }), canApprove: async (l) => l === 'bob' },
        jobs: { submit: async (job) => (submitted.push(job.id), { jobId: job.id, idempotencyKey: job.idempotencyKey, status: 'applied', finishedAt: new Date().toISOString() }) },
      });
      return { chat, flow };
    };

    const before = new SqliteStore(path);
    await before.identities().link('W-TEST', 'U-ALICE', 'alice');
    await before.identities().link('W-TEST', 'U-BOB', 'bob');
    const a = make(before);
    await a.chat.runCommand('U-ALICE', 'create-repo');
    await a.chat.submitForm('U-ALICE', { name: 'billing', visibility: 'private', team: 'core' });
    await a.flow.idle();
    const approval = a.chat.messagesTo({ kind: 'channel', id: 'C1' })[0]!;
    before.close(); // restart

    const after = new SqliteStore(path);
    const b = make(after);
    // The approval message is still in Slack; the click arrives at the new process.
    b.chat.messages.set(approval.ref.id, approval);
    await b.chat.click('U-BOB', 'req-restart', 'approve');
    await b.flow.idle();
    expect(submitted).toEqual(['req-restart']);
    expect(await after.pending().get('req-restart')).toBeUndefined();
    after.close();
  });
});
