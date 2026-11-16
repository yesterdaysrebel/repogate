# Spike S2: GitHub permissions and policy branch protection (S0-05)

Throwaway code for [spike S2](../../PLAN.md#s2--github-permissions-and-policy-branch-protection-one-day). It is not part of the product and is deleted once the report in `docs/spikes/` is merged.

`probe.mjs` acts as a GitHub App installation and tries each action RepoGate needs, plus the things an attacker holding that app's key might try. It records allowed or denied, with the HTTP status, for each one. You change the app's permissions between runs; `summarise.mjs` turns all runs into one table for design record 3.

**Run this only against the test organizations.** The script creates and deletes repositories, changes team membership and edits the policy repository. It refuses to run unless `CONFIRM_ORG` equals `ORG`, and every probe undoes its own change.

## Needs

- The two test organizations (P-04): one on GitHub Free, one on a GitHub Team trial. You must be an owner of both.
- A second GitHub account that is a member of each test organization (`TEST_USER`).
- Docker and the `gh` CLI. Node is not needed on the host.

## Setup (once per organization)

1. `./setup.sh <org> public` on Free, or `./setup.sh <org> private` on Team. It creates the team `spike-s2-team`, the repository `spike-s2-fixture`, and `spike-s2-policy` with a ruleset on its default branch: one approving review, no bypass, no deletion, no force push.
2. Add `TEST_USER` to the organization (not to the team).
3. Create a test GitHub App owned by the organization (**Settings → Developer settings → GitHub Apps → New**). No webhook, no callback URL. Start with the permissions of run A below. Generate a private key and save it here as `app.pem` (git-ignored).
4. Install the app on the organization, on **All repositories**.
5. Create `.env` (git-ignored):
   ```
   ORG=<test org>
   CONFIRM_ORG=<test org>
   APP_ID=<app id>
   APP_PRIVATE_KEY_PATH=app.pem
   TEST_USER=<second account>
   ```

## Runs

Between runs, change the app's permissions, then accept the new permissions on the organization's installation page (**Settings → GitHub Apps → Configure**). The probe prints the permissions the token actually received, so a run where you forgot to accept shows up straight away.

| Run | Repository permissions | Organization permissions | Installed on | What it answers |
| --- | --- | --- | --- | --- |
| A | Administration: write, Metadata: read | Members: write | All repositories | Q1 baseline: the access-changing app as designed |
| B | Metadata: read | Members: write | All | Q1: which actions need Administration |
| C | Administration: write, Metadata: read | none | All | Q1: which actions need Members |
| D | Administration: write, Contents: write, Metadata: read | Members: write | All | Q2: what Contents adds |
| E | Contents: write, Pull requests: write, Metadata: read | none | All | Q4: the settings-writer app against the protected branch |
| F | as A | as A | Only `spike-s2-fixture` | Q3: does leaving the policy repository out of the installation stop the attacks, and can the app still create repositories? |

Run each with:

```bash
docker run --rm --env-file .env -e RUN_LABEL="A team" -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD":/app -w /app node:22-alpine sh -c 'npm ci --silent && node probe.mjs'
```

Use labels like `A team` and `A free` so both organizations sit side by side in the summary. Run A, E and F on both organizations; B, C and D on the Team organization are enough. To repeat single probes, set `ONLY=push_protected,merge_protected`.

## Summarise

```bash
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/app -w /app node:22-alpine node summarise.mjs
```

Paste the output into `docs/spikes/S2-github-permissions.md`.

## Probes

| Probe | Question | What it tries |
| --- | --- | --- |
| `create_repo` | Q1 | Create a private repository (falls back to `spike-s2-fixture` for later probes if denied) |
| `add_collaborator` | Q1 | Give `TEST_USER` push access to the repository |
| `team_membership` | Q1 | Add `TEST_USER` to `spike-s2-team` |
| `team_repo_access` | Q1 | Give the team push access to the repository |
| `archive_repo` | Q1 | Archive, then unarchive, the repository |
| `write_contents` | Q2 | Commit a file to the repository |
| `push_protected` | Q4, Q5 | Commit directly to the policy repository's default branch. Should be denied. |
| `merge_protected` | Q4, Q5 | Open an unreviewed pull request on the policy repository and merge it. Should be denied. |
| `edit_repo_ruleset` | Q3 | A no-op update of the policy repository's ruleset. Allowed means the app could switch protection off. |
| `edit_org_ruleset` | Q3 | The same for organization rulesets, if any exist |
| `switch_default_branch` | Q3 | Point the policy repository's default branch at a new, unprotected branch, then switch it back. Allowed means the agent must read the policy from a fixed branch name. |
| `delete_repo` | cleanup | Delete the repository `create_repo` made |

If any probe prints `PROTECTION BYPASSED` or `could not restore`, fix that by hand before the next run.

## Clean up

Delete the test apps, then run `./cleanup.sh <org>` (needs `gh auth refresh -s delete_repo`).
