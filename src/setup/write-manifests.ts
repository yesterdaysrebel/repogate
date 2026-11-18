/** Regenerates deploy/github/*.json from src/github/permissions.ts. Run: node dist/setup/write-manifests.js */
import { writeFileSync } from 'node:fs';
import { manifest, type AppKind } from '../github/permissions.js';

export function manifestFile(kind: AppKind): string {
  const m = manifest(kind, { name: `RepoGate ${kind} (rename me)`, url: 'https://github.com/yesterdaysrebel/repogate', redirectUrl: 'http://localhost:3000/callback' });
  return `${JSON.stringify(m, null, 2)}\n`;
}

if (process.argv[1]?.endsWith('write-manifests.js')) {
  for (const kind of ['access', 'access-no-members', 'settings'] as const) writeFileSync(`deploy/github/${kind}-app.json`, manifestFile(kind));
}
