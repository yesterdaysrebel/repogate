# RepoGate Delivery Plan

14 November 2026 · Companion to [ROADMAP.md](ROADMAP.md) v2.1 · Draft for review

The roadmap says what gets built and when. This plan says how: each sprint broken into tasks small enough to become one GitHub issue, with estimates, dependencies and a check for done, plus the technical detail those issues need.

## 1. How to use this plan

- **Each task row becomes one issue.** The ID (for example `S1-07`) goes in the issue title. The epic, type and priority go on as labels, and the sprint goes in the iteration field.
- **Estimates are in focused working days** for one person. A two-week sprint has 10 days; plan 8 and keep 2 for support, reviews and surprises. Sprint 0 has 5 days; plan 4.5.
- **Priority:** `must` tasks decide whether the sprint goal is met. `should` tasks are cut first, in the order in section 4 of the roadmap.
- **Rule when behind:** if more than 2 days of `must` work is unfinished on the second Wednesday of a sprint, apply the cut order that day rather than at the demo.
- **Weekly rhythm:** Monday morning plan the week; 30 minutes each day for issues and messages from design partners; Friday afternoon write a short progress note. Sprint planning on the first Monday, demo to design partners on the last Friday.

## 2. Before Sprint 0 (Saturday 14 and Sunday 15 November)

| ID | Task | Est. | Done when |
| --- | --- | --- | --- |
| P-01 | Send each interviewed engineer the design-partner message (template in section 13) and ask for a 30-minute call on Monday 16 Nov | 0.1 | Both messages sent |
| P-02 | Ask each design partner to bring the five GitHub changes they make most often, with rough counts per month | – | Included in P-01 |
| P-03 | Draw up a list of 15 people to approach for the four new interviews (sources in section 12) | 0.25 | List of 15 names with how to reach each |
| P-04 | Create accounts needed in Sprint 0: a test GitHub organization (Free plan) and a second one on a Team plan trial; a Slack test workspace | 0.25 | Both organizations and the workspace exist |

## 3. Sprint 0 — Proof it can be built (16–20 Nov 2026)

**Goal:** Gate A. The three spikes say the design works, the four must-have design records are written, and both design partners have agreed.

### Day by day

| Day | Morning | Afternoon |
| --- | --- | --- |
| Mon 16 | Design-partner calls (S0-01, S0-02) | Create organization and repository (S0-03); send eight interview requests (S0-10) |
| Tue 17 | Spike S1: Slack Socket Mode (S0-04) | Spike S2: GitHub permissions, part 1 (S0-05) |
| Wed 18 | Spike S2, part 2: policy branch protection | Spike S3: install safe-settings in the test organization (S0-06) |
| Thu 19 | Spike S3: temporary grant through a sync | Design records 1 to 4, drafts (S0-07) |
| Fri 20 | Finish design records; permissions summary (S0-08) | Gate A review (S0-09); M0 |

### Tasks

| ID | Task | Epic | Pri. | Est. | Depends on | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| S0-01 | Design-partner calls: agree the terms in section 13 | E10 | must | 0.5 | P-01 | Each partner has confirmed in writing (a message is enough) |
| S0-02 | Record each partner's five most common changes and monthly counts | E10 | must | 0.1 | S0-01 | Written into `docs/discovery/partners.md`; the v1 change list is confirmed or revised |
| S0-03 | Create the GitHub organization and public repository: Apache 2.0 `LICENSE`, `CONTRIBUTING.md` with sign-off (DCO) rule, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue template | E1 | must | 0.25 | – | Repository public; files present; DCO check enabled |
| S0-04 | Spike S1: Slack Socket Mode (section 8) | E2 | must | 0.5 | P-04 | Spike report merged with a yes/no answer |
| S0-05 | Spike S2: GitHub permissions and policy branch protection (section 8) | E7 | must | 1 | P-04 | Spike report merged with the permission table |
| S0-06 | Spike S3: safe-settings compatibility (section 8) | E2 | must | 1 | P-04 | Spike report merged with a yes/no for each question |
| S0-07 | Design records 1 to 4 (section 9) | E1 | must | 1 | S0-04 to S0-06 | Four records merged in `docs/decisions/` |
| S0-08 | One-page permissions summary for the design partners' security teams | E7 | must | 0.25 | S0-05 | Sent to both partners |
| S0-09 | Gate A review: compare spike results with the design; revise records if any spike failed | E1 | must | 0.1 | S0-07 | Note in `docs/gates/A.md` saying pass or what changed |
| S0-10 | Send interview requests to eight people from the P-03 list | E10 | should | 0.1 | P-03 | Eight requests sent; replies tracked |

**Planned:** 4.8 days. Slightly over the 4.5 planned; if Thursday runs late, S0-10 moves to the following Monday.

**If a spike fails:**
- S1 fails (Socket Mode unusable): the self-hosted version needs a public address for Slack. Document a tunnel option in the install guide and keep going; this does not block the plan.
- S2 fails (the bot can change the policy branch): use the fallback in design record 3, a third read-only app installed only on the policy repository.
- S3 fails (temporary grants removed by a sync): grants must be written into safe-settings files. If even that does not survive, the product supports customers without safe-settings first, and safe-settings users are told to exclude collaborators from safe-settings management.

## 4. Sprint 1 — First change end to end (23 Nov–4 Dec 2026)

**Goal:** "Create a repository" works from Slack to GitHub to git in the test organization. Draft threat model sent.

Note: 26 and 27 November are US holidays; design partners in the US may reply slowly that week.

| ID | Task | Epic | Pri. | Est. | Depends on | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| S1-01 | Code skeleton: one program with `agent` and `control-plane` parts talking through an in-process queue; configuration loading; structured logs (layout in section 10) | E2 | must | 1 | DR-1 | `npm test` passes on an empty skeleton in CI |
| S1-02 | Build pipeline: lint, type check, tests, container build, signed images and SBOM on tags | E1 | must | 0.75 | S1-01 | A tag produces a signed image in GitHub's container registry |
| S1-03 | Design records 5 to 7 | E1 | must | 0.75 | – | Three records merged |
| S1-04 | Chat adapter interface and a fake adapter used by tests | E2 | must | 0.75 | S1-01 | Core tests run end to end with the fake adapter; no Slack code imported by the core |
| S1-05 | Slack adapter in Socket Mode: slash command, modal form, approve and deny buttons, posting messages | E2 | must | 1.25 | S1-04 | A command in the test workspace opens a form and the result appears in the core's log |
| S1-06 | Policy file v1: schema, parser, evaluator; reading only from the policy repository's protected branch (format in section 10) | E5 | must | 1 | S1-01 | Unit tests cover allowed, refused with reason, self-approval refused, emergency cap |
| S1-07 | Executor: GitHub App installation tokens, safe retries, idempotency keys | E2 | must | 0.75 | S1-01 | Integration test creates and deletes a repository in the test organization |
| S1-08 | Recorder: commits to the settings repository in safe-settings layout; refuses paths outside its own; audit commits | E2 | must | 1 | S1-07 | Test proves a write outside the allowed paths is refused |
| S1-09 | "Create a repository" end to end, including the agent's own policy check | E3 | must | 0.75 | S1-05 to S1-08 | Demo: Slack command → repository exists → commit in settings repository → confirmation in Slack |
| S1-10 | Draft threat model and send it to both design partners | E7 | must | 0.75 | S0-05 | Sent; replies tracked in `docs/discovery/partners.md` |
| S1-11 | GitHub Projects board, labels, milestones, iteration field (commands in section 15) | E1 | should | 0.25 | – | Board exists; Sprint 1 issues on it |
| S1-12 | Name shortlist and checks: domain, GitHub organization name, trademark search | E1 | should | 0.25 | – | Three candidates with check results; decision recorded or deferred |

**Planned:** 9.25 days, more than the 8 that fit. Sprint 1 has no slack. If behind, S1-12 moves to the buffer and S1-11 is done in 15 minutes by hand.

## 5. Sprint 2 — Alpha in real organizations (7–18 Dec 2026)

**Goal:** M1. Both design partners make real changes through the bot.

| ID | Task | Epic | Pri. | Est. | Depends on | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| S2-01 | Add or remove a person from a team | E3 | must | 0.75 | S1-09 | End-to-end test passes in the test organization |
| S2-02 | Give a team or person access to a repository | E3 | must | 0.75 | S1-09 | End-to-end test passes |
| S2-03 | Approval flow: one approver group, no self-approval, pending requests in SQLite, request timeout | E5 | must | 1.25 | S1-06 | A request waits for approval, survives a restart, and expires if not decided in 24 hours |
| S2-04 | Failure handling for commit-then-apply: a failed apply after a commit is retried, then reverted and reported | E2 | must | 1 | S1-08 | Test that breaks the GitHub call after the commit ends with a revert commit and a clear Slack message |
| S2-05 | App manifests: two GitHub Apps and one Slack app, created from links in the install guide | E6 | must | 0.75 | S0-05 | A new test organization is set up from the manifests alone |
| S2-06 | Install guide and Docker Compose example; health check endpoint | E6 | must | 1 | S2-05 | A second person (or a fresh virtual machine) follows the guide without extra help |
| S2-07 | Install at design partner 1 | E3 | must | 0.75 | S2-06, partner security review | First real change made |
| S2-08 | Install at design partner 2 | E3 | must | 0.75 | S2-06, partner security review | First real change made |
| S2-09 | Archive a repository | E3 | should | 0.5 | S1-09 | End-to-end test passes |
| S2-10 | Release v0.2.0 and sprint demo | E1 | must | 0.25 | – | Tag pushed; demo held |

**Planned:** 7.75 days. If a partner's security review is not finished by 14 Dec, install at the other partner first and move the second install into the buffer.

## 6. Buffer — Feedback (21 Dec 2026–1 Jan 2027)

Plan half the days; the rest is holiday.

| ID | Task | Epic | Est. | Done when |
| --- | --- | --- | --- | --- |
| B-01 | Fix problems reported in alpha use | E3 | 2 | Every bug reported before 18 Dec is closed or scheduled |
| B-02 | Two interviews (script in section 12) | E10 | 1 | Notes recorded |
| B-03 | Anything cut from Sprint 1 or 2 | – | 1 | – |
| B-04 | Remind design partners of the ten-change target for Gate B (8 Jan) | E10 | 0.1 | Message sent on 4 Jan at the latest |

## 7. Sprints 3 to 8

### Sprint 3 — Temporary access (4–15 Jan 2027)

**Goal:** a temporary grant goes through request, approval, grant and removal, and is removed on time even across a restart. Gate B on 8 Jan, decision rule on 15 Jan.

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S3-01 | Temporary access form: repository, role, duration, reason | E4 | must | 0.75 | Form refuses durations and roles outside policy |
| S3-02 | Grant: ledger entry, safe-settings entry, apply | E4 | must | 1.25 | Grant appears in GitHub, ledger and safe-settings files in one flow |
| S3-03 | Scheduler for expiry | E4 | must | 1 | Grant removed within one minute of expiry |
| S3-04 | Sweeper on start and every five minutes | E4 | must | 0.75 | Bot stopped across an expiry removes the grant within five minutes of restart |
| S3-05 | Early revoke by requester or approver | E4 | must | 0.5 | Revoke removes access and updates both files |
| S3-06 | Emergency access with the policy cap and after-the-fact review request to approvers | E4 | should | 1 | Over-cap request refused; within-cap request granted at once and flagged |
| S3-07 | Gate B check (8 Jan): count real changes per partner | E10 | must | 0.1 | `docs/gates/B.md` written |
| S3-08 | Two interviews | E10 | must | 1 | Six interviews recorded in total |
| S3-09 | Decision rule (15 Jan) | E10 | must | 0.25 | `docs/gates/discovery.md` says Cloud first, Enterprise first, or stop after 1.0 |
| S3-10 | safe-settings sync test during a live grant | E4 | must | 0.5 | Grant survives a forced sync |

**Planned:** 7.1 days.

### Sprint 4 — Hardening (18–29 Jan 2027)

**Goal:** M2. Restart-safe, Helm chart, threat model published.

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S4-01 | Restart and failure test suite (section 11) | E4 | must | 1.5 | All listed cases pass in CI |
| S4-02 | Rate-limit handling: back off on secondary limits, queue rather than fail | E2 | must | 1 | Test with an artificially low limit completes all jobs |
| S4-03 | Reconciler: detect access changed by hand and report it in Slack daily | E2 | should | 1.5 | A collaborator added by hand is reported within a day |
| S4-04 | safe-settings compatibility test suite | E2 | must | 1 | Runs in CI against a pinned safe-settings version |
| S4-05 | Backup sweeper as a GitHub Actions workflow template | E6 | should | 1 | Workflow removes an expired entry from safe-settings files with the bot stopped |
| S4-06 | Helm chart with a persistent volume and one replica | E6 | must | 1 | Installs on a local Kubernetes cluster and passes the health check |
| S4-07 | Threat model final version, published in the documentation | E7 | must | 1 | Every risk has a mitigation or an accepted reason |
| S4-08 | Release v0.4.0 and demo (M2) | E1 | must | 0.25 | Tag pushed |

**Planned:** 8.25 days. If behind, cut S4-03 to detection only and report in the log, then S4-05.

### Sprint 5 — Public launch (1–12 Feb 2027)

**Goal:** M3. Release 1.0, documented and announced.

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S5-01 | Documentation site: install, configuration reference, policy reference, upgrade notes | E8 | must | 2 | Published from the repository |
| S5-02 | Quick start that reaches a first change in under an hour | E8 | must | 0.5 | Timed by someone who has not seen it |
| S5-03 | Demo video, three minutes | E8 | must | 1 | Published and linked from the README |
| S5-04 | Comparison page: safe-settings and enterprise tools | E8 | should | 0.5 | Published; facts checked against each tool's own documentation |
| S5-05 | Opt-in install registration in exchange for security-advisory emails | E8 | must | 1 | Form live; registration recorded |
| S5-06 | Release 1.0: changelog, upgrade notes, signed images | E8 | must | 0.75 | Tag `v1.0.0` |
| S5-07 | Launch posts: safe-settings community, access-request discussions, two platform-engineering communities | E8 | must | 1 | Posts live; replies answered within a day |
| S5-08 | Time held for launch-week issues | – | must | 1.25 | – |

**Planned:** 8 days.

### Sprint 6 — Cloud, part 1 (15–26 Feb 2027)

If the decision rule chose Enterprise first, replace Sprints 6 to 8 with E11 and write that plan in the buffer week after 15 Jan.

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S6-01 | `ee/` folder and its licence; CI check that Apache 2.0 code does not import from `ee/` | E9 | must | 0.5 | Check fails on a test import |
| S6-02 | Agent protocol over the network (section 10): outbound connection, agent token, heartbeat, job acknowledgement | E9 | must | 2 | Agent in one network runs jobs from a control plane in another |
| S6-03 | Hosted control plane, staging and production, on the platform chosen in the Cloud hosting design record (open-source stack, managed PostgreSQL in production) | E9 | must | 1.5 | Both environments deploy from CI; restore from backup tested; Slack tokens encrypted at rest |
| S6-04 | PostgreSQL with each customer's rows separated and every query scoped to one customer | E9 | must | 1.5 | Test proves one customer cannot read another's requests |
| S6-05 | Public Slack app over HTTPS with install by OAuth | E9 | must | 1.5 | A second Slack workspace installs it by clicking a link |
| S6-06 | Forged-job test: a job outside policy inserted straight into the queue is refused by the agent | E9 | must | 0.5 | Test in CI |

**Planned:** 7.5 days.

### Sprint 7 — Cloud, part 2 (1–12 Mar 2027)

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S7-01 | Sign-up: create account, add Slack, issue agent token, show agent install command | E9 | must | 1.5 | A new customer reaches a running agent without help |
| S7-02 | Stripe billing: Team monthly and annual, founding coupon ($175 for 12 months, first 20), member-count limit | E9 | must | 1.5 | Test payment unlocks the account; cancellation locks it at period end |
| S7-03 | Agent health monitor and alerts: missing heartbeat for five minutes, urgent if a grant expires in the next hour | E9 | must | 1 | Stopping a test agent sends both alerts |
| S7-04 | Per-repository approvers | E5 | should | 1 | Policy names a different approver for one repository and it is used |
| S7-05 | Audit export, CSV and JSON by date range | E9 | should | 1 | Export matches the git history for the range |
| S7-06 | Legal drafts: terms of service, privacy policy, data processing agreement, list of subprocessors | E9 | must | 1 | Drafts written from reputable templates; sent for a legal review |

**Planned:** 7 days. If behind, S7-04 and then S7-05 move after M4.

### Sprint 8 — Cloud launch (15–26 Mar 2027)

| ID | Task | Epic | Pri. | Est. | Done when |
| --- | --- | --- | --- | --- | --- |
| S8-01 | Legal documents final and published | E9 | must | 0.5 | Linked from sign-up |
| S8-02 | Security page: credential model, what data Cloud holds, where, for how long | E7 | must | 0.5 | Published |
| S8-03 | Monitoring, error alerts, daily database backups with a tested restore, on-call runbook | E9 | must | 1.5 | Restore tested once; runbook covers outage, data leak, lost agent token |
| S8-04 | Onboard three to five founding customers by hand, from launch replies and the registration list | E9 | must | 2 | Each has made a first change |
| S8-05 | Fixes from onboarding | E9 | must | 2 | – |
| S8-06 | Cloud launch post and update to the README (M4) | E8 | must | 0.5 | Published 26 Mar |

**Planned:** 7 days.

### After M4 (29 Mar–28 May 2027)

- Half of each week on selling: follow up every registration and every launch reply; aim for 15 conversations before 28 May.
- Gate C on 9 Apr, Gate D on 28 May, each written up in `docs/gates/`.
- Build only what paying or near-paying customers ask for, in the order in section 6 of the roadmap.
- Start SOC 2 preparation after the fifth paying Cloud customer.

## 8. Spike specifications

Each spike ends with a short report in `docs/spikes/` giving the question, what was tried, the answer, and what it changes.

### S1 — Slack Socket Mode (half a day)

- **Questions:** Does a Socket Mode app receive slash commands, modal submissions and button clicks with no public address? Does it reconnect by itself after a network drop? Can the app be created from a manifest?
- **Method:** smallest Bolt app in the test workspace; one slash command, one modal, one button; cut the network for 60 seconds.
- **Pass:** all three event types arrive; reconnection happens without a restart; manifest works.

### S2 — GitHub permissions and policy branch protection (one day)

- **Questions:**
  1. What is the smallest set of permissions for each v1 action (create repository, team membership, repository access, archive)?
  2. Can the access-changing app work without `contents: write`?
  3. What can each permission do indirectly (for example, can repository administration add a person who can then push code)?
  4. With the settings-writer app installed on the policy repository, are its pushes and merges to the protected branch rejected when it is not on the bypass list?
  5. Same test on GitHub Free with a public policy repository.
- **Method:** two test apps on the Free and Team test organizations; try each action with permissions removed one by one; try push and merge to the protected branch.
- **Pass:** a permission table for design record 3; push and merge both rejected.
- **Output also feeds:** the one-page permissions summary (S0-08).

### S3 — safe-settings compatibility (one day)

- **Questions:**
  1. Does safe-settings ignore our folders (`repogate/ledger/`) in the settings repository?
  2. Does it revert a collaborator or team change the bot made and also committed to the safe-settings files?
  3. Does it remove a temporary grant written only to our ledger? (Expected: yes.)
  4. Does it keep a temporary grant written into its own files, and remove it when the entry is deleted?
  5. Does committing before applying cause a race where safe-settings applies first? Is that harmful?
- **Method:** install safe-settings in the Team test organization; run each case; force a full sync after each.
- **Pass:** questions 1, 2 and 4 behave as needed; question 5 is harmless or has a workaround.

## 9. Design records

Each record is one to two pages in `docs/decisions/NNNN-title.md` with: context, options considered, decision, consequences, and how we would know it was wrong.

| No. | Title | Sprint | Must answer |
| --- | --- | --- | --- |
| 1 | Control plane and agent | 0 | What runs where; the job format; how the agent authenticates; how the agent checks policy without trusting the control plane; delivery guarantees (at least once, with idempotency keys) |
| 2 | Commit then apply | 0 | Order of steps; what happens on failure at each step; how temporary grants appear in safe-settings files; how the backup sweeper works for safe-settings users |
| 3 | GitHub Apps | 0 | One app or two; the permission table from S2; what each permission allows indirectly; how the policy branch is protected; the fallback third app |
| 4 | Chat adapter interface | 0 | The operations every adapter implements; how identities map from chat user to GitHub user; Socket Mode for self-hosted, HTTPS for Cloud |
| 5 | Storage | 1 | SQLite for self-hosted (single replica, persistent volume); PostgreSQL for Cloud; what is stored where; what is lost if the volume is lost (pending requests only) |
| 6 | File formats | 1 | Settings layout (safe-settings); ledger format; policy format and version number; how formats are upgraded |
| 7 | Licensing | 1 | What goes in `ee/`; which licence (open question 3 in the roadmap); how the offline key is signed and checked; how CI keeps the boundary clean |

## 10. Technical design to start from

These are proposals to confirm in the design records, not final decisions.

### Stack

- **Language:** TypeScript on the current Node.js LTS. Reasons: Slack's Bolt library supports both Socket Mode and HTTPS; Octokit has mature retry and rate-limit plugins; safe-settings is also Node, so its users can read and contribute to the code. Go is the alternative if a single small binary for the agent turns out to matter more.
- **Libraries:** Bolt for Slack; Octokit with retry and throttling plugins; a schema validator for policy and ledger files; SQLite for self-hosted; PostgreSQL for Cloud; Vitest for tests.
- **Packaging:** one container image with two modes, `all-in-one` (self-hosted) and `agent` (Cloud). The Cloud control plane is the same code with `ee/` enabled.

### Repository layout

```
src/
  core/          request flow, approval flow, job model
  policy/        policy schema, parser, evaluator (used by both parts)
  agent/         executor, recorder, scheduler, sweeper, reconciler
  control-plane/ queue, store, health monitor
  adapters/
    chat/        adapter interface
    slack/       Slack adapter
ee/              Cloud-only and paid code, separate licence
deploy/          Dockerfile, Helm chart, Docker Compose
docs/            decisions, spikes, gates, discovery, threat model
```

### Policy file (policy repository, default branch)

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
  - action: temporary_access
    who: { github_team: engineering }
    repositories: "*"
    roles: [maintain, admin]
    max_duration: 2h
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

Rules the evaluator always applies: the requester can never approve their own request; anything not matched by a rule is refused; refusals name the rule that would be needed.

### Ledger entry (settings repository, `repogate/ledger/2027/01/<id>.yaml`)

```yaml
id: tg_01HZX3
repository: payments-api
person: alice
role: write
reason: "Fix for incident 412"
requested_by: alice
approved_by: bob
granted_at: 2027-01-12T09:14:00Z
expires_at: 2027-01-12T17:14:00Z
status: active        # active | expired | revoked
removed_at: null
```

### Job (control plane to agent)

| Field | Purpose |
| --- | --- |
| `id` and `idempotency_key` | Running a job twice has the same effect as once |
| `type` and `params` | The action and its inputs |
| `requester`, `approver`, `approved_at` | Checked by the agent against its own reading of policy |
| `policy_commit_seen` | The policy version the control plane used; the agent logs a mismatch but always uses its own reading |
| `created_at`, `not_after` | The agent refuses jobs older than 15 minutes |

### Agent protocol (Cloud)

- The agent opens an outbound HTTPS connection to the control plane and long-polls for jobs. No inbound connection is ever needed.
- It authenticates with an agent token issued at sign-up, shown once, stored by the customer as a secret, and rotatable from Slack.
- Heartbeat every 30 seconds. The health monitor alerts after five minutes without one.
- The agent acknowledges each job with the result and the commit SHA; the control plane retries delivery until acknowledged.

### What Cloud stores

Requests and decisions, chat user IDs and display names, GitHub logins, repository and team names, the policy file, job results with commit SHAs. Not code, not credentials, not file contents other than the policy file. Kept while the account is active and deleted 30 days after cancellation.

## 11. Test plan

| Area | Tests | Sprint |
| --- | --- | --- |
| Policy | Allowed, refused with reason, self-approval refused, over-cap emergency refused, unknown action refused | 1 |
| Recorder | Write outside allowed paths refused; commit message format | 1 |
| Commit then apply | Failure after commit is retried then reverted; failure before commit leaves nothing | 2 |
| Restart | Bot stopped across an expiry: removed within five minutes of restart; bot stopped mid-job: job finished or reverted after restart; database volume lost: no active grant is forgotten (ledger in git) | 3–4 |
| safe-settings | Our folders ignored; bot changes not reverted; temporary grant survives a sync; removed grant stays removed | 3–4 |
| Rate limits | Artificially low limit; all jobs complete | 4 |
| Cloud isolation | One customer cannot read another's data | 6 |
| Forged job | Job outside policy inserted into the queue is refused by the agent | 6 |
| Health monitor | Stopped agent triggers both alerts | 7 |
| Billing | Payment unlocks; cancellation locks at period end; founding coupon limited to 20 | 7 |

Integration tests run against the two test organizations on a schedule, not on every pull request, to stay within GitHub's rate limits.

## 12. Customer discovery

**Who to approach.** People outside your immediate circle: platform and DevOps engineers in the safe-settings community, people who asked for temporary access in GitHub's community discussions, and members of platform-engineering communities. Aim for a mix of company sizes, at least one with a strict security team.

**Interview script (30 minutes)**
1. How do people get access to repositories today? Walk me through the last time.
2. How many access or settings changes happen in a month? Who does them?
3. Does anyone have standing access they should not? Has an auditor asked about it?
4. What have you tried? Why did it stop?
5. (Show a 2-minute demo or the flow in the roadmap.) What would stop you installing this?
6. What would your security team say about a self-hosted bot with administrator rights?
7. And about a hosted service, if GitHub credentials never left your network?
8. What would you pay for, and how much a year? Which part matters most?
9. Would you rather pay a fixed monthly price, or per request with a monthly cap?
10. If you ran the free version yourself, would you pay for support (response times, early security notices)? About how much a year?
11. Would you need it to run in your own cloud account or region? Would an auditor ask for access-review reports from it?
12. Who else should I talk to?

**Recording.** One file per interview in `docs/discovery/` with the answers, a quote for each pain point, the price named, and the answers to questions 6 and 7 as yes, no or depends, and the answers to questions 9 to 11 (pricing shape, support, own cloud) for roadmap open question 7.

**Decision rule.** Applied on 15 Jan as written in section 2 of the roadmap.

## 13. Design-partner agreement

Message to send (P-01), to adapt:

> Thanks again for talking with me about GitHub access. I'm building the tool we discussed, open source, and would like you to be one of two design partners. What it involves: an install in your organization in mid-December, trying it on real changes (the goal is ten by 8 January), a 30-minute demo and feedback call every two weeks, and your security team reviewing a one-page permissions summary in November. In return: free use for life, and your top requests come first. Could we talk on Monday 16 November for 30 minutes? Please bring the five GitHub changes your team makes most often.

Terms to confirm on the call:
- Free for life on Community or Cloud Team.
- Install in mid-December after their security review.
- Ten real changes by 8 January.
- Fortnightly 30-minute feedback call.
- Permission to quote them anonymously; named only with their consent.

## 14. Launch checklist (Sprint 5)

- README with a one-paragraph description, a screenshot and the quick start.
- Documentation site live; every configuration option documented.
- Signed `v1.0.0` images; Helm chart published.
- Threat model and security policy linked from the README.
- Demo video linked.
- Registration form live.
- Posts written in advance; each says what it does, what it does not do yet, and asks for feedback.
- Two days kept free after posting to answer replies and fix urgent issues.
- Community Support plan page live (what it includes, price from interview answers, how to buy) and a one-page support agreement.

## 15. Board setup commands (S1-11)

Replace `ORG/REPO` with the real repository.

```bash
# Labels
for n in $(seq 1 11); do gh label create "epic:E$n" --repo ORG/REPO --color 5319e7; done
for t in feature bug spike docs; do gh label create "type:$t" --repo ORG/REPO --color 1d76db; done
for p in must should could; do gh label create "priority:$p" --repo ORG/REPO --color d93f0b; done
for a in agent control-plane cloud; do gh label create "area:$a" --repo ORG/REPO --color 0e8a16; done
for t in team business enterprise; do gh label create "tier:$t" --repo ORG/REPO --color fbca04; done

# Milestones
gh api repos/ORG/REPO/milestones -f title="M0 Foundations"  -f due_on="2026-11-20T23:59:59Z"
gh api repos/ORG/REPO/milestones -f title="M1 Alpha"        -f due_on="2026-12-18T23:59:59Z"
gh api repos/ORG/REPO/milestones -f title="M2 Beta"         -f due_on="2027-01-29T23:59:59Z"
gh api repos/ORG/REPO/milestones -f title="M3 Public 1.0"   -f due_on="2027-02-12T23:59:59Z"
gh api repos/ORG/REPO/milestones -f title="M4 Cloud Team"   -f due_on="2027-03-26T23:59:59Z"
```

The project board, its columns and the two-week iteration field are set up in the GitHub web interface: create a project, choose the board layout, add a field of type Iteration with a two-week length starting 16 Nov 2026 (the first iteration shortened to one week).

## 16. Capacity summary

| Sprint | Days available | Planned | Margin | Note |
| --- | --- | --- | --- | --- |
| 0 | 4.5 | 4.8 | −0.3 | S0-10 can move |
| 1 | 8 | 9.25 | −1.25 | Over: S1-12 to the buffer, S1-11 by hand |
| 2 | 8 | 7.75 | 0.25 | Depends on partners' security reviews |
| Buffer | 4 | 4.1 | – | Holiday period |
| 3 | 8 | 7.1 | 0.9 | |
| 4 | 8 | 8.25 | −0.25 | S4-03 reduced if needed |
| 5 | 8 | 8 | 0 | Includes 1.25 days held for launch week |
| 6 | 8 | 7.5 | 0.5 | |
| 7 | 8 | 7 | 1 | |
| 8 | 8 | 7 | 1 | |

Sprints 0 and 1 are the tightest. The first real test of the estimates is the Sprint 1 demo on 4 December; if it shows the estimates were low by more than a quarter, re-plan Sprints 2 to 8 then rather than at the alpha.
