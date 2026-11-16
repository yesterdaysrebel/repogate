// Turns results.jsonl into a Markdown table: one row per probe, one column per run.
import { readFileSync } from 'node:fs';

const rows = readFileSync('results.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const runs = [...new Set(rows.map((r) => r.run))];
const probes = [...new Set(rows.map((r) => r.probe))];
const cell = (run, probe) => {
  const hits = rows.filter((r) => r.run === run && r.probe === probe);
  if (hits.length === 0) return '–';
  return hits.map((r) => `${r.allowed ? 'allowed' : 'denied'} (${r.status})`).join('<br>');
};

console.log('## Runs\n');
for (const run of runs) {
  const r = rows.find((x) => x.run === run);
  const perms = Object.entries(r.permissions).map(([k, v]) => `${k}:${v}`).join(', ');
  console.log(`- **${run}**: app \`${r.app}\`, ${r.repository_selection} repositories, ${perms}`);
}
console.log(`\n## Results\n\n| Probe | Question | ${runs.join(' | ')} |`);
console.log(`| --- | --- |${runs.map(() => ' --- |').join('')}`);
for (const p of probes) {
  const q = rows.find((r) => r.probe === p).question;
  console.log(`| ${p} | ${q} | ${runs.map((run) => cell(run, p)).join(' | ')} |`);
}
