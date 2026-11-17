# Contributing to RepoGate

Thank you for helping. This page covers how to propose changes and the one rule every commit must follow.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree the approach.
- Decisions that shape the design are recorded in `docs/decisions/`. If your change goes against one, say so in the issue.
- Security problems: do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Sign off every commit (Developer Certificate of Origin)

We use the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) instead of a contributor licence agreement. By signing off, you state that you wrote the change, or otherwise have the right to submit it, under this project's licence.

Add a sign-off line to every commit:

```bash
git commit -s -m "Describe the change"
```

This adds a line like:

```
Signed-off-by: Your Name <you@example.com>
```

The name and email must match the commit author. A check on every pull request rejects commits without a matching sign-off.

To sign off commits you already made on your branch:

```bash
git rebase --signoff main
git push --force-with-lease
```

## Pull requests

- Keep each pull request to one change.
- Fill in the pull request template: what changed, why, how it was tested.
- Tests must pass, and documentation must be updated where behaviour changes.
- Link the issue the pull request closes.

## Licences in this repository

- Everything outside the `ee/` folder is under the [Apache License 2.0](LICENSE).
- The `ee/` folder, when it exists, holds Cloud-only and paid features under a separate source-available licence stated in that folder. Contributions to `ee/` are accepted under that licence. Code outside `ee/` must never import from it; a check enforces this.

## Building and testing

You need Node.js 24 (see `.nvmrc`).

```bash
npm ci            # install exact dependency versions
npm run check     # lint, type check and tests, as CI runs them
npm run build     # compile to dist/
```

To run it locally:

```bash
export REPOGATE_GITHUB_ORG=your-test-org
export REPOGATE_POLICY_REPOSITORY=repogate-policy
export REPOGATE_SETTINGS_REPOSITORY=admin
npm run build && npm start
```

Settings can also come from a YAML file named by `REPOGATE_CONFIG_FILE`; environment variables win. A missing or invalid setting stops the program with a message naming it.

### Code layout

| Folder | What it holds |
| --- | --- |
| `src/core/` | Job model and the queue between control plane and agent |
| `src/policy/` | Policy schema, parser and evaluator, used by both parts |
| `src/agent/` | Re-checks and applies jobs; holds the GitHub credentials |
| `src/control-plane/` | Chat, forms, approvals, the job queue's sending side |
| `src/adapters/chat/` | The chat adapter interface |
| `src/adapters/slack/` | The Slack adapter |
| `test/` | Vitest tests |

`src/core`, `src/policy` and `src/agent` must not import a specific chat adapter; lint enforces this (design record 0004).
