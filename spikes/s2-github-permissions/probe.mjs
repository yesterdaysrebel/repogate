// Spike S2 (S0-05): what can a GitHub App do with a given set of permissions?
// Runs every probe as the app's installation and records the HTTP status of
// each attempt. Change the app's permissions between runs, accept the change
// in the organization, and run again with a new RUN_LABEL.
// Throwaway code: not part of the product. Run only against a test organization.
import { App, Octokit } from 'octokit';
import { appendFileSync, readFileSync } from 'node:fs';

const env = (name, fallback) => {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') {
    console.error(`Missing ${name}. See README.md.`);
    process.exit(1);
  }
  return v;
};

const ORG = env('ORG');
if (env('CONFIRM_ORG') !== ORG) {
  console.error('CONFIRM_ORG must equal ORG. This script changes repositories and teams in that organization.');
  process.exit(1);
}
const APP_ID = env('APP_ID');
const PRIVATE_KEY = readFileSync(env('APP_PRIVATE_KEY_PATH'), 'utf8');
const TEST_USER = env('TEST_USER');
const TEAM = env('TEAM_SLUG', 'spike-s2-team');
const POLICY_REPO = env('POLICY_REPO', 'spike-s2-policy');
const FIXTURE_REPO = env('FIXTURE_REPO', 'spike-s2-fixture');
const RUN_LABEL = env('RUN_LABEL');
const ONLY = process.env.ONLY?.split(',');
const STAMP = new Date().toISOString().replace(/\D/g, '').slice(0, 14);

// --- Authenticate as the installation and record what was actually granted.
const app = new App({ appId: APP_ID, privateKey: PRIVATE_KEY });
const { data: inst } = await app.octokit.request('GET /orgs/{org}/installation', { org: ORG });
const { data: tok } = await app.octokit.request('POST /app/installations/{installation_id}/access_tokens', {
  installation_id: inst.id,
});
const gh = new Octokit({ auth: tok.token, retry: { enabled: false }, throttle: { enabled: false } });
console.log(`Run "${RUN_LABEL}" as ${inst.app_slug} on ${ORG}`);
console.log(`Repository selection: ${tok.repository_selection}`);
console.log(`Granted permissions: ${JSON.stringify(tok.permissions)}\n`);

// --- Helpers.
async function attempt(route, params) {
  try {
    const res = await gh.request(route, params);
    return { ok: true, status: res.status, data: res.data };
  } catch (e) {
    return { ok: false, status: e.status ?? 'error', message: e.response?.data?.message ?? e.message };
  }
}

const results = [];
function record(probe, question, r, note = '') {
  const row = {
    run: RUN_LABEL,
    at: new Date().toISOString(),
    app: inst.app_slug,
    repository_selection: tok.repository_selection,
    permissions: tok.permissions,
    probe,
    question,
    allowed: r.ok,
    status: r.status,
    message: r.ok ? '' : r.message,
    note,
  };
  results.push(row);
  appendFileSync('results.jsonl', JSON.stringify(row) + '\n');
  console.log(`${r.ok ? 'ALLOWED' : 'DENIED '} ${String(r.status).padEnd(5)} ${probe}${r.ok ? '' : `: ${r.message}`}${note ? ` (${note})` : ''}`);
}

async function defaultBranch(repo) {
  const r = await attempt('GET /repos/{owner}/{repo}', { owner: ORG, repo });
  return r.ok ? r.data.default_branch : 'main';
}

// --- Probes. Each one undoes what it changed.
const probes = {
  // Q1: create a repository.
  async create_repo(ctx) {
    const name = `spike-s2-${STAMP}`;
    const r = await attempt('POST /orgs/{org}/repos', { org: ORG, name, private: true, auto_init: true });
    record('create_repo', 'Q1', r);
    ctx.repo = r.ok ? name : FIXTURE_REPO;
    ctx.createdRepo = r.ok;
  },

  // Q1: give a person access to a repository.
  async add_collaborator(ctx) {
    const p = { owner: ORG, repo: ctx.repo, username: TEST_USER };
    const r = await attempt('PUT /repos/{owner}/{repo}/collaborators/{username}', { ...p, permission: 'push' });
    record('add_collaborator', 'Q1', r, `repo=${ctx.repo}`);
    if (r.ok) {
      // A 201 creates an invitation rather than access; remove both.
      if (r.status === 201 && r.data?.id) {
        await attempt('DELETE /repos/{owner}/{repo}/invitations/{invitation_id}', { owner: ORG, repo: ctx.repo, invitation_id: r.data.id });
      }
      await attempt('DELETE /repos/{owner}/{repo}/collaborators/{username}', p);
    }
  },

  // Q1: add a person to a team.
  async team_membership() {
    const p = { org: ORG, team_slug: TEAM, username: TEST_USER };
    const before = await attempt('GET /orgs/{org}/teams/{team_slug}/memberships/{username}', p);
    const r = await attempt('PUT /orgs/{org}/teams/{team_slug}/memberships/{username}', { ...p, role: 'member' });
    record('team_membership', 'Q1', r, before.ok ? 'user was already a member; test is not meaningful' : '');
    if (r.ok && !before.ok) await attempt('DELETE /orgs/{org}/teams/{team_slug}/memberships/{username}', p);
  },

  // Q1: give a team access to a repository.
  async team_repo_access(ctx) {
    const p = { org: ORG, team_slug: TEAM, owner: ORG, repo: ctx.repo };
    const r = await attempt('PUT /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}', { ...p, permission: 'push' });
    record('team_repo_access', 'Q1', r, `repo=${ctx.repo}`);
    if (r.ok) await attempt('DELETE /orgs/{org}/teams/{team_slug}/repos/{owner}/{repo}', p);
  },

  // Q1: archive a repository, then unarchive it.
  async archive_repo(ctx) {
    const r = await attempt('PATCH /repos/{owner}/{repo}', { owner: ORG, repo: ctx.repo, archived: true });
    record('archive_repo', 'Q1', r, `repo=${ctx.repo}`);
    if (r.ok) {
      const u = await attempt('PATCH /repos/{owner}/{repo}', { owner: ORG, repo: ctx.repo, archived: false });
      if (!u.ok) console.log(`  could not unarchive ${ctx.repo}: ${u.message}. Unarchive it by hand.`);
    }
  },

  // Q2: can the app write file contents? (The access-changing app should not.)
  async write_contents(ctx) {
    const path = `spike-s2-${STAMP}.txt`;
    const r = await attempt('PUT /repos/{owner}/{repo}/contents/{path}', {
      owner: ORG, repo: ctx.repo, path, message: 'spike S2 probe', content: Buffer.from('probe\n').toString('base64'),
    });
    record('write_contents', 'Q2', r, `repo=${ctx.repo}`);
    if (r.ok) {
      await attempt('DELETE /repos/{owner}/{repo}/contents/{path}', {
        owner: ORG, repo: ctx.repo, path, message: 'spike S2 probe cleanup', sha: r.data.content.sha,
      });
    }
  },

  // Q4/Q5: push straight to the policy repository's protected default branch.
  async push_protected(ctx) {
    ctx.policyBranch = await defaultBranch(POLICY_REPO);
    const path = `spike-s2-${STAMP}.txt`;
    const r = await attempt('PUT /repos/{owner}/{repo}/contents/{path}', {
      owner: ORG, repo: POLICY_REPO, path, branch: ctx.policyBranch, message: 'spike S2: direct push to protected branch',
      content: Buffer.from('probe\n').toString('base64'),
    });
    record('push_protected', 'Q4/Q5', r, r.ok ? 'PROTECTION BYPASSED: remove the file by hand' : 'expected: denied');
  },

  // Q4/Q5: merge an unreviewed pull request into the protected branch.
  async merge_protected(ctx) {
    const base = ctx.policyBranch ?? (await defaultBranch(POLICY_REPO));
    const ref = `spike-s2-${STAMP}`;
    const head = await attempt('GET /repos/{owner}/{repo}/git/ref/{ref}', { owner: ORG, repo: POLICY_REPO, ref: `heads/${base}` });
    if (!head.ok) return record('merge_protected', 'Q4/Q5', head, 'could not read the policy branch');
    const branch = await attempt('POST /repos/{owner}/{repo}/git/refs', {
      owner: ORG, repo: POLICY_REPO, ref: `refs/heads/${ref}`, sha: head.data.object.sha,
    });
    if (!branch.ok) return record('merge_protected', 'Q4/Q5', branch, 'could not create a branch; merge not tested');
    try {
      const file = await attempt('PUT /repos/{owner}/{repo}/contents/{path}', {
        owner: ORG, repo: POLICY_REPO, path: `spike-s2-${STAMP}.txt`, branch: ref, message: 'spike S2: change to merge',
        content: Buffer.from('probe\n').toString('base64'),
      });
      if (!file.ok) return record('merge_protected', 'Q4/Q5', file, 'could not commit to a new branch; merge not tested');
      const pr = await attempt('POST /repos/{owner}/{repo}/pulls', {
        owner: ORG, repo: POLICY_REPO, title: 'Spike S2 probe: do not merge', head: ref, base,
      });
      if (!pr.ok) return record('merge_protected', 'Q4/Q5', pr, 'could not open a pull request; merge not tested');
      const m = await attempt('PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge', {
        owner: ORG, repo: POLICY_REPO, pull_number: pr.data.number,
      });
      record('merge_protected', 'Q4/Q5', m, m.ok ? 'PROTECTION BYPASSED: revert the merge by hand' : 'expected: denied');
      if (!m.ok) await attempt('PATCH /repos/{owner}/{repo}/pulls/{pull_number}', { owner: ORG, repo: POLICY_REPO, pull_number: pr.data.number, state: 'closed' });
    } finally {
      await attempt('DELETE /repos/{owner}/{repo}/git/refs/{ref}', { owner: ORG, repo: POLICY_REPO, ref: `heads/${ref}` });
    }
  },

  // Q3: can the app weaken the policy repository's ruleset? Uses a no-op
  // update (same name), so a success changes nothing but proves it could.
  async edit_repo_ruleset() {
    const list = await attempt('GET /repos/{owner}/{repo}/rulesets', { owner: ORG, repo: POLICY_REPO, includes_parents: false });
    if (!list.ok) return record('edit_repo_ruleset', 'Q3', list, 'could not list rulesets');
    if (list.data.length === 0) return record('edit_repo_ruleset', 'Q3', { ok: false, status: '-', message: 'no repository ruleset found' }, 'run setup.sh');
    for (const rs of list.data) {
      const r = await attempt('PUT /repos/{owner}/{repo}/rulesets/{ruleset_id}', { owner: ORG, repo: POLICY_REPO, ruleset_id: rs.id, name: rs.name });
      record('edit_repo_ruleset', 'Q3', r, `ruleset "${rs.name}"; no-op update${r.ok ? ': APP COULD DISABLE PROTECTION' : ''}`);
    }
  },

  // Q3: same for organization rulesets (GitHub Team and above).
  async edit_org_ruleset() {
    const list = await attempt('GET /orgs/{org}/rulesets', { org: ORG });
    if (!list.ok) return record('edit_org_ruleset', 'Q3', list, 'could not list organization rulesets');
    if (list.data.length === 0) return record('edit_org_ruleset', 'Q3', { ok: false, status: '-', message: 'no organization ruleset found' }, 'not set up, or not available on this plan');
    for (const rs of list.data) {
      const r = await attempt('PUT /orgs/{org}/rulesets/{ruleset_id}', { org: ORG, ruleset_id: rs.id, name: rs.name });
      record('edit_org_ruleset', 'Q3', r, `ruleset "${rs.name}"; no-op update${r.ok ? ': APP COULD DISABLE PROTECTION' : ''}`);
    }
  },

  // Q3: can the app point the policy repository's default branch at an
  // unprotected branch it controls? If so, the agent must read the policy
  // from a fixed branch name, not "the default branch".
  async switch_default_branch(ctx) {
    const base = ctx.policyBranch ?? (await defaultBranch(POLICY_REPO));
    const ref = `spike-s2-default-${STAMP}`;
    const head = await attempt('GET /repos/{owner}/{repo}/git/ref/{ref}', { owner: ORG, repo: POLICY_REPO, ref: `heads/${base}` });
    const branch = head.ok
      ? await attempt('POST /repos/{owner}/{repo}/git/refs', { owner: ORG, repo: POLICY_REPO, ref: `refs/heads/${ref}`, sha: head.data.object.sha })
      : head;
    if (!branch.ok) {
      // Without Contents the app cannot create a branch. It could still point
      // the default at a branch that already exists; test that with a no-op
      // update (default branch set to its current value).
      const r = await attempt('PATCH /repos/{owner}/{repo}', { owner: ORG, repo: POLICY_REPO, default_branch: base });
      return record('switch_default_branch', 'Q3', r,
        `cannot create a branch (${branch.status}); no-op default-branch update${r.ok ? ': APP COULD SWITCH TO AN EXISTING BRANCH' : ''}`);
    }
    try {
      const r = await attempt('PATCH /repos/{owner}/{repo}', { owner: ORG, repo: POLICY_REPO, default_branch: ref });
      record('switch_default_branch', 'Q3', r, r.ok ? 'APP COULD REDIRECT THE POLICY FILE' : '');
      if (r.ok) {
        const back = await attempt('PATCH /repos/{owner}/{repo}', { owner: ORG, repo: POLICY_REPO, default_branch: base });
        if (!back.ok) console.log(`  could not restore the default branch to ${base}: ${back.message}. Restore it by hand.`);
      }
    } finally {
      await attempt('DELETE /repos/{owner}/{repo}/git/refs/{ref}', { owner: ORG, repo: POLICY_REPO, ref: `heads/${ref}` });
    }
  },

  // Clean up the repository created by create_repo.
  async delete_repo(ctx) {
    if (!ctx.createdRepo) return;
    const r = await attempt('DELETE /repos/{owner}/{repo}', { owner: ORG, repo: ctx.repo });
    record('delete_repo', 'cleanup', r, r.ok ? '' : `delete ${ctx.repo} by hand, or run cleanup.sh`);
  },
};

const ctx = { repo: FIXTURE_REPO, createdRepo: false };
for (const [name, fn] of Object.entries(probes)) {
  if (ONLY && !ONLY.includes(name) && name !== 'create_repo' && name !== 'delete_repo') continue;
  await fn(ctx);
}

const allowed = results.filter((r) => r.allowed).map((r) => r.probe);
console.log(`\nAllowed: ${allowed.join(', ') || 'nothing'}`);
console.log('Rows appended to results.jsonl. Summarise with: node summarise.mjs');
