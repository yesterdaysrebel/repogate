# 0006: File formats

- **Status:** Proposed. For acceptance at the end of Sprint 1.
- **Date:** 2026-11-18
- **Task:** S1-03 (#17)

## Context

RepoGate reads one file people write (the policy) and writes three kinds of file in the settings repository (safe-settings files, ledger entries and audit entries). People read all of them in pull requests and history, and other tools (safe-settings, the backup sweeper) read some. Formats must be readable, stable, and upgradeable without breaking a running install.

## Decision

### Settings repository layout

```
.github/
  settings.yml              safe-settings, organization-wide   (RepoGate never writes)
  suborgs/*.yml             safe-settings suborgs               (RepoGate never writes)
  repos/<repo>.yml          safe-settings, one per repository   (RepoGate edits entries it is asked to)
repogate/
  ledger/YYYY/MM/<id>.yaml  temporary grants                    (RepoGate only)
  audit/YYYY/MM/DD/<job>.yaml  one per job                      (RepoGate only)
```

The recorder may write only `.github/repos/<repo>.yml` and `repogate/(ledger|audit)/…` (S1-08). safe-settings ignores `repogate/` (spike S3).

### safe-settings files: safe-settings' own format

RepoGate does not invent a format here; it edits safe-settings' files the way a person would, keeping comments and order, and changes only the entry concerned:

```yaml
# Managed by safe-settings. Created through RepoGate.
repository:
  name: billing
  visibility: private
teams:
  - name: platform-team
    permission: maintain
collaborators:
  - username: alice
    permission: push        # temporary until 2027-01-12T17:14Z, see ledger tg_01HZX3
```

On expiry the entry goes back to the permission recorded in the ledger as `previous_role`, or is removed if there was none (spike S3 case 4b).

**A repository with no safe-settings file yet** (amended in S2-02): before RepoGate's first access change to it, the file is created from the **access the repository has now** on GitHub (direct collaborators and teams), and the change is applied on top. Creating a file that listed only the new entry would make safe-settings remove everyone else's direct access (spike S3).

### Team membership (amended in S2-01)

safe-settings does not manage organization team membership, so there is no settings file for it. The **audit entry and its commit are the record**: the commit subject names the team and the change (`add_team_member: acme/core (add bob as member)`), and the audit entry holds requester, approver and job. A removal that would change nothing (the person is not in the team) is answered without a commit.

### Ledger entry (version 1)

Updated from PLAN.md section 10: adds `version`, `kind`, `previous_role` (needed to restore access) and `job`.

```yaml
version: 1
id: tg_01HZX3
kind: collaborator            # collaborator | team
repository: payments-api
person: alice                 # for kind: team, `team: <slug>` instead
role: write
previous_role: read           # null if they had no access before
reason: "Fix for incident 412"
requested_by: alice
approved_by: bob              # null for emergency grants
emergency: false
review_by: null               # approver group, for emergency grants
job: 6f1c…                    # job id that granted it
granted_at: 2027-01-12T09:14:00Z
expires_at: 2027-01-12T17:14:00Z
status: active                # active | expired | revoked
removed_at: null
```

### Audit entry (version 1)

One per job, written in the same commit as the change. As the recorder writes it today:

```yaml
version: 1
job: 6f1c…
idempotency_key: 6f1c…
action: create_repository
params: { name: billing, visibility: private, team: platform-team }
requested_by: alice
approved_by: null
approved_at: null
policy_commit_seen: null
recorded_at: 2026-11-18T09:14:00.000Z
```

The commit message repeats the key fields as trailers (`Requested-by`, `Approved-by`, `Job`, `Idempotency-Key`), so `git log` alone answers "who asked and who approved".

### Policy file (version 1)

As in [docs/policy.md](../policy.md) and [the example](../../test/fixtures/policy/example.yaml), unchanged from PLAN.md section 10 except that each rule's fields are checked against its action:

```yaml
version: 1
approvers:
  platform: { github_team: platform-leads }
rules:
  - action: temporary_access
    who: { github_team: engineering }
    repositories: "*"
    roles: [read, triage, write]
    max_duration: 8h
    approver: platform
  - action: create_repository
    who: { github_team: engineering }
    visibility: [private, internal]
    approver: none
emergency:
  who: { github_team: on-call }
  max_role: write
  max_duration: 2h
  allow_admin: false
  review_by: platform
```

### How formats are upgraded

- **Every RepoGate file has `version`.** A reader accepts the current version and the one before it; a writer always writes the current version.
- **Ledger and audit (RepoGate writes them):** a new release reads version N−1 and N. `repogate migrate` rewrites old entries in one commit, at a time the operator chooses; nothing is rewritten silently. Audit entries are history and are never migrated, only read.
- **Policy (people write it; the bot cannot, record 0003):** a release that introduces policy version N+1 still accepts N. The agent refuses a policy whose version it does not know, keeps the last valid policy in force, and says why in its health and logs, so upgrading the policy before the agent is safe. Each version's changes and a conversion guide go in `docs/policy.md`.
- **Two releases' notice** before a version stops being read.

## Consequences

- The ledger changes from the plan: `previous_role` is required to restore access (Gate A), and the ledger is written by the temporary-access work (S3-02).
- safe-settings' format is not ours to version; if safe-settings changes it, the recorder adapts and the safe-settings compatibility test (spike S3's runbook) is re-run.
- `version: 1` is added to audit entries now (this PR); the first ones were written without it during Sprint 1 tests and are read as version 1.

## How we would know this is wrong

- People editing safe-settings files by hand conflict with RepoGate's edits often (more than 1 job in 50 in the alpha retries a commit because of a human change).
- Auditors want a single file per month rather than one per job. (Add a monthly summary; keep the per-job files.)
