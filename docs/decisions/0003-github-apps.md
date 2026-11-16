# 0003: GitHub Apps and permissions

- **Status:** Proposed. Waiting for spike S2 (GitHub permissions). The permission table below is the expectation to be confirmed.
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

| App | Permissions (expected; S2 confirms) | Installed on |
| --- | --- | --- |
| **Access app** | Repository: Administration write, Metadata read. Organization: Members write. **No Contents.** | All repositories except the settings and policy repositories, if spike S2 run F shows it can still create repositories that way; otherwise all repositories |
| **Settings app** | Repository: Contents write, Metadata read | The settings repository and the policy repository only |

### Permission table (to be filled from spike S2)

| Action | Expected permission | Confirmed |
| --- | --- | --- |
| Create repository | Administration write | _S2_ |
| Add person to repository | Administration write | _S2_ |
| Add person to team | Members write | _S2_ |
| Give team access to repository | Administration write (and Members) | _S2_ |
| Archive repository | Administration write | _S2_ |
| Commit to settings repository | Contents write | _S2_ |

### What each permission allows indirectly

| Permission | Indirect power | Control |
| --- | --- | --- |
| Administration write | Add any person as admin of a repository, who can then push code; edit rulesets; change the default branch; delete repositories | Policy check in the agent; policy read from a fixed branch name (record 0001); access app kept off the policy repository if S2 allows |
| Members write | Add any person to any team, including teams with wide access | Policy check in the agent; reconciler reports changes made outside RepoGate |
| Contents write | Rewrite files in every repository the app is installed on | Settings app installed on two repositories only; policy branch protected |

### How the policy branch is protected

- The policy repository's fixed branch has a ruleset: pull request with one approving review, last push approved by someone else, no deletion, no force push, **no bypass list**. The settings app is therefore rejected when it pushes or merges there (spike S2, probes `push_protected` and `merge_protected`).
- On GitHub Free, rulesets work on public repositories only. A Free customer either makes the policy repository public (it holds rules, not secrets) or upgrades. The install guide says this.
- The agent refuses to start if it cannot see an active ruleset with a pull-request rule on the policy branch, unless the operator sets `ALLOW_UNPROTECTED_POLICY=true`, which the bot then repeats in every approval message.

### What this protects, and what it does not

This protects against the agent being made to change its own policy: a forged job, a bug in the recorder, or a person with write access to the settings repository. It does not protect against theft of the agent's keys: whoever holds the access app's key can change access directly without touching the policy. That risk is the customer's host security, and the threat model says so.

### Fallback: a third app

If spike S2 shows the settings app can push or merge to the protected branch, or the access app must be on the policy repository and can weaken its ruleset, then: a read-only **policy app** (Contents read, Metadata read) is the only app installed on the policy repository; neither of the other apps is.

## Consequences

- Install takes two app creations instead of one. App manifests (S2-05) make each a single click.
- The one-page permissions summary for design partners (S0-08) is drawn from this record.
- Requests that target the settings or policy repositories themselves are refused by the policy engine.

## How we would know this is wrong

- Spike S2: `push_protected` or `merge_protected` allowed for the settings app → move to the third-app fallback.
- Spike S2: `edit_repo_ruleset` or `switch_default_branch` allowed in run F → the access app cannot be kept off the policy repository; use the fallback, or put the policy repository in a separate organization.
- A design partner's security team rejects Administration write on all repositories. (Then offer per-repository installation, with the cost that new repositories need adding.)
