import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { ChatAdapter } from './adapters/chat/index.js';
import { SlackAdapter } from './adapters/slack/index.js';
import { Agent } from './agent/agent.js';
import { GitHubExecutor, type FaultPoints } from './agent/executor.js';
import { OctokitOperations, ProtectedTargets } from './agent/operations.js';
import { StorePolicyCheck } from './agent/policy-check.js';
import { GitHubRecorder } from './agent/recorder.js';
import type { Config } from './config.js';
import { ControlPlane } from './control-plane/control-plane.js';
import { StoreRequestPolicy } from './control-plane/policy.js';
import { DeviceFlowLinker } from './core/device-link.js';
import type { IdentityLinks } from './core/identity.js';
import { InMemoryJobQueue } from './core/queue.js';
import { RequestFlow } from './core/request-flow.js';
import { installationClient, type GitHubClient } from './github/client.js';
import { GitHubDirectory } from './github/directory.js';
import { startHealthServer, type HealthCheck } from './health.js';
import type { Logger } from './logger.js';
import { GitHubPolicySource } from './policy/github-source.js';
import { SqliteStore } from './store/sqlite.js';
import { PolicyStore, type PolicySource } from './policy/store.js';
import { runStartupChecks, StartupCheckError } from './setup/checks.js';

/** Things a test can replace. Production builds them from the configuration. */
export interface AppDependencies {
  chat?: ChatAdapter;
  accessClient?: GitHubClient;
  settingsClient?: GitHubClient;
  policySource?: PolicySource;
  identities?: IdentityLinks;
  fetch?: typeof fetch;
  /** Set to false in tests to skip the HTTP health server. */
  healthServer?: boolean;
  /** Tests: shorter waits between apply attempts. */
  retry?: { attempts?: number; delaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> };
  /** Tests: failure points in the executor (S2-04). */
  faults?: FaultPoints;
  /** Tests with fake clients: skip the start-up checks (they need real app installations). */
  startupChecks?: boolean;
}

/**
 * The all-in-one program (record 0001): control plane and agent in one
 * process, talking only through the job queue.
 */
export async function buildApp(config: Config, logger: Logger, deps: AppDependencies = {}) {
  const { org, policyRepository, policyBranch, settingsRepository, settingsBranch, accessApp, settingsApp } = config.github;
  const agentLog = logger.child({ part: 'agent' });
  // Switches decided at start; shared by the request flow and the executor.
  const features = { teamChanges: true };
  let startupWarnings: readonly string[] = [];
  // Working state that survives a restart (record 0005). Grants and audit are in git.
  const db = new SqliteStore(config.store.path);
  const cpLog = logger.child({ part: 'control-plane' });

  // --- Agent side: holds the GitHub credentials ---------------------------
  const key = (file: string) => readFileSync(file, 'utf8');
  const accessClient = deps.accessClient ?? (await installationClient({ appId: accessApp.appId, privateKey: key(accessApp.privateKeyFile), org, logger: agentLog }));
  const settingsClient =
    deps.settingsClient ??
    (settingsApp.appId === accessApp.appId ? accessClient : await installationClient({ appId: settingsApp.appId, privateKey: key(settingsApp.privateKeyFile), org, logger: agentLog }));

  const directory = new GitHubDirectory({ client: accessClient, org, logger: agentLog });
  const policySource =
    deps.policySource ??
    new GitHubPolicySource({
      owner: org,
      repo: policyRepository,
      branch: policyBranch,
      path: config.policy.path,
      token: async () => ((await settingsClient.auth({ type: 'installation' })) as { token: string }).token,
    });
  const store = new PolicyStore({ source: policySource, logger: agentLog, allowUnprotected: config.policy.allowUnprotected });

  const protectedTargets = new ProtectedTargets([policyRepository, settingsRepository]);
  const operations = new OctokitOperations({ client: accessClient, org, protectedTargets });
  const recorder = new GitHubRecorder({
    client: settingsClient,
    owner: org,
    repo: settingsRepository,
    branch: settingsBranch,
    logger: agentLog,
    currentAccess: (repository) => operations.repositoryAccess(repository),
  });
  const executor = new GitHubExecutor({
    operations,
    recorder,
    protectedTargets,
    logger: agentLog,
    progress: db.progress(),
    features,
    ...(deps.retry && { retry: deps.retry }),
    ...(deps.faults && { faults: deps.faults }),
    commitUrl: (sha) => `https://github.com/${org}/${settingsRepository}/commit/${sha}`,
  });

  const queue = new InMemoryJobQueue();
  const results = db.results();
  const agent = new Agent({ queue, policy: new StorePolicyCheck({ store, directory }), executor, logger: agentLog, results });
  const RESULTS_KEPT_MS = 30 * 86_400_000;
  const pruneResults = () =>
    results
      .prune(new Date(Date.now() - RESULTS_KEPT_MS))
      .then((n) => n && agentLog.info({ removed: n }, 'old job results pruned'))
      .catch((e: unknown) => agentLog.error({ err: e }, 'could not prune job results'));
  let pruneTimer: NodeJS.Timeout | undefined;
  let expiryTimer: NodeJS.Timeout | undefined;

  // --- Control plane: talks to people --------------------------------------
  const controlPlane = new ControlPlane({ queue, logger: cpLog });
  const chat = deps.chat ?? new SlackAdapter({ botToken: config.slack.botToken, appToken: config.slack.appToken, logger: cpLog });
  const identities = deps.identities ?? db.identities();
  const linker = accessApp.clientId
    ? new DeviceFlowLinker({ clientId: accessApp.clientId, identities, chat, logger: cpLog, ...(deps.fetch && { fetch: deps.fetch }) })
    : undefined;
  const flow = new RequestFlow({
    chat,
    identities,
    policy: new StoreRequestPolicy({ store, directory, identities, ...(config.approvals.channel && { approvalChannel: config.approvals.channel }) }),
    approvalTimeoutMs: config.approvals.timeoutMs,
    ...(linker && { verifier: linker }),
    jobs: controlPlane,
    logger: cpLog,
    ...(linker && { linker }),
    // In the all-in-one edition the name check uses the agent's client; Cloud
    // will ask the agent through the queue.
    repositories: { exists: (name) => operations.repositoryExists(name) },
    pending: db.pending(),
    features,
  });

  // GitHub reachability for /readyz: a light call every minute.
  let github: { ok: boolean; state: string } = { ok: false, state: 'not checked yet' };
  const probeGitHub = () =>
    accessClient
      .request('GET /rate_limit')
      .then((r) => (github = { ok: true, state: `reachable (${r.data.resources.core.remaining} calls left this hour)` }))
      .catch((e: unknown) => (github = { ok: false, state: `unreachable: ${(e as Error).message}` }));
  let probeTimer: NodeJS.Timeout | undefined;
  const checks: HealthCheck[] = [
    { name: 'github', check: () => github },
    { name: 'policy', check: () => (store.current ? { ok: true, state: `loaded ${store.current.commitSha.slice(0, 7)}` } : { ok: false, state: store.error ?? 'not loaded' }) },
    ...(chat instanceof SlackAdapter ? [{ name: 'slack', check: () => ({ ok: chat.connectionState === 'connected', state: chat.connectionState }) }] : []),
  ];
  let health: Server | undefined;

  return {
    flow,
    agent,
    store,
    chat,
    identities,
    async start() {
      if (deps.startupChecks !== false) {
        const result = await runStartupChecks({ accessClient, settingsClient, org, policyRepository, settingsRepository, sameApp: accessApp.appId === settingsApp.appId, logger: agentLog });
        startupWarnings = result.warnings;
        if (result.accessKind === 'access-no-members') {
          features.teamChanges = false;
          logger.info('the access app has no Members permission: team changes are turned off');
        }
        if (result.problems.length) {
          if (!config.setup.allowInsecure) throw new StartupCheckError(result.problems);
          for (const p of result.problems) logger.warn({ problem: p }, 'start-up check failed; starting anyway because REPOGATE_ALLOW_INSECURE_SETUP is set');
          startupWarnings = [...result.problems, ...startupWarnings];
        }
      }
      await store.start(); // refuses an unprotected policy branch (record 0003)
      await probeGitHub();
      probeTimer = setInterval(() => void probeGitHub(), 60_000);
      probeTimer.unref();
      if (deps.healthServer !== false) health = await startHealthServer({ port: config.health.port, ready: checks, warnings: () => startupWarnings });
      void pruneResults();
      pruneTimer = setInterval(() => void pruneResults(), 86_400_000);
      pruneTimer.unref();
      // Undecided requests expire (default 24 hours); checked every minute.
      expiryTimer = setInterval(() => void flow.expireOverdue().catch((e: unknown) => cpLog.error({ err: e }, 'could not expire requests')), 60_000);
      expiryTimer.unref();
      // Finish or revert anything a crash left between commit and apply, then
      // let the request flow tell people how their approved requests ended.
      await agent.recoverUnfinished();
      agent.start();
      await flow.resume();
      await chat.start();
      logger.info({ org, policy: policySource.location, policyCommit: store.current?.commitSha, settings: `${org}/${settingsRepository}@${settingsBranch}`, linking: Boolean(linker) }, 'RepoGate started');
    },
    /** Tests only: stop at once, as if the process died; unfinished work is abandoned. */
    async kill() {
      await chat.stop().catch(() => undefined);
      controlPlane.close();
      await queue.close();
      await agent.stop();
      store.stop();
      if (pruneTimer) clearInterval(pruneTimer);
      if (expiryTimer) clearInterval(expiryTimer);
      if (probeTimer) clearInterval(probeTimer);
      health?.close();
      db.close();
    },
    async stop() {
      await chat.stop().catch(() => undefined);
      await flow.idle();
      controlPlane.close();
      await queue.close();
      await agent.stop();
      store.stop();
      if (pruneTimer) clearInterval(pruneTimer);
      if (expiryTimer) clearInterval(expiryTimer);
      if (probeTimer) clearInterval(probeTimer);
      health?.close();
      db.close();
    },
  };
}
