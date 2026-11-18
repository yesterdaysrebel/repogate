# 0002: Commit then apply

- **Status:** Accepted at Gate A, 2026-11-17 ([note](../gates/A.md)).
- **Date:** 2026-11-16
- **Task:** S0-07 (#11)

## Context

Every change RepoGate makes must be recorded in git, in the organization's settings repository. Many target customers already use [safe-settings](https://github.com/github/safe-settings), which applies the settings repository to GitHub and reverts anything not in it. If RepoGate changes GitHub without updating safe-settings' files, safe-settings will undo the change at its next sync.

Two orders are possible: apply to GitHub and then commit, or commit and then apply.

## Options considered

1. **Apply, then commit.** The change is live fastest. But if the commit fails, GitHub and git disagree, and safe-settings reverts the change. Rejected.
2. **Commit only, and let safe-settings apply.** Simple, but it depends on safe-settings being installed, and its timing is not under our control. Rejected as the only path; kept as the fallback for expiry (below).
3. **Commit, then apply (chosen).** Git never lags behind GitHub, and the change is live within seconds whether or not safe-settings is installed.

## Decision

### Steps for one job

1. **Check:** the agent's own policy check (record 0001).
2. **Commit:** write the change to the settings repository's default branch in one commit:
   - the safe-settings file for the repository or team (`.github/repos/<repo>.yml` and so on), and
   - for temporary access, a ledger entry in `repogate/ledger/YYYY/MM/<id>.yaml` holding the person's **previous role**, so it can be restored.
3. **Apply:** call the GitHub API.
4. **Confirm:** acknowledge the job with the commit SHA; the bot posts in chat.

### Failure at each step

| Fails at | State | What happens |
| --- | --- | --- |
| Check | Nothing changed | Job refused; requester told which rule would be needed |
| Commit (conflict) | Nothing changed | Re-read the file, re-apply the edit, retry up to 3 times |
| Commit (other error) | Nothing changed | Job fails; requester told; no GitHub change is made |
| Apply | Git says yes, GitHub says no | Retry with backoff for up to 10 minutes. If it still fails, commit a revert, mark the job failed and tell the requester and the approvers. If safe-settings applies the commit in the meantime, our retry is a no-op (spike S3, case 5). |
| Confirm | Change is live | The control plane re-delivers; the idempotency key returns the stored result |

The agent writes only to its own paths: the safe-settings files of the repository or team named in the job, and `repogate/ledger/`. The recorder refuses any other path.

### Temporary access and expiry

- Grant: the commit adds the person to the safe-settings file **and** writes the ledger entry. The ledger entry records `previous_role` (none, read, triage, write, maintain).
- Expiry: the scheduler commits the removal (the safe-settings entry goes back to `previous_role`, or is deleted if there was none) and marks the ledger entry `expired`; then it **always** calls the API to apply the same change, whether or not safe-settings is installed. Spike S3 showed safe-settings can silently skip team removals, so it is never relied on alone.
- Sweeper: on every start and every 5 minutes, the agent re-reads the ledger and expires anything overdue. This covers restarts and missed timers.

### Backup sweeper (agent down for a long time)

A GitHub Actions workflow in the settings repository runs every 15 minutes. It reads the ledger and, for each overdue entry, makes the same commit the agent would. It needs only `contents: write` on the settings repository, not an administrator key.

- **With safe-settings:** safe-settings removes a person's access on the push (seconds, in spike S3). A team's access is removed only if the safe-settings app can read organization roles; otherwise it stays. So the workflow's issue also lists overdue **team** grants for manual action, and the install guide tells safe-settings users to grant that permission.
- **Without safe-settings:** the workflow cannot remove access. It opens an issue in the settings repository listing the overdue grants, and the next agent start applies them. This limit is documented.

## Consequences

- Customers on safe-settings need no change to their setup; the ledger folder must be ignored by safe-settings (spike S3, case 1).
- The settings repository's default branch cannot require pull-request reviews, because the agent commits to it directly. The policy repository is separate and does require reviews (record 0003).
- Merge conflicts with humans editing the same safe-settings file are possible; the retry handles small ones. Large concurrent edits fail the job cleanly.

## How we would know this is wrong

- Spike S3 shows safe-settings reverts a change that is in both its files and the API (case 3).
- Spike S3 shows commit-then-apply causes errors or a different end state (case 5).
- In the alpha, more than 1 job in 50 fails at the commit step because of conflicts.

## As built (S2-04)

- **Retries:** applying a recorded change is tried up to 3 times, with waits of 15 seconds and then 60 seconds, on top of Octokit's own retries for server errors. Errors that cannot succeed on another try (`OperationError`: not found, validation) are not retried.
- **Revert:** if it still fails, a revert commit sets the job's entry in the safe-settings file back to **what GitHub has now** (the failed apply means GitHub still has the old state), and adds a `-reverted` audit entry naming the reason and the commit it reverts. This is not a `git revert`: other commits may have touched the same file since. The requester and approvers are told the change was undone and nothing changed.
- **Crash between commit and apply:** each job's stage (`started`, `recorded`) is kept in the store. On start, before taking new jobs, the agent finishes every `recorded` job or reverts it; a `started` job is looked up in git (its audit entry) and dropped if it was never recorded. The request flow then re-sends approved requests that never got a result; the agent returns the stored outcome by idempotency key, so people are told.
- **Failure points** in the executor (before record, after record, before apply) make each case testable.

## Spike S3 results

[Report](../spikes/S3-safe-settings.md), safe-settings 3.0.0:

- The ledger folder is ignored; grants in safe-settings' files are kept; API-only grants are removed within seconds.
- Deleting an entry removes a person on the push event; changing it back restores the earlier permission rather than removing the person.
- Commit-then-apply has no harmful race: either side may apply first, and the API returns 204 either way.
- **Team removals are skipped silently** unless the safe-settings app can read organization roles. So expiry never relies on safe-settings alone.
