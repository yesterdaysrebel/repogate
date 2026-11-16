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

The code base does not exist yet. This section will cover setup, build and test commands once the first code lands (Sprint 1).
