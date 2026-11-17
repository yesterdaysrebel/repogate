import type { Logger } from '../logger.js';
import { parsePolicy, PolicyParseError } from './parse.js';
import type { Policy } from './schema.js';

/** Where the policy file comes from: the policy repository's fixed branch. */
export interface PolicySource {
  /** Human-readable location, for logs: `org/repo@branch:path`. */
  readonly location: string;
  /** The file's text and the commit it was read at. */
  fetch(): Promise<{ text: string; commitSha: string }>;
  /** Whether the branch has an active rule requiring pull requests. */
  protection(): Promise<{ protected: boolean; detail: string }>;
}

export interface LoadedPolicy {
  readonly policy: Policy;
  readonly commitSha: string;
  readonly loadedAt: Date;
}

export class PolicyUnprotectedError extends Error {
  constructor(location: string, detail: string) {
    super(
      `The policy branch ${location} is not protected (${detail}). Add a ruleset that requires a reviewed pull request ` +
        'with no bypass, or set REPOGATE_ALLOW_UNPROTECTED_POLICY=true to run anyway (not recommended).',
    );
    this.name = 'PolicyUnprotectedError';
  }
}

/**
 * Holds the policy in force. A new version replaces it only if it parses; an
 * invalid file is logged with line numbers and the previous valid policy
 * stays in force. Until a valid policy has loaded, `current` is undefined and
 * everything is refused.
 */
export class PolicyStore {
  private loaded: LoadedPolicy | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lastError: string | undefined;

  constructor(
    private readonly options: {
      source: PolicySource;
      logger: Logger;
      allowUnprotected?: boolean;
      refreshMs?: number;
    },
  ) {}

  get current(): LoadedPolicy | undefined {
    return this.loaded;
  }

  /** Message of the last load failure, if the most recent load failed. */
  get error(): string | undefined {
    return this.lastError;
  }

  /**
   * Checks the branch is protected, loads the policy and starts refreshing.
   * Throws {@link PolicyUnprotectedError} if the branch is unprotected and no
   * override is set (record 0003).
   */
  async start(): Promise<void> {
    const { source, logger } = this.options;
    const protection = await source.protection();
    if (!protection.protected) {
      if (!this.options.allowUnprotected) throw new PolicyUnprotectedError(source.location, protection.detail);
      logger.warn({ location: source.location, detail: protection.detail }, 'policy branch is NOT protected; running because REPOGATE_ALLOW_UNPROTECTED_POLICY is set');
    }
    await this.refresh();
    const every = this.options.refreshMs ?? 60_000;
    this.timer = setInterval(() => void this.refresh(), every);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Fetches the file and replaces the policy if it changed and is valid. Never throws. */
  async refresh(): Promise<void> {
    const { source, logger } = this.options;
    let fetched: { text: string; commitSha: string };
    try {
      fetched = await source.fetch();
    } catch (e) {
      this.lastError = `Could not read policy from ${source.location}: ${(e as Error).message}`;
      logger.error({ location: source.location, err: e }, 'could not read policy; keeping the previous one');
      return;
    }
    if (this.loaded?.commitSha === fetched.commitSha) return;

    try {
      const policy = parsePolicy(fetched.text, source.location);
      this.loaded = { policy, commitSha: fetched.commitSha, loadedAt: new Date() };
      this.lastError = undefined;
      logger.info({ location: source.location, commitSha: fetched.commitSha, rules: policy.rules.length }, 'policy loaded');
    } catch (e) {
      if (!(e instanceof PolicyParseError)) throw e;
      this.lastError = e.message;
      logger.error(
        { location: source.location, commitSha: fetched.commitSha, problems: e.problems, keptCommitSha: this.loaded?.commitSha },
        this.loaded ? 'invalid policy; the previous valid policy stays in force' : 'invalid policy; no valid policy yet, so everything is refused',
      );
    }
  }
}
