# RepoGate Roadmap

14 November 2026 · Draft v2.1 for review · RepoGate is a working name

Changes from v1: the product is now sold three ways (free Community, hosted Cloud, self-hosted Enterprise), built on a split between a control plane and an agent the customer runs. Review findings on safe-settings, gates, threat-model timing, licensing, launch channels, pricing and fail-safe behaviour are folded in.

Changes in v2.2 (18 Nov 2026): more ways to pay without closing the code: a capped pay-as-you-go Cloud Starter plan, a support plan for Community, Enterprise managed in the customer's own cloud, and fixed-price services; compliance evidence (access-review reports for auditors) named as a paid feature; Cloud hosted on an open-source stack. New prices are marked to test in interviews.

Changes in v2.1: the agent checks every job against the customer's policy itself; the policy file moves to its own repository whose protected branch the bot cannot change; emergency access is capped by policy; the `ee/` folder starts in Sprint 6; Cloud legal documents and a Cloud scope-cut order are added.

## 1. Product definition

**One sentence.** RepoGate lets engineers ask for GitHub changes and temporary access from their team's chat app, applies them through the organization's own GitHub App, records every change in git, and removes temporary access automatically.

**Who can use it.** Any organization on GitHub. It is a general product, not a tool for one company.

**Ways to buy, one product.** The code stays public and self-hosting stays free. People pay for what an organization needs on top: proof for auditors, control over approvals, someone accountable, or not running it at all.

| Offer | For | Price | Delivery |
| --- | --- | --- | --- |
| Community | Small teams, evaluation, word of mouth | Free | Open source (Apache 2.0), fully self-hosted |
| Community Support (from launch) | Teams self-hosting the free version | About $3,000 a year *(to test)* | Response times, early security notices, upgrade help; no code changes |
| Cloud Starter | Small teams trying Cloud | Free up to 25 requests a month, then about $3 a request, **capped at the Team price** *(to test)* | As Cloud Team |
| Cloud | Most paying customers | Team $250/mo, Business $600/mo | We host the control plane; the customer runs a small agent |
| Enterprise | Strict security and regulated organizations | Annual contract, from about $15,000 a year | Self-hosted, paid features unlocked by a licence key |
| Enterprise, managed in your cloud (by demand) | Organizations whose data must stay in their own account or country | From about $25,000 a year *(to test)* | Runs in the customer's cloud account; we operate it |
| Services | Anyone, especially before an audit | Fixed-price packages *(to test)* | Policy set-up, migration from manual access, compliance evidence set-up |

**The split that makes this work.** RepoGate has two parts:

- **Control plane:** chat, forms, policy, approvals, audit. In Community and Enterprise the customer runs it; in Cloud we run it.
- **Agent:** holds the GitHub App's private key, makes every GitHub change, commits to the settings repository, and removes expired access. The customer always runs it. It only makes outbound connections.

GitHub credentials never leave the customer's network in any offer. The agent checks every job again against the policy file it reads from the protected branch of the customer's own policy repository, which only reviewed changes can reach and the bot cannot change, and refuses anything the policy does not allow. If our Cloud is breached, an attacker cannot do anything the customer's policy file does not allow, and everything it does is committed to the customer's git, where the control plane cannot hide it.

**Where it runs.** The agent and the self-hosted control plane run anywhere a container runs: Kubernetes, a single virtual machine, any cloud. They need outbound access to GitHub, the chat service, and (Cloud only) our control plane.

**Which chat apps.** The core is chat-neutral. Each chat app connects through a small adapter. Slack is first because both interviewees use it; Microsoft Teams and others follow by demand, and outside contributors can add their own.

**Problem.**
- Changing organization settings today means opening a pull request against a settings repository, or asking an administrator by hand.
- In many organizations everyone has standing access to every repository, because granting access case by case is too slow.
- Enterprise tools that fix this start in the tens of thousands of dollars a year and are sold through a sales process.

**Who it is for.**

| Role | What they want |
| --- | --- |
| Platform or DevOps lead (installs it, and is the buyer) | Fewer manual access requests, least-privilege access, a history an auditor accepts |
| Engineer (requester) | Access or a new repository in minutes, without leaving chat |
| Approver | A one-click decision with enough context to make it |
| Auditor or security lead | Who had what access, when, why, and who approved it |

**Principles.**
1. Customer-owned credentials: the GitHub App and its key belong to the customer and stay in their network, in every offer.
2. Chat-neutral: nothing in the core depends on one chat app; adapters are free and open source.
3. No calling home from self-hosted: Community and Enterprise send nothing to us unless the customer opts in. Cloud sends our control plane what it needs to show forms and check policy: requests, approvals, the policy file, and the names of repositories, teams and members. It never receives code, file contents outside the policy file, or credentials.
4. Git is the record: the settings repository always shows the current state and the history.
5. Least privilege: request only the GitHub permissions each feature needs, and say plainly what those permissions make possible.
6. Fail safe: expired access is removed by the agent on schedule, even when the control plane is down. If the agent itself is down, it removes everything overdue as soon as it restarts. While it is down, Cloud alerts the customer; self-hosted installs expose a health check for the customer's own monitoring and can run the optional backup sweeper.
7. Security fixes are always free, in every offer.

**Not in version 1.** Version 1 means the Community 1.0 release (M3); Cloud Team follows as the first paid release (M4). Not in either: chat adapters other than Slack (the adapter interface exists from Sprint 1), the Business and Enterprise tiers (they follow by demand after Cloud Team launches), a web dashboard, systems other than GitHub (cloud accounts, Kubernetes), GitLab or Bitbucket, managing deployment environments and secrets, usage telemetry in self-hosted offers.

## 2. Evidence and assumptions

**Evidence so far**
- Two platform engineers interviewed. Both: GitHub-only is enough. One wants chat-driven changes first; the other wants those and temporary access together. Prices named: $2,400 to $3,600 and $3,000 to $4,000 a year. Both asked for open source.
- Existing free tools do not cover it: safe-settings requires a pull request for every change; github-org-manager is described by a user as slow.
- Enterprise temporary-access vendors (Entitle, Opal, Sym and others) support GitHub but publish no self-serve price.
- The closest paid app for repository settings has 515 installs at $20 to $100 a month.

**What the evidence does not yet show.** Both interviewees will use it free as design partners, so none of the current evidence comes from someone who will pay. Nobody has yet asked for the paid features. Both points are tested below.

**Assumptions to test**

| Assumption | How it is tested | When |
| --- | --- | --- |
| More teams than these two have the problem | Four more interviews, outside the immediate circle | Sprints 0 to 3 (by 15 Jan) |
| Teams will pay for hosting and governance, not just use the free core | Every interview asks "what would you pay for?"; founding offer | Interviews by 15 Jan; offer from Sprint 8 |
| Security teams approve a hosted control plane when GitHub credentials stay local | Asked in every interview; tested at design-partner reviews | By 15 Jan |
| Slack can be used without exposing a public address (self-hosted) | Spike on Slack's Socket Mode | Sprint 0 |
| The GitHub permissions can be split so the app that changes access cannot write to code, and the bot cannot change the policy branch | Spike on a two-app design, including a push and a merge by the bot to the protected policy branch | Sprint 0 |
| A temporary grant survives a safe-settings sync, and safe-settings does not revert the bot's other changes | Spike against a real safe-settings install | Sprint 0 |

**Decision rule** (evaluated 15 Jan 2027 after six interviews)
- Continue if at least four of six confirm the problem and name a price of at least $2,000 a year.
- If at least three of six say their security team would approve a hosted control plane with local credentials, build Cloud next (the plan below). Otherwise build Enterprise next and move Cloud later.
- If fewer than four confirm the problem, stop after the public 1.0 release and reassess.

## 3. Scope and tiers

### Community (free, open source, Apache 2.0)

| Area | Capability |
| --- | --- |
| Chat-driven changes | Create a repository (name, visibility, template, owning team); add or remove a person from a team; give a team or person access to a repository; archive a repository |
| Temporary access | Request a role on a repository for a set time with a reason; one approver group; automatic removal at expiry; early revoke; emergency access that is granted at once and flagged, capped by policy (maximum role and duration; never admin unless the policy explicitly allows it) and enforced by the agent |
| Record in git | Every applied change committed to the settings repository; works with or without safe-settings; a ledger of temporary grants with requester, approver, reason and expiry |
| Policy | One policy file in its own policy repository. Its default branch requires review and the bot is not allowed to bypass that rule; the agent reads policy only from that branch, so the bot can never change the policy in force. It sets who may request what, maximum role and duration, who approves, and the emergency-access cap; nobody can approve their own request |
| Audit | Every request, decision, change and removal recorded as a git commit (tamper-evident) and viewable from Slack |
| Chat | Slack adapter using Socket Mode; a documented adapter interface |
| Operations | One container image (agent and local control plane); Helm chart; Docker Compose example; health checks; setup guide; ready-made GitHub App and Slack app manifests; optional backup sweeper as a scheduled GitHub Actions workflow |

The exact list of chat-driven changes is confirmed with the design partners in Sprint 0 by asking for the five changes they make most often.

Protecting a branch in a private repository needs GitHub Team or above. On GitHub Free, the policy repository must be public for its branch to be protected, which makes the access rules visible to anyone; otherwise the install guide states plainly that the policy file is not protected from the bot.

Roles are GitHub's standard repository roles (read, triage, write, maintain, admin). Custom repository roles require GitHub Enterprise Cloud and are supported where the customer has them.

### Cloud Team ($250 a month, up to 100 organization members)

Everything in Community, with the control plane hosted by us:
- One-click public Slack app; no Slack app to create, no public address to expose.
- Agent health alerts: the customer is told if their agent stops checking in, especially when grants are due to expire.
- Per-repository approvers.
- Audit export for auditors (CSV and JSON, by date range). A convenience, not the main reason to pay: the git history stays free and complete.
- Billing by card, monthly or annually (two months free for annual).

### Cloud Business ($600 a month, up to 500 members), after launch by demand

Multi-step and automatic approval rules; scheduled access-review reports; several GitHub organizations; single sign-on mapping; support with a one-business-day response.

### Enterprise (annual contract), after launch by demand

The Business features, self-hosted, unlocked by a signed key checked offline. Includes a support response time, security questionnaires answered, and paid installation help.

### Cloud Starter (pay as you go, capped), by demand after Cloud Team

Cloud Team's features for teams that use it rarely. The first 25 requests a month are free, then each request costs about $3, and the monthly bill never exceeds the Team price. A team that uses it a lot simply pays what Team costs. Per-request pricing is for getting started, not the main model: volumes are small (dozens of requests a month per organization), a meter discourages the requests that make access safer, and security and finance buyers prefer a predictable bill. Prices to test in interviews.

### Community Support (from the public launch)

For teams that self-host the free version and want someone accountable: a response time (two business days, one for security), security fixes announced to them before public disclosure, and help with upgrades. No code changes: it earns from the day Community is public. About $3,000 a year, to test.

### Enterprise, managed in your cloud (by demand)

Enterprise, running in the customer's own cloud account and region, operated by us through a deploy pipeline they can audit. For organizations whose data must not leave their account or country. Priced above Enterprise because it includes operations, from about $25,000 a year, to test.

### Services (fixed price)

Setting up the policy for an organization, moving from manual access to RepoGate, and setting up compliance evidence for an audit. Fixed-price packages so buyers can approve them without a long negotiation.

### Compliance evidence (Business and Enterprise)

Scheduled access-review reports: who had which access, approved by whom, and when it was removed, in the form SOC 2 and ISO 27001 auditors accept. Built from the git history RepoGate already writes, so it is mostly reporting. This is the feature regulated buyers ask about first.

**Why the line sits here.** What one team needs to run it is free. What a company needs to govern many teams, satisfy an auditor, or not run it at all is paid. The main reason to pay for Team is not running it; for Business and Enterprise it is the audit evidence and the approval controls.

**How we run Cloud.** On an open-source stack (Kubernetes, Argo CD, Prometheus and Grafana) to keep running costs to tens of dollars a month, with a managed PostgreSQL in production, where a lost database or a bad restore would hurt most. Three things are done properly from day one: backups with a tested restore, customers' Slack tokens encrypted at rest, and uptime alerts. A design record settles the platform before S6-03.

**Code licences.** Everything in the Community table is Apache 2.0. Cloud-only code (data separation per customer, sign-up, billing, health monitor) and every paid feature live in an `ee/` folder under a source-available licence (for example the Elastic License 2.0), so nobody can host a competing Cloud from our code or remove the Enterprise key check.

## 4. How it works

**Flow of one request**
1. The engineer runs a command in the chat app and fills a short form.
2. The control plane checks the policy file: is it allowed, and who approves?
3. The approver clicks approve or deny in chat.
4. The control plane queues the approved job. The agent fetches it over its outbound connection.
5. The agent checks the job again against the policy file it reads itself from the policy repository's protected branch, and refuses it if the policy does not allow it. This check does not trust the control plane.
6. The agent commits the change to the settings repository, then applies it to GitHub within seconds.
7. The bot confirms in chat. For temporary access the agent schedules removal locally.
8. At expiry the agent commits the removal, removes the access and reports back; the bot confirms in chat.

Committing before applying keeps git from ever lagging behind GitHub, and stops a customer's safe-settings install from reverting the change. Temporary grants are written into the safe-settings files as well as the ledger, and removed from both at expiry, unless the Sprint 0 spike shows another way they survive a sync.

**Components**

| Component | Runs in | Job |
| --- | --- | --- |
| Chat adapter interface | Control plane | The contract every chat app plugs into: receive a command, show a form, show approve and deny buttons, post a message |
| Slack adapter | Control plane | Socket Mode when self-hosted; a public HTTPS endpoint for the Cloud Slack app |
| Policy engine | Both | In the control plane: answers "allowed?" and "who approves?" for forms and approvals. In the agent: checks every job again before applying it, without trusting the control plane |
| Approval flow | Control plane | Tracks pending requests and decisions |
| Job queue | Control plane | Holds approved jobs until the agent confirms them |
| Executor | Agent | Calls GitHub; retries safely; respects rate limits |
| Recorder | Agent | Commits to the settings repository and the grant ledger; refuses to write anything outside its own file paths |
| Scheduler and sweeper | Agent | Removes access at expiry; on every start and on a timer, re-reads the ledger and removes anything overdue |
| Reconciler | Agent | Detects access that was changed by hand and reports it |
| Health monitor | Control plane (Cloud) | Alerts the customer when their agent stops checking in |
| Store | Both | Embedded database when self-hosted (single replica with a persistent volume); PostgreSQL with data separated per customer in Cloud |
| Licence check | Agent and control plane | Verifies the Enterprise key offline (added after launch, by demand) |

In Community and Enterprise, control plane and agent run in the same container. Cloud reuses the same code; it is not a rewrite.

**Design records** (each a short decision document in the repository)

Sprint 0, must have:
1. Control plane and agent split, the agent's outbound protocol, the agent's own policy check on every job, and reading policy only from the policy repository's protected branch.
2. Commit-then-apply order, failure handling, and how temporary grants coexist with safe-settings. For safe-settings users, the backup sweeper only removes expired entries from the safe-settings files and lets safe-settings remove the access, so it needs write access to the settings repository only, not an administrator key.
3. One GitHub App or two, including what each permission makes possible indirectly. GitHub App permissions apply to every repository an app is installed on, so the app that writes the settings repository is also installed on the policy repository, and protection of the policy branch with no bypass for the bot is what stops it changing policy. A third read-only app is the fallback if that proves insufficient.
4. The chat adapter interface, and Slack's connection modes (Socket Mode self-hosted, HTTPS for Cloud).

Sprint 1:

5. Storage: embedded database self-hosted, PostgreSQL in Cloud.
6. File formats: safe-settings layout for settings; our own ledger for temporary grants.
7. Licensing: Apache 2.0 core, which code goes in the `ee/` folder (Cloud-only and paid), its licence, and the offline key design.

## 5. Milestones

| Milestone | Date | Done when |
| --- | --- | --- |
| M0 Foundations | 20 Nov 2026 | Both design partners agreed; repository public with licence and sign-off; four must-have design records written; three spikes answered |
| M1 Alpha | 18 Dec 2026 | Chat-driven changes run in both design partners' organizations, after their security review of the draft threat model |
| M2 Beta | 29 Jan 2027 | Temporary access works end to end; restart-safe; Helm chart; threat model published |
| M3 Public 1.0 | 12 Feb 2027 | Open-source Community release announced with documentation and a demo |
| M4 Cloud Team | 26 Mar 2027 | Cloud Team live with billing; founding-customer offer open |
| Review | 28 May 2027 | Continue-or-stop decision against the gates in section 8 |

## 6. Sprint plan

Two-week sprints, Monday to Friday. Sprint 0 is one week. 21 December to 1 January is a buffer for holidays and alpha feedback. Estimates are the author's and assume one full-time person.

| Sprint | Dates | Goal | Main deliverables |
| --- | --- | --- | --- |
| 0 | 16–20 Nov 2026 | Proof it can be built | Design-partner agreement; their five most common changes; organization and public repository with licence and sign-off; spikes on Slack connection, GitHub permissions, safe-settings (including temporary grants surviving a sync); four must-have design records; one-page permissions summary sent to the design partners' security teams so their review starts early |
| 1 | 23 Nov–4 Dec 2026 | First change end to end | Name and trademark check; build pipeline; GitHub Projects board; design records 5–7; chat adapter interface; Slack adapter; policy file v1; agent with executor and recorder; audit in git; draft threat model sent to design partners; "create a repository" working from Slack to GitHub to git |
| 2 | 7–18 Dec 2026 | Alpha in real organizations | Team membership and repository access changes; archive; single-approver flow with no self-approval; app manifests; install guide; deployed at both design partners (M1) |
| Buffer | 21 Dec–1 Jan | Feedback | Fixes from alpha use; two more interviews |
| 3 | 4–15 Jan 2027 | Temporary access | Request, approve, grant, ledger, safe-settings entries, scheduler, sweeper, early revoke, emergency access; interviews complete and decision rule evaluated (15 Jan) |
| 4 | 18–29 Jan 2027 | Hardening | Restart and failure tests; rate-limit handling; reconciler; safe-settings compatibility test suite; backup sweeper workflow; Helm chart; threat model published (M2) |
| 5 | 1–12 Feb 2027 | Public launch | Documentation site; demo video; release 1.0; opt-in install registration; posts in the safe-settings community and access-request threads (M3) |
| 6 | 15–26 Feb 2027 | Cloud, part 1 | `ee/` folder and its licence; hosted control plane; PostgreSQL with data separated per customer; agent connect-to-cloud mode; public Slack app |
| 7 | 1–12 Mar 2027 | Cloud, part 2 | Sign-up; Stripe billing; agent health alerts; per-repository approvers; audit export |
| 8 | 15–26 Mar 2027 | Cloud launch | Founding customers onboarded; terms of service, privacy policy and data processing agreement; security page describing the credential model and what data Cloud holds; monitoring and on-call runbook; Cloud Team live (M4) |

**If the 15 Jan decision rule chooses Enterprise first,** Sprints 6–8 build E11 instead (the `ee/` folder and its licence, offline key, key issuing, contract terms, and the Business features self-hosted), M4 becomes "Enterprise key live" on the same date, and Cloud moves after the 28 May review.

**After March 2027, in order, each started only when customers ask:** Cloud Business features (multi-step approvals, access reviews, several organizations, single sign-on); Enterprise offline key and self-hosted packaging; SOC 2 Type I (started after about five paying Cloud customers); a Microsoft Teams adapter; further chat adapters such as Discord, Google Chat and Mattermost; a command-line client and web API; temporary access for cloud accounts and Kubernetes.

**Scope cut order if behind:**
- Sprints 1–5: archive, emergency access, reconciler report, backup sweeper workflow. The Cloud launch date moves before any cut to temporary access.
- Sprints 6–8: per-repository approvers, then audit export, both moved after M4. Hosting alone is the reason to pay for Team. The legal documents, agent policy check and health alerts are never cut.

## 7. Epics

Each epic becomes a label; each bullet becomes one or more issues.

**E1 Foundations** (Sprints 0–1)
- Create the organization and public repository with Apache 2.0, contributor sign-off, code of conduct, security policy.
- Choose the name; check domain, GitHub organization and trademark availability.
- Build pipeline: lint, test, container build, signed releases.
- Set up the GitHub Projects board, labels, milestones, sprint field and issue template described in section 11.
- Write the seven design records.
- Done when: a stranger can clone, build and run the tests.

**E2 Core platform** (Sprints 1–2)
- Chat adapter interface, with no chat-specific code in the core.
- Slack adapter with command, form and buttons.
- Control plane and agent split, running in one container when self-hosted.
- GitHub client with safe retries and rate-limit handling.
- Recorder that commits in safe-settings layout; audit as git commits.
- Store for pending requests.
- Done when: one change travels from Slack to GitHub to git, and a failure at any step leaves a clear, recoverable state.

**E3 Chat-driven changes** (Sprints 1–2)
- Create repository; team membership; repository access; archive.
- Each: form, validation, policy check, apply, record, confirmation.
- Done when: both design partners make these changes through the bot instead of by hand.

**E4 Temporary access** (Sprint 3)
- Request with role, duration and reason; approval; grant; ledger and safe-settings entries.
- Scheduler for expiry; sweeper that catches overdue grants after downtime.
- Early revoke; emergency access with after-the-fact review.
- Done when: access is removed within minutes of restart when the bot is stopped across an expiry; in Cloud mode, access is also removed on time while the control plane is stopped; and a safe-settings sync during a grant does not remove it early.

**E5 Policy and approvals** (Sprints 1–3 basic; Sprint 7 per-repository; later Business rules)
- Policy file: who may request what, maximum role and duration, approver group, emergency-access cap; no self-approval.
- Policy file in its own repository; default branch protected by CODEOWNERS and required review, with no bypass for the bot; the agent reads only that branch. Documented in the install guide, including the GitHub Free limitation.
- Cloud Team: per-repository approvers. Business: multi-step approval, automatic approval rules.
- Done when: a request outside policy is refused with a clear reason, a change to the policy file cannot merge without review, and a push or merge by the bot to the policy branch is rejected by GitHub.

**E6 Packaging and operations** (Sprints 2, 4)
- Container image; Helm chart; Docker Compose example; GitHub App and Slack app manifests; configuration reference; health checks; backup sweeper workflow; upgrade notes.
- Done when: a design partner installs from the guide without help in under an hour.

**E7 Security and trust** (Sprints 0, 1, 4, 8)
- Least-privilege permission design, including what each permission makes possible indirectly; draft threat model in Sprint 1; published threat model in Sprint 4; signed commits; secrets handling; security policy and disclosure process; Cloud security page in Sprint 8.
- Done when: the threat model is published and each listed risk has a mitigation or an accepted reason.

**E8 Documentation and launch** (Sprint 5)
- Documentation site; quick start; demo; comparison with safe-settings and enterprise tools; opt-in install registration (in exchange for security-advisory emails); launch posts.
- Done when: release 1.0 is tagged and announced.

**E9 Cloud and billing** (Sprints 6–8)
- `ee/` folder created under its source-available licence, holding all Cloud-only and paid code.
- Hosted control plane; data separated per customer; agent connect-to-cloud mode; public Slack app; agent health alerts.
- Agent-side policy check tested against a forged job from the control plane.
- Sign-up; Stripe billing; founding-customer terms; terms of service, privacy policy and data processing agreement; on-call runbook on managed hosting.
- Done when: a new customer can sign up, pay, install the agent and make a first change without talking to us, and a job outside policy queued directly into the control plane is refused by the agent.

**E10 Customer discovery** (continuous)
- Four more interviews by 15 Jan, each asking what they would pay for and whether their security team would approve the Cloud credential model; fortnightly demo to design partners; a public list of requests.
- Done when: six interviews are recorded and the decision rule in section 2 is evaluated.

**E11 Enterprise** (Sprints 6–8 if the 15 Jan decision rule picks Enterprise first; otherwise after launch, by demand)
- Offline signed key; key issuing process; self-hosted packaging of the Business features; annual contract terms. Builds on the `ee/` folder from E9, or creates it if Enterprise comes first.
- Done when: an Enterprise customer can unlock the Business features self-hosted without the product contacting our servers.

## 8. Success measures and decision gates

**Measures**
- Cloud: organizations active weekly, requests per organization per week, median time from request to access (measured directly).
- Community: installs registered through the opt-in, design-partner reports.
- Share of temporary grants removed on time. Target: all of them.
- Paying organizations and monthly revenue.

**Gates**

| Gate | Date | Continue if | Otherwise |
| --- | --- | --- | --- |
| A Feasibility | 20 Nov 2026 | The three spikes show it can be built as designed | Revise the design records before Sprint 1 |
| B Real use | 8 Jan 2027 | Both design partners have made at least ten real changes through the bot | Find out why before building temporary access |
| Discovery | 15 Jan 2027 | The decision rule in section 2 says continue | Follow the rule: Enterprise first, or stop after 1.0 |
| C Adoption | 9 Apr 2027 | At least ten organizations are known to use Community or Cloud, two weeks after Cloud opens | Review positioning and launch channels |
| D Revenue | 28 May 2027 | At least three paying organizations, or five in a paid pilot (a paid first month or a signed letter of intent to buy) | Reassess; the fallback idea is the production-aware change reviewer |

The thresholds are the author's and can be changed by the owner.

## 9. Go-to-market

- **Design partners:** the two interviewed engineers, free for life on Cloud Team or Community, in return for feedback every two weeks.
- **Launch channels:** the safe-settings issue tracker and community; GitHub discussions requesting temporary or just-in-time access; platform-engineering communities. Not the organization-wide environments thread, since environments are out of scope.
- **Positioning:** least-privilege access and self-service changes for GitHub, at a price small teams accept. Open source to self-host, or hosted without your GitHub credentials ever leaving your network.
- **Pricing:** Cloud Team $250 a month, Business $600 a month, Enterprise from about $15,000 a year. Founding price for Cloud Team: $175 a month for the first 20 organizations, locked for 12 months. Annual billing gives two months free. Monthly billing, no contract, for Cloud. To test in interviews before launch: Community Support about $3,000 a year; Cloud Starter free up to 25 requests a month, then about $3 a request, capped at the Team price; Enterprise managed in your cloud from about $25,000 a year.
- **Order of offers:** Community first, to be found and trusted; Community Support at the public launch (no code needed); Cloud Team in March; Cloud Starter, Enterprise, managed-in-your-cloud and evidence packs when the first prospects ask for them.
- **Running costs:** Cloud on an open-source stack costs tens of dollars a month to run; the cost per customer is under a dollar a month plus card fees (about 3%). Break-even on running costs is about three Team customers.
- **Revenue target:** 40 Cloud Team customers, the first 20 at the founding price, is about $100,000 a year (about $120,000 once founding prices end); a realistic 12-month target if Gate D passes.

## 10. Risks

| Risk | Effect | Response |
| --- | --- | --- |
| GitHub adds expiring access or chat-driven changes itself | Removes a headline feature | Keep policy, approvals and the git audit trail as the lasting value; watch GitHub's changelog |
| Buyers want one tool for all systems, not GitHub only | Limits the market | Both interviewees accepted GitHub only; cloud and Kubernetes access is on the later list |
| Free core is enough and nobody pays | No revenue | Hosting and governance are paid; ask every interviewee what they would pay for; move the line if the answers point elsewhere |
| Security teams refuse a hosted control plane | Cloud does not sell | Credentials stay in the customer's agent; Enterprise self-hosted is the fallback, chosen at the 15 Jan decision rule |
| Security teams refuse an app with administrator rights | Blocks installs | Customer-owned app; two-app permission split; draft threat model before alpha; honest statement of what each permission allows |
| A bug grants or leaves access wrongly | Loss of trust | Agent sweeper independent of the control plane; health alerts; backup sweeper workflow; reconciler; restart tests; security fixes always free |
| safe-settings removes temporary grants | Access ends early, trust lost | Sprint 0 spike; grants written into safe-settings files; compatibility test suite in Sprint 4 |
| Cloud breach | Forged approvals for requests the policy allows; exposure of request data and organization structure | No GitHub credentials in Cloud; the agent refuses anything outside the customer's policy file, which the bot cannot change; emergency access capped by policy, admin only where the policy allows it; every change committed to the customer's git; data separated per customer; SOC 2 after about five paying customers |
| One person building and running Cloud | M4 slips; no cover; on-call load | Buffer week; scope cut orders in section 6; managed hosting; hosting alone justifies Team; a Cloud outage delays requests but never leaves access in place |
| Design partners' security review takes longer than two weeks | M1 slips | Permissions summary sent in Sprint 0; draft threat model in Sprint 1 |
| Stated prices do not become payments | Gate D fails | Founding price close to list so the test means something; decide at the 28 May review |
| Licence key bypassed by forks | Lost Enterprise revenue | Paid code in `ee/` under a source-available licence; Cloud has nothing to fork |

## 11. Working agreements for sprints

- **Tool:** GitHub Projects on GitHub's free plan. Planning uses nothing else: one free organization, one public repository, one project board. No paid tools.
- **Board:** one GitHub Project in kanban view with columns Backlog, This sprint, In progress, In review, Done.
- **Sprints:** an iteration field on the project, set to two weeks, so each issue is assigned to a sprint and the board can be filtered by it.
- **Epics and milestones:** each epic is a label; each roadmap milestone (M0 to M4) is a GitHub milestone with its date.
- **Labels:** `epic:E1` to `epic:E11`; `type:feature`, `type:bug`, `type:spike`, `type:docs`; `priority:must`, `priority:should`, `priority:could`; `area:agent`, `area:control-plane`, `area:cloud`; `tier:team`, `tier:business`, `tier:enterprise` for paid work.
- **Issue template:** user story, acceptance criteria, out of scope, test notes.
- **Definition of done:** code reviewed, tests pass, documentation updated, behaviour shown in a short demo, no known security issue.
- **Cadence:** planning on the first Monday; demo to design partners on the last Friday; a tagged release at the end of each sprint from Sprint 2.

## 12. Open questions for the owner

1. Whether both interviewed engineers have agreed to be design partners. This must be settled on 16 Nov; M1 depends on it.
2. The product name. RepoGate is a placeholder.
3. The licence for the `ee/` folder: Elastic License 2.0, Functional Source Licence, or Business Source Licence.
4. Whether the founding price is locked for 12 months or for as long as the customer stays.
5. Whether the member limits per tier (100 and 500) suit the market, to be checked in interviews.
6. Which chat app gets the second adapter. The plan assumes Microsoft Teams, decided by what the next interviews ask for.
7. The prices marked *to test*: Community Support, Cloud Starter and Enterprise managed in your cloud. Settled from interview answers before the public launch (S5).
8. Which platform hosts Cloud: an existing Kubernetes platform you run, or a new open-source stack on small servers. Settled by a design record before S6-03.
