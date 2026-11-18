import type { AppKind } from '../github/permissions.js';
import { createApp, nextSteps } from './github-app.js';

const USAGE = `Usage:
  repogate setup github-app --org <org> --kind <access|access-no-members|settings> --key-file <path> [--name <app name>] [--port 3000] [--force]

Creates one of RepoGate's GitHub Apps from its manifest, with exactly the
permissions RepoGate needs, and saves its private key to --key-file.`;

/** Parses `--name value` and `--flag` arguments. */
export function parseArgs(args: readonly string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith('--')) continue;
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

export async function runSetup(args: readonly string[]): Promise<number> {
  const [what, ...rest] = args;
  const a = parseArgs(rest);
  const kinds = ['access', 'access-no-members', 'settings'];
  if (what !== 'github-app' || typeof a.org !== 'string' || typeof a.kind !== 'string' || !kinds.includes(a.kind) || typeof a['key-file'] !== 'string') {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { done } = createApp({
    org: a.org,
    kind: a.kind as AppKind,
    keyFile: a['key-file'],
    ...(typeof a.name === 'string' && { name: a.name }),
    ...(typeof a.port === 'string' && { port: Number(a.port) }),
    force: a.force === true,
  });
  try {
    const app = await done;
    for (const line of nextSteps(a.kind as AppKind, app, a.org)) process.stdout.write(`${line}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 1;
  }
}
