import { describe, expect, it } from 'vitest';
import { DeviceFlowLinker } from '../src/core/device-link.js';
import { InMemoryIdentityLinks } from '../src/core/identity.js';
import { RequestFlow } from '../src/core/request-flow.js';
import { FakeChatAdapter } from './fakes/chat.js';
import { captureLogger } from './helpers.js';

/** Fake github.com device flow: answers `pending` a few times, then a token or an error. */
function fakeGitHub(answers: Array<Record<string, unknown>>, login = 'alice-gh') {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/login/device/code') {
      expect(JSON.parse(String(init?.body))).toEqual({ client_id: 'Iv1.test' });
      return json({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
    }
    if (url.pathname === '/login/oauth/access_token') return json(answers.shift() ?? { error: 'expired_token' });
    if (url.pathname === '/user') return json({ login });
    return json({}, 404);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function setup(answers: Array<Record<string, unknown>>) {
  const chat = new FakeChatAdapter();
  const identities = new InMemoryIdentityLinks();
  const gh = fakeGitHub(answers);
  const sleeps: number[] = [];
  const linker = new DeviceFlowLinker({ clientId: 'Iv1.test', identities, chat, logger: captureLogger().logger, fetch: gh.fetch, sleep: async (ms) => void sleeps.push(ms) });
  new RequestFlow({ chat, identities, linker, logger: captureLogger().logger, jobs: { submit: async () => Promise.reject(new Error('unused')) }, policy: { evaluate: async () => ({ allowed: false, reason: 'unused' }), canApprove: async () => false } });
  return { chat, identities, linker, gh, sleeps };
}

const DM = { kind: 'user', id: 'U-ALICE' } as const;

describe('/repogate link (device flow)', () => {
  it('shows the code, polls until approved, links the account and confirms', async () => {
    const s = setup([{ error: 'authorization_pending' }, { error: 'slow_down' }, { access_token: 'ghu_usertoken' }]);
    await s.chat.runCommand('U-ALICE', 'link');
    expect(s.chat.messagesTo(DM)[0]?.content).toMatchObject({ title: 'Link your GitHub account', fields: [{ label: 'Code', value: 'ABCD-1234' }] });

    await s.linker.idle();
    expect(await s.identities.githubLogin('W-TEST', 'U-ALICE')).toBe('alice-gh');
    expect(s.chat.messagesTo(DM).at(-1)?.content.title).toBe('Linked to GitHub as alice-gh');
    expect(s.sleeps).toEqual([5000, 5000, 10000]); // slow_down adds 5 seconds
    expect(JSON.stringify([...s.chat.messages.values()])).not.toContain('ghu_usertoken');
  });

  it('tells the user when they decline on GitHub, and links nothing', async () => {
    const s = setup([{ error: 'access_denied' }]);
    await s.chat.runCommand('U-ALICE', 'link');
    await s.linker.idle();
    expect(await s.identities.githubLogin('W-TEST', 'U-ALICE')).toBeUndefined();
    expect(s.chat.messagesTo(DM).at(-1)?.content.title).toBe('Linking cancelled');
  });

  it('does not start a second link while one is in progress', async () => {
    const s = setup([{ error: 'authorization_pending' }, { access_token: 't' }]);
    await s.chat.runCommand('U-ALICE', 'link');
    await s.chat.runCommand('U-ALICE', 'link');
    expect(s.chat.messagesTo(DM).map((m) => m.content.title)).toEqual(['Link your GitHub account', 'Linking is already in progress']);
    await s.linker.idle();
    expect(s.gh.calls.filter((c) => c === '/login/device/code')).toHaveLength(1);
  });

  it('works before the user is linked, unlike other commands', async () => {
    const s = setup([]);
    await s.chat.runCommand('U-ALICE', 'create-repo');
    expect(s.chat.openForms).toHaveLength(0);
    expect(s.chat.messagesTo(DM).at(-1)?.content.title).toBe('Link your GitHub account first');
  });
});

describe('device flow switched off on the app', () => {
  it("shows GitHub's reason instead of a vague error", async () => {
    const chat = new FakeChatAdapter();
    const fetch = (async () => new Response(JSON.stringify({ error: 'device_flow_disabled', error_description: 'Device Flow must be explicitly enabled for this App' }), { status: 400 })) as typeof globalThis.fetch;
    const linker = new DeviceFlowLinker({ clientId: 'Iv1.test', identities: new InMemoryIdentityLinks(), chat, logger: captureLogger().logger, fetch });
    await linker.start({ workspaceId: 'W', user: { id: 'U-ALICE', displayName: 'Alice' } });
    expect(chat.messagesTo(DM).at(-1)?.content).toMatchObject({
      title: 'Could not start linking',
      text: 'GitHub said: Device Flow must be explicitly enabled for this App. Ask your RepoGate administrator.',
    });
  });
});

describe('help and unknown commands', () => {
  it('shows help without needing a linked account', async () => {
    const s = setup([]);
    await s.chat.runCommand('U-ALICE', 'help');
    await s.chat.runCommand('U-ALICE', '');
    expect(s.chat.messagesTo(DM).map((m) => m.content.title)).toEqual(['RepoGate commands', 'RepoGate commands']);
  });

  it('create-repo opens the form for a linked user', async () => {
    const s = setup([]);
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await s.chat.runCommand('U-ALICE', 'create-repo');
    expect(s.chat.openForms[0]?.form.id).toBe('create_repository');
  });

  it('names an unknown command and shows help', async () => {
    const s = setup([]);
    await s.identities.link('W-TEST', 'U-ALICE', 'alice');
    await s.chat.runCommand('U-ALICE', 'delete-everything');
    expect(s.chat.messagesTo(DM).at(-1)?.content.title).toBe('Unknown command "delete-everything"');
  });
});
