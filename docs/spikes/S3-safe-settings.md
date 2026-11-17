# Spike S3: safe-settings compatibility

- **Task:** S0-06 (#10)
- **Date run:** 2026-11-17, 12:08–12:43 UTC
- **Run by:** owner (GitHub App setup) and Claude Code (cases, acting as RepoGate with `gh`)
- **safe-settings version:** release tag `3.0.0` (commit `a9a1f36`), built from source with its own Dockerfile, because the newest published image is 2.1.21
- **Organization:** test organization on GitHub Team
- **Setup:** settings repository `admin`; full sync every 2 minutes (`CRON=*/2 * * * *`); limited to one target repository with `restrictedRepos.include`; webhooks relayed through smee.io
- **Runbook:** [spikes/s3-safe-settings/RUNBOOK.md](../../spikes/s3-safe-settings/RUNBOOK.md)

## Answer

**Pass, with one finding.** Questions 1, 2 and 4 behave as needed, and question 5 is harmless. The finding: safe-settings silently skips removing a **team** from a repository when its app cannot read organization roles. RepoGate's expiry must therefore always remove access through the API itself, not rely on safe-settings.

## Questions and answers

| # | Question | Case | Want | Result | Time to take effect |
| --- | --- | --- | --- | --- | --- |
| 1 | Does safe-settings ignore `repogate/ledger/` in the settings repository? | 1 | yes | **Yes.** On push it found no repository or settings file to act on ("deduped repos []"); the full sync changed nothing and logged no errors. | – |
| 2 | Does it keep a collaborator or team change the bot made and also committed to the safe-settings files? | 3 | keeps it | **Yes.** Person (write) and team (push) both kept through two full syncs. | – |
| 3 | Does it remove a temporary grant written only to our ledger? | 2 | removes it (expected) | **Yes.** Removed after GitHub's `member` webhook, before the next full sync. | Seconds (webhook), not the 2-minute sync |
| 4 | Does it keep a temporary grant written into its own files, and remove it when the entry is deleted? | 3, 4 | keeps, then removes | **Person: yes.** Removed on the push event. **Team: only with an extra permission** (see finding). With it, removed on the push event. | Person: on push. Team: 5 s after push. |
| 4b | When the entry is changed back to the earlier permission, is prior access restored rather than removed? | 4 | restored | **Yes.** Write went back to read; the person was not removed. | Within 21 s of the push (upper bound) |
| 5 | Does committing before applying cause a race where safe-settings applies first? Is that harmful? | 5 | harmless | **Harmless.** Either side can win; the API always returned 204, the end state was always the same, and no errors were logged. | – |

## Race test (case 5)

Each try: reset to `pull` in the file and the API, commit `push` to the file, wait the gap, then call the API.

| Try | Gap between commit and API call | Who applied first | API response | End state |
| --- | --- | --- | --- | --- |
| 1 | none | RepoGate (API) | 204 | write |
| 2 | 5 s | safe-settings | 204 | write |
| 3 | 30 s | safe-settings | 204 | write |
| 4 | none | RepoGate (API) | 204 | write |
| 5 | 5 s | safe-settings | 204 | write |

"Who applied first" is from the state just before the API call and whether safe-settings logged its own `PUT`. safe-settings applied pushed changes within 5 seconds.

## Finding: team removals are skipped without an organization-roles permission

On the first run of case 4 the person was removed but the team was not, even after a full sync. safe-settings logged, at debug level only:

> Skipping deletion of team spike-s2-team from repo spike-s3-target because security manager team discovery failed

Before removing a team from a repository, safe-settings checks that the team is not the organization's security-manager team. That needs `GET /orgs/{org}/organization-roles`, which returned 403 because the app lacked **Organization → Custom organization roles: read**. After adding that permission, the leftover team grant was removed on the next sync, and a clean re-run removed the team 5 seconds after the push.

Nothing at info or error level shows that a removal was skipped, so a customer would not notice.

## What this changes

- **Record 0002 (commit then apply):** expiry always calls the API to remove or restore access, as well as committing the file change. It never relies on safe-settings alone. This was planned as belt and braces; it is now required.
- **Record 0002, backup sweeper:** "with safe-settings, the sweeper only edits the files" is safe for people, but **not for teams** unless safe-settings has the organization-roles permission. The sweeper's issue should list overdue team grants for manual action, and the install guide should tell safe-settings users to check that permission.
- **Executor (S1-07):** treat 204 from the API as success whether or not safe-settings applied the change first. No special handling is needed for the race.
- **Recorder (S1-08):** writing into `.github/repos/<repo>.yml` and `repogate/ledger/` works with safe-settings 3.0.0 as tested. Restoring prior access means writing the earlier permission back, not deleting the entry; deleting is correct only when there was no earlier access.
- **Reconciler:** safe-settings removes API-only grants within seconds, so any RepoGate grant missing from the files is lost almost straight away. Integration tests should cover "commit failed, API succeeded" for safe-settings users: the grant disappears, and the executor must report the failure instead of reporting success.
- **Install guide:** safe-settings users need `Custom organization roles: read` on their safe-settings app for team grants to expire through safe-settings.

## Not tested

- Organization-level settings (`.github/settings.yml` beyond `has_wiki`) and suborg files.
- safe-settings' pull-request checks on the settings repository (RepoGate commits directly to the default branch).
- Older safe-settings releases. Customers on 2.x may behave differently; check this with the design partners' versions.

## Settings repository history

Commits in the test organization's `admin` repository during the run (times UTC):

```
12:08 spike S3 fixtures
12:22 case 1: edit ledger entry
12:26 case 3: grant repogate-test-user push and spike-s2-team push
12:30 case 4: remove repogate-test-user and spike-s2-team
12:33 case 4b: baseline pull / temporary grant push / expiry, back to pull (file only)
12:34–12:36 case 5 tries 1–5: reset to pull, grant push with gap 0 s, 5 s, 30 s, 0 s, 5 s
12:42 case 4 retest: grant spike-s2-team push / remove spike-s2-team (file only)
```
