# 0003: GitHub Apps and permissions

- **Status:** Proposed. Updated with spike S2 results ([report](../spikes/S2-github-permissions.md)); for acceptance at Gate A.
- **Date:** 2026-11-16
- **Task:** S0-07 (#11)

## Context

The agent needs to change access across the organization and to commit to the settings repository. A GitHub App's permissions apply to every repository it is installed on; they cannot be narrowed per repository. So any app with `contents: write` that can reach the policy repository could rewrite the policy, and any app with `administration: write` there could weaken its protection.

## Options considered

1. **One app with every permission.** Simplest to install. Rejected: a single key can both change access and rewrite the record of it, and it holds `contents: write` on every repository, which security teams will query.
2. **Two apps (chosen):** one changes access, one writes the settings repository. Each permission set is small enough to explain on one page (S0-08).
3. **Three apps:** as option 2, plus a read-only app that alone can read the policy repository. Kept as the fallback if option 2's protection of the policy branch fails in spike S2.

## Decision

### The apps

| App | Permissions | Installed on |
| --- | --- | --- |
| **Access app** | Repository: Administration write, Metadata read. Organization: Members write. **No Contents.** | **Selected repositories**: every repository except the settings and policy repositories. Repositories the app creates are added to its installation automatically (S2 run F). |
| **Settings app** | Repository: Contents write, Metadata read. **No Pull requests**, so it cannot approve anything. | The settings repository and the policy repository only |

### Permission table (from spike S2)

| Action | Permission | Confirmed |
| --- | --- | --- |
| Create repository | Administration write | ✅ |
| Add person to repository | Administration write | ✅ |
| Add person to team | Members write | ✅ |
| Give team access to repository | Members write (whether Administration is also needed was not isolated) | ✅ |
| Archive repository | Administration write | ✅ |
| Commit to settings repository | Contents write | ✅ |

### What each permission allows indirectly

| Permission | Indirect power | Control |
| --- | --- | --- |
| Administration write | Add any person as admin of a repository, who can then push code; delete repositories. On the policy repository (if installed there): edit or switch off its ruleset and move its default branch (S2 run A) | Policy check in the agent; access app **not installed** on the policy repository (S2 run F: both attacks 404); policy read from a fixed branch name (record 0001) |
| Members write | Add any person to any team; **promote any member to organization owner** (S2, tested and reverted) | Executor refuses organization-role changes; the key is treated as organization-owner-equivalent in the threat model; Enterprise option to run without Members (no team changes) |
| Contents write | Rewrite files in every repository the app is installed on | Settings app installed on two repositories only; policy branch protected |
| Pull requests write (not granted) | On the settings app, its approval counted as the required review (S2 run E) | Not granted; code-owner review required on the policy repository (S2 run E2: approval refused) |

### How the policy branch is protected

- The policy repository's fixed branch has a ruleset: pull request with one approving review, **code-owner review** (a `CODEOWNERS` file naming the approving team; an app cannot be a code owner), last push approved by someone else, no deletion, no force push, **no bypass list**. S2 confirmed the settings app is rejected when it pushes (409) or merges (405), on Team and on Free.
- On GitHub Free, rulesets work on public repositories only (S2: private refused with "Upgrade … or make this repository public"). A Free customer either makes the policy repository public (it holds rules, not secrets) or upgrades. The install guide says this.
- The agent refuses to start if it cannot see an active ruleset with a pull-request rule on the policy branch, or if the access app's installation includes the policy repository, unless the operator sets `ALLOW_UNPROTECTED_POLICY=true`, which the bot then repeats in every approval message.

### What this protects, and what it does not

This protects against the agent being made to change its own policy: a forged job, a bug in the recorder, or a person with write access to the settings repository. It does not protect against theft of the agent's keys: whoever holds the access app's key can change access directly, and through Members can make anyone an organization owner. The access app's key is therefore as sensitive as an organization owner's account. That risk is the customer's host security, and the threat model and the permissions summary say so plainly.

### Fallback: a third app

Not needed after spike S2: the settings app is rejected by the protected branch, and the access app can be kept off the policy repository. Kept here in case either changes: a read-only **policy app** (Contents read, Metadata read) would be the only app installed on the policy repository.

## Consequences

- Install takes two app creations instead of one. App manifests (S2-05) make each a single click.
- With selected-repository installation, repositories created outside RepoGate are not covered until someone adds them to the access app's installation. The reconciler reports repositories missing from it.
- The one-page permissions summary for design partners (S0-08) is drawn from this record.
- Requests that target the settings or policy repositories themselves are refused by the policy engine.

## How we would know this is wrong

- GitHub changes so that the settings app can push or merge to the protected branch, or the access app reaches the policy repository without being installed on it → move to the third-app fallback. The spike's probe can be re-run to check.
- Customers find adding new repositories to the installation too much work. Signal: the reconciler's missing-repository report is ignored or complained about in the alpha.
- A design partner's security team rejects Administration write on all repositories. (Then offer per-repository installation, with the cost that new repositories need adding.)
