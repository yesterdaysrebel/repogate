import type { ChatAdapter, ChatContext } from '../adapters/chat/index.js';
import type { Logger } from '../logger.js';
import type { IdentityLinks } from './identity.js';

/**
 * Links a chat user to their GitHub login with GitHub's device flow (record
 * 0004). No callback URL is needed, so it works for self-hosted installs with
 * no public address. The access app must have "Enable Device Flow" switched
 * on. The user token is used once, to read the login, and then discarded.
 */
export class DeviceFlowLinker {
  private readonly inProgress = new Set<string>();
  private readonly background = new Set<Promise<void>>();

  constructor(
    private readonly options: {
      /** The access app's client ID (not secret). */
      clientId: string;
      identities: IdentityLinks;
      chat: ChatAdapter;
      logger: Logger;
      fetch?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      githubUrl?: string;
      apiUrl?: string;
    },
  ) {}

  /** Starts linking for the user in `context`. Resolves once the code has been shown. */
  async start(context: ChatContext): Promise<void> {
    const key = `${context.workspaceId}/${context.user.id}`;
    const dm = { kind: 'user', id: context.user.id } as const;
    if (this.inProgress.has(key)) {
      await this.options.chat.postMessage(dm, { title: 'Linking is already in progress', text: 'Use the code sent earlier, or wait for it to expire and try again.', status: 'info' });
      return;
    }
    let code: DeviceCode;
    try {
      code = await this.requestCode();
    } catch (e) {
      this.options.logger.error({ err: e }, 'could not start device flow');
      const reason = e instanceof DeviceFlowError ? `GitHub said: ${e.message}. Ask your RepoGate administrator.` : 'GitHub did not answer. Please try again in a minute.';
      await this.options.chat.postMessage(dm, { title: 'Could not start linking', text: reason, status: 'failed' });
      return;
    }
    this.inProgress.add(key);
    await this.options.chat.postMessage(dm, {
      title: 'Link your GitHub account',
      text: `Open ${code.verification_uri} and enter the code ${code.user_code}. It expires in ${Math.round(code.expires_in / 60)} minutes.`,
      fields: [{ label: 'Code', value: code.user_code }],
      status: 'info',
      summary: `Your GitHub link code is ${code.user_code}`,
    });
    const work = this.poll(code, context)
      .then(async (login) => {
        if (!login) return;
        await this.options.identities.link(context.workspaceId, context.user.id, login);
        this.options.logger.info({ chatUser: context.user.id, githubLogin: login }, 'chat user linked to GitHub');
        await this.options.chat.postMessage(dm, { title: `Linked to GitHub as ${login}`, text: 'You can now use /repogate.', status: 'applied' });
      })
      .catch((e: unknown) => this.options.logger.error({ err: e }, 'device flow failed'))
      .finally(() => this.inProgress.delete(key));
    this.background.add(work);
    void work.finally(() => this.background.delete(work));
  }

  /**
   * Re-confirms a person's GitHub identity without changing their link: shows
   * a code, waits for them to enter it on GitHub, and resolves with the login
   * they proved (undefined if they declined, it expired or failed). Used for
   * high-risk approvals (threat model T4).
   */
  async verify(context: ChatContext, purpose: string): Promise<string | undefined> {
    const dm = { kind: 'user', id: context.user.id } as const;
    let code: DeviceCode;
    try {
      code = await this.requestCode();
    } catch (e) {
      this.options.logger.error({ err: e }, 'could not start device flow for confirmation');
      return undefined;
    }
    await this.options.chat.postMessage(dm, {
      title: `Confirm with GitHub to ${purpose}`,
      text: `Open ${code.verification_uri} and enter the code ${code.user_code}. It expires in ${Math.round(code.expires_in / 60)} minutes.`,
      fields: [{ label: 'Code', value: code.user_code }],
      status: 'info',
      summary: `Your GitHub confirmation code is ${code.user_code}`,
    });
    const outcome = await this.poll(code, context).catch((e: unknown) => {
      this.options.logger.error({ err: e }, 'device flow confirmation failed');
      return undefined;
    });
    return outcome;
  }

  /** Resolves when all linking in progress has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.all([...this.background]);
  }

  private async post(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await (this.options.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'repogate' },
      body: JSON.stringify(body),
    });
    // GitHub answers device-flow errors with a JSON body (sometimes with HTTP
    // 400); return it so the caller can show GitHub's reason.
    const data = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (data && (res.ok || typeof data.error === 'string')) return data;
    throw new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
  }

  private async requestCode(): Promise<DeviceCode> {
    const base = this.options.githubUrl ?? 'https://github.com';
    const data = await this.post(`${base}/login/device/code`, { client_id: this.options.clientId });
    if (typeof data.device_code !== 'string' || typeof data.user_code !== 'string') {
      throw new DeviceFlowError(String(data.error_description ?? data.error ?? 'unexpected response'));
    }
    return data as unknown as DeviceCode;
  }

  /** Polls until the person finishes on GitHub. Resolves with their login, or undefined (they were told why). */
  private async poll(code: DeviceCode, context: ChatContext): Promise<string | undefined> {
    const base = this.options.githubUrl ?? 'https://github.com';
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const dm = { kind: 'user', id: context.user.id } as const;
    let interval = (code.interval ?? 5) * 1000;
    const deadline = Date.now() + code.expires_in * 1000;

    while (Date.now() < deadline) {
      await sleep(interval);
      const data = await this.post(`${base}/login/oauth/access_token`, {
        client_id: this.options.clientId,
        device_code: code.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (typeof data.access_token === 'string') return this.loginFor(data.access_token);
      switch (data.error) {
        case 'authorization_pending':
          continue;
        case 'slow_down':
          interval += 5000;
          continue;
        case 'access_denied':
          await this.options.chat.postMessage(dm, { title: 'Cancelled', text: 'You declined on GitHub. Run the command again to retry.', status: 'info' });
          return undefined;
        default:
          await this.options.chat.postMessage(dm, { title: 'GitHub confirmation failed', text: `GitHub said: ${String(data.error_description ?? data.error)}. Run the command again to retry.`, status: 'failed' });
          return undefined;
      }
    }
    await this.options.chat.postMessage(dm, { title: 'Code expired', text: 'Run the command again to get a new code.', status: 'expired' });
    return undefined;
  }

  private async loginFor(token: string): Promise<string> {
    const res = await (this.options.fetch ?? fetch)(`${this.options.apiUrl ?? 'https://api.github.com'}/user`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'repogate' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} reading the GitHub user`);
    const user = (await res.json()) as { login?: string };
    if (!user.login) throw new Error('GitHub returned no login');
    return user.login;
  }
}

/** GitHub refused to start the device flow, with a reason worth showing. */
export class DeviceFlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceFlowError';
  }
}

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval?: number;
}
