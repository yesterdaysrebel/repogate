# Changelog

All notable changes to RepoGate. Dates are UTC. Versions follow [semantic versioning](https://semver.org/); before 1.0, minor versions may change behaviour.

## 0.2.0 (alpha), unreleased

The first release for design partners: self-hosted, Slack, GitHub.

### What you can ask for in Slack

- **Create a repository** (`create-repo`): name, visibility, owning team (gets maintain), optional template.
- **Repository access** (`access`): give, change or remove a person's or team's role (read, triage, write, maintain, admin).
- **Team membership** (`team`): add or remove someone, as member or maintainer.
- **Archive a repository** (`archive`): type its name to confirm.
- Use RepoGate in its own Slack chat (`help`, `link`, …) or with `/repogate`.

### How requests are decided

- A policy file in its own repository, on a protected branch the bot cannot change, says who may ask for what and who approves. Invalid versions are rejected with line numbers; the last valid policy stays in force.
- Approval requests go to each approver's own RepoGate chat. The first decision wins; nobody approves their own request; deny can carry a note; requests expire after 24 hours.
- Approving admin, maintain or team maintainer needs the approver to re-confirm with GitHub.
- Chat users link to their GitHub account once, with GitHub's device flow.

### Safety

- The agent re-checks every job against its own reading of the policy and refuses organization-role changes and changes to the policy or settings repositories.
- Every change is committed to the settings repository (signed by GitHub) before it is applied, in safe-settings' layout, with an audit entry. Repositories without a safe-settings file are first seeded with their current access.
- If GitHub fails after the commit: retried, then reverted in the record, and people are told. A crash between commit and apply is finished or reverted on restart.
- At start, RepoGate refuses unsafe setups: apps with extra permissions, one app for both roles, an access app that can reach the policy or settings repository, a public settings repository, an unprotected policy branch.
- No secrets in logs; no raw Slack payloads in logs.

### Running it

- One container (`ghcr.io/yesterdaysrebel/repogate:0.2.0`), signed with cosign, with an SBOM. Docker Compose example; SQLite on a `/data` volume.
- `repogate setup github-app` creates the GitHub Apps from manifests with exactly the permissions they need.
- `/healthz` (alive) and `/readyz` (GitHub, policy, Slack).
- Install guide: `docs/install.md`.

### Known limits

- Slack only. Temporary access arrives in 0.3.0 (Sprint 3).
- One replica (SQLite).
