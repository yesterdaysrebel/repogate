# Gate A: Feasibility

- **Date:** 2026-11-17 (planned 2026-11-20)
- **Rule (roadmap section 8):** continue if the three spikes show it can be built as designed; otherwise revise the design records before Sprint 1.
- **Decision:** **Pass.** Continue into Sprint 1 as planned. Proposed by Claude Code; the owner's merge of this note is the decision.

## Spike results

| Spike | Result | Design change | Report |
| --- | --- | --- | --- |
| S1 Slack Socket Mode | **Pass.** Slash command, form and button with no public address; reconnects by itself 6 s after a 60-second drop; created from the manifest. | None to the design. The app-level token is a manual install step; a command sent during an outage fails immediately ("did not respond") and is not queued. | [S1](../spikes/S1-slack-socket-mode.md) |
| S2 GitHub permissions | **Pass, with three fixes**, each tested. Access app needs no Contents; settings app is rejected by the protected policy branch on Team and on Free (public repository). | 1. Access app installed on **selected repositories**, excluding the policy and settings repositories (otherwise it can switch off the policy's ruleset and move its default branch). 2. Settings app has **no Pull requests** permission (otherwise its approval counts as the required review); policy branch also requires code-owner review. 3. **Members** can promote anyone to organization owner: the executor refuses role changes, and the access app's key is documented as owner-equivalent. The fallback third app is not needed. | [S2](../spikes/S2-github-permissions.md) |
| S3 safe-settings | **Pass, with one finding.** Ledger ignored; grants in its files kept; API-only grants removed within seconds; earlier access restored; no harmful race. | safe-settings silently skips **team** removals without an organization-roles permission, so expiry **always** calls the API itself and never relies on safe-settings alone. | [S3](../spikes/S3-safe-settings.md) |

## Design records

| Record | Change at this gate | Status after the gate |
| --- | --- | --- |
| [0001](../decisions/0001-control-plane-and-agent.md) Control plane and agent | None. Reading the policy from a fixed branch name is confirmed as needed (S2 run A). | Accepted |
| [0002](../decisions/0002-commit-then-apply.md) Commit then apply | Expiry always calls the API; backup sweeper lists overdue team grants. Already merged in #94. | Accepted |
| [0003](../decisions/0003-github-apps.md) GitHub Apps | Selected-repository install, no Pull requests on the settings app, code-owner review, Members treated as owner-equivalent. Already merged in #90. | Accepted |
| [0004](../decisions/0004-chat-adapter-interface.md) Chat adapter interface | None. | Accepted |

## Changes to later work

Acceptance criteria to add to these issues:

| Issue | Add |
| --- | --- |
| #19 S1-05 Slack adapter | Health endpoint reports the Socket Mode state (`connected` / `reconnecting`). |
| #20 S1-06 Policy file | Read from a branch name set in configuration, never "the default branch". |
| #21 S1-07 Executor | Refuse organization-role changes and any job targeting the policy or settings repositories. Treat 204 as success whether or not safe-settings applied the change first. If the commit failed, never report success. |
| #22 S1-08 Recorder | Expiry writes the earlier permission back; deletes the entry only when there was no earlier access. |
| #24 S1-10 Threat model | The access app's key is organization-owner-equivalent (Members). Stolen-key scenario stated plainly. |
| #31 S2-05 App manifests | Access app: Administration write, Members write, Metadata read; installed on selected repositories. Settings app: Contents write, Metadata read only. Manifest cannot create the Slack app-level token or switch on device flow: both are install-guide steps. |
| #32 S2-06 Install guide | Steps: Slack app-level token (`connections:write`); device flow on the access app; select repositories for the access app; policy ruleset with code-owner review and a `CODEOWNERS` file; on GitHub Free, a public policy repository; safe-settings users grant their app `Custom organization roles: read`. Troubleshooting entry for "the app did not respond". Agent start-up check refuses an access-app installation that includes the policy repository. |
| #43 S3-03 Scheduler, #44 S3-04 Sweeper | Expiry always calls the API as well as committing. |
| #53 S4-03 Reconciler | Report repositories missing from the access app's installation. |
| #55 S4-05 Backup sweeper | Issue lists overdue team grants for manual action when safe-settings may not remove them. |

## Sprint 1 plan

**No change to scope or dates.** The fixes above are acceptance criteria on existing issues, not new work items. The three spikes finished a day early.

## M0 milestone

**Not closed at the gate.** The engineering work of M0 is done (S0-03 to S0-08), but these owner tasks are still open:

- P-01, S0-01, S0-02: design-partner messages, calls, terms, and each partner's five most common changes.
- P-02, P-03, S0-10: interview preparation and requests.
- S0-08 follow-up: the permissions summary is written but not yet sent to the partners' security reviewers.

These do not block Sprint 1 engineering, but the roadmap's Sprint 0 goal includes "both design partners have agreed", and Gate B (8 January) depends on the partners using the alpha. **Slip recorded:** M0 closes when both partners have agreed terms; target date for that is the end of Sprint 1, 4 December, at the latest.

## Test leftovers

Spike repositories, teams, keys, tokens, containers and images were removed on 17 November. Still to delete by hand: the GitHub Apps `repogate-spike-team` and `repogate-spike-free`, and the Slack app *RepoGate Spike*. The safe-settings test app was uninstalled; its app registration is also to delete. The `spikes/` folder stays in the repository as evidence for the reports.
