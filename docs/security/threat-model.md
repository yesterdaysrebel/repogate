# RepoGate threat model (draft)

*Draft for design partners' security reviewers, 18 November 2026 (updated with the first review's decisions). Covers the self-hosted edition as built at the end of Sprint 1, plus what is planned before the alpha (14–18 December). Cloud is summarised in the last section and covered in detail before Sprint 8. The final version is published in Sprint 4.*

**How to read the mitigation column:** ✅ **built** (in the code at the end of Sprint 1, with tests); 🗓 **planned** (with the task that delivers it); ⚠ **open** (no mitigation yet; we want your view).

## 1. What RepoGate does

People ask in Slack for a GitHub change (Sprint 1: create a repository; later: team membership, repository access, temporary access, archive). The request is checked against a policy file, approved if the policy requires it, recorded as a commit in a settings repository, and then applied through the organization's own GitHub Apps. Temporary access is removed automatically.

The self-hosted edition is one container in your network. It makes only outbound connections: to GitHub's API and to Slack (Socket Mode WebSocket). It sends nothing to us.

## 2. Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| **Access app private key** | Your secret store, mounted into the container | Can change access across the organization. **Through the Members permission it can make any member an organization owner** (tested in spike S2). Treat it as equivalent to an owner account. |
| **Settings app private key** | Your secret store | Can write files in the settings and policy repositories (Contents). Cannot change access or approve pull requests. |
| **Slack bot and app-level tokens** | Your secret store | Can read and post messages as RepoGate and open its forms. Cannot change GitHub. |
| **Policy file** | Policy repository, on a protected branch | Decides who may ask for what and who approves. |
| **Settings repository** | Your GitHub organization | safe-settings files plus RepoGate's ledger and audit entries: the record of every change. |
| **Chat-to-GitHub links** | RepoGate's store (in memory until Sprint 2) | Map a Slack user to a GitHub login. Policy decisions use the GitHub login. |

## 3. Actors and trust boundaries

```
 Slack users ──(Slack)──▶ ┌──────────────── your network ────────────────┐
  requester               │  RepoGate container                          │
  approver                │   control plane ──job queue──▶ agent          │──▶ GitHub API
                          │   (chat, forms,                (keys, policy  │    (access app,
 Admin ──▶ secret store ─▶│    first policy check)          re-check,     │     settings app)
                          │                                 commit, apply)│
                          └───────────────────────────────────────────────┘
 Policy owners ──reviewed PR──▶ policy repository (protected branch) ◀── read by the agent
```

| Actor | Trusted for | Not trusted for |
| --- | --- | --- |
| Requester | Saying what they want | Anything the policy does not allow |
| Approver | Decisions on requests their approver group covers | Their own requests |
| Policy owners (code owners of the policy repository) | Changing the policy, by reviewed pull request | Changing it alone |
| Admin (runs the container) | The keys and the host | — (they can do anything the keys can) |
| Slack | Delivering events and identifying users | Deciding anything: policy uses GitHub identity |
| GitHub | Identity, team membership, branch rules, commit signing | — |
| RepoGate's own control plane | Showing forms and sending jobs | **Decisions**: the agent re-checks every job |

**Trust boundaries:** Slack ↔ RepoGate; RepoGate ↔ GitHub; the control plane ↔ the agent (one process today; a network boundary in Cloud); the policy repository's protected branch.

## 4. Threats and mitigations

### T1. The host or container running RepoGate is compromised

An attacker with the keys can call GitHub directly, ignoring the policy. With the access app's key they can **promote someone to organization owner** and take over the organization.

| Mitigation | Status |
| --- | --- |
| The access app has no Contents permission: it cannot change code. The settings app cannot change access. | ✅ (spike S2, record 0003) |
| The agent never makes organization-role changes, even if asked. | ✅ (S1-07) |
| Secrets are never written to logs: redaction of token and key fields; Slack's raw payloads are never logged. | ✅ (tested) |
| Run as a non-root user, image signed with cosign, SBOM attached, base image pinned. | ✅ (S1-02) |
| Keep the keys in a secret manager, restrict who can read them and who can exec into the container, and alert on new organization owners. | Your controls (install guide, 🗓 S2-06) |
| A supported mode **without the Members permission** (no team changes through RepoGate), which removes the owner-promotion path. | 🗓 S2-05, S2-06 (#31, #32) |

**Plainly: RepoGate's policy checks protect against misuse *through* RepoGate, not against theft of its keys.** Whoever holds the access app's key can do what an organization owner can.

### T2. A forged, tampered or replayed job

Someone injects a job the policy does not allow, or replays an old approved job.

| Mitigation | Status |
| --- | --- |
| The agent re-checks every job against **its own reading** of the policy, looks up team membership itself, and checks the approver is in the right group and is not the requester. | ✅ (S1-06, S1-09; tested with a job the control plane allowed and the agent refused) |
| Jobs expire 15 minutes after creation. | ✅ |
| A repeated job has no second effect: results are kept by idempotency key (in memory until Sprint 2), every operation checks GitHub's state first, and the recorder finds the earlier commit, so even after a restart a replay changes nothing. | ✅ (S1-07, S1-08) |
| Refused jobs are logged as warnings with requester, approver and policy commit. | ✅ |
| In the self-hosted edition both parts run in one process, so this check matters most for Cloud, where the control plane is ours and separate. | Note |

### T3. The policy is tampered with

| Mitigation | Status |
| --- | --- |
| The policy is read only from a **branch named in configuration**, never "the default branch" (spike S2 showed an app with Administration could move the default branch). | ✅ |
| The agent **refuses to start** if that branch has no active rule requiring a pull request, unless an explicit override is set (which logs a warning). | ✅ (S1-06) |
| Neither app can push or merge to the protected branch: tested, push rejected (409), merge rejected (405), on GitHub Team and Free. | ✅ (spike S2) |
| Neither app has Pull requests permission, so no bot approval can satisfy the review rule (spike S2 found an app's approval counted). | ✅ (record 0003) |
| Require code-owner review on the policy branch, with a `CODEOWNERS` file naming your approving team. | 🗓 install guide (S2-06) |
| Install the access app on **selected repositories**, excluding the policy and settings repositories, so it cannot edit their rulesets; the agent refuses to start if it can reach the policy repository. | Tested in spike S2; start-up check 🗓 S2-06 |
| An invalid policy version is rejected with line numbers and the last valid policy stays in force. | ✅ |
| On GitHub Free, rulesets only work on public repositories, so the policy repository must be public (it holds rules, not secrets). On GitHub Team and above it can be private. Both are supported. | Documented; install guide 🗓 S2-06 |

### T4. A Slack account is hijacked

An attacker controlling someone's Slack account can make requests as them, and approve requests if they are an approver.

| Mitigation | Status |
| --- | --- |
| Decisions use the **GitHub** login linked to the Slack user, through GitHub's device flow (the user proves the GitHub account; no email matching). | ✅ (S1-05) |
| Nobody can approve their own request, checked in both the control plane and the agent. | ✅ |
| Approvers must be in the policy's approver group, checked against GitHub at the time of the decision. | ✅ |
| Every request and approval is a commit naming both people, so misuse is visible afterwards. | ✅ |
| Enforce SSO and two-factor authentication in Slack. | Your controls |
| **A hijacked approver's Slack account could approve other people's requests.** Decided: for high-risk approvals (admin, maintain) the approver re-confirms with GitHub at the time of approval, and the approval is refused if the GitHub login does not match the linked one. | 🗓 S2-03 (#29) |

### T5. Spoofed Slack events

| Mitigation | Status |
| --- | --- |
| Socket Mode: events arrive over a WebSocket RepoGate opens with its app-level token; there is no public endpoint to send forged events to. | ✅ |
| User-supplied text (reasons, names) is escaped before being shown, so it cannot mention `@channel` or hide links. | ✅ |
| Cloud uses HTTPS events, verified with Slack's signing secret. | 🗓 S6-05 |

### T6. The ledger or settings repository is tampered with

Anyone with write access to the settings repository can edit safe-settings files or RepoGate's ledger, for example to give themselves access or extend a grant.

| Mitigation | Status |
| --- | --- |
| RepoGate writes only `.github/repos/<repo>.yml` and `repogate/ledger|audit/`; everything else is refused before anything is written. | ✅ (S1-08) |
| RepoGate's commits are made through the API by its app, so GitHub signs them; people's commits are distinguishable. | ✅ (verified in the integration test) |
| Limit write access to the settings repository to administrators. (It cannot require pull requests, because RepoGate commits directly: record 0002.) The agent warns at start, and in `/healthz`, if anyone beyond administrators can write to it. | Your controls; warning 🗓 S2-06 (#32) |
| The reconciler reports access that differs from the record, and changes to `repogate/` paths not made by RepoGate's app. | 🗓 S4-03 |
| **A person with write access who edits a safe-settings file is applied by safe-settings, outside RepoGate.** That is how safe-settings works; RepoGate can report it but not prevent it. | ⚠ Open: report-only |

### T7. Conflicts with safe-settings

| Mitigation | Status |
| --- | --- |
| Every grant is written to safe-settings' files before it is applied, so safe-settings keeps it; safe-settings removes API-only grants within seconds (spike S3), which is why RepoGate never reports success for a change it could not record. | ✅ |
| The owning team of a new repository is written into its safe-settings file. | ✅ |
| safe-settings silently skips **team** removals unless its app can read organization roles (spike S3), so RepoGate's expiry always removes access through the API as well. | 🗓 S3-03, S3-04 |
| No harmful race between RepoGate's commit and safe-settings' sync (5 tries, same end state). | ✅ (spike S3) |

### T8. What Administration permission allows indirectly

The access app needs repository Administration to create repositories and manage access. With it, an app can also delete repositories, add any person as a repository admin, edit rulesets and change default branches **on the repositories it is installed on**.

| Mitigation | Status |
| --- | --- |
| The agent only performs the operations listed in its code; there is no operation for deleting repositories (except in tests), changing rulesets or default branches. | ✅ |
| The agent refuses any job naming the policy or settings repository. | ✅ |
| Installed on selected repositories, excluding the policy and settings repositories. | 🗓 S2-06 install guide |

### T9. Access is not removed on time

| Mitigation | Status |
| --- | --- |
| The agent's scheduler removes access at expiry; a sweeper on start and every 5 minutes removes anything overdue. | 🗓 S3-03, S3-04 |
| A backup sweeper as a GitHub Actions workflow, for long agent outages. | 🗓 S4-05 |
| `/healthz` reports the Slack connection and policy state, for your monitoring. | ✅ |

### T10. Supply chain

| Mitigation | Status |
| --- | --- |
| Release images signed with cosign (keyless), with SBOM and provenance; `cosign verify` documented and tested. | ✅ (S1-02) |
| Every GitHub Action pinned to a commit; Dependabot weekly; every contribution signed off (DCO). | ✅ |

## 5. What RepoGate stores and sends

- **Sends to us:** nothing, in the self-hosted edition.
- **Stores:** pending requests, chat-to-GitHub links, and job results by idempotency key. Today these are in memory; from Sprint 2 they are in a SQLite file, with job results kept for 30 days (🗓 record 0005). Never keys or tokens. Losing the store loses no grant records (they are in git); people re-link (record 0005).
- **Logs:** JSON, with token and key fields redacted; no raw Slack payloads.

## 6. Cloud, in brief

In Cloud, we run the control plane and you run the agent. Your GitHub keys stay in your network; the agent connects outward only and re-checks every job against the policy it reads from your protected branch (T2), so a breach of our service cannot make your agent do anything your policy forbids. Our service would hold your Slack tokens and request history; they will be encrypted at rest and separated per customer by the database's row-level security (🗓 S6-04, #110). A full Cloud threat model comes before Sprint 8.

## 7. Decisions from the first review (18 November)

| Question | Answer | Result |
| --- | --- | --- |
| T4: how should high-risk approvals be confirmed? | Re-confirm with GitHub | Planned in S2-03 |
| T1: run without the Members permission? | Yes | Supported mode, S2-05/S2-06 |
| T6: who can access the settings repository? | Every organization member (read: repositories are public); no settings repository exists yet | Restrict write to administrators; RepoGate warns otherwise; **the settings repository must be private**, and the agent refuses to start if it is public (S2-06) |
| T3: public policy repository on Free, or GitHub Team? | Both needed | Both supported and documented |
| Anything else before the alpha? | Nothing | — |

## 8. Questions for reviewers

1. **T4:** for high-risk approvals (admin, maintain), would you want approvers to re-confirm with GitHub each time, or is Slack SSO with two-factor enough?
2. **T1:** would you run RepoGate **without** the Members permission (no team changes through RepoGate) to remove the owner-promotion path?
3. **T6:** who has write access to your settings repository today? Is report-only detection of out-of-band changes acceptable?
4. **T3:** is a public policy repository acceptable on GitHub Free, or would you need GitHub Team?
5. What else would your review need before installing the alpha on 14–18 December?
