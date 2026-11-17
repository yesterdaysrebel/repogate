# 0001: Control plane and agent

- **Status:** Accepted at Gate A, 2026-11-17 ([note](../gates/A.md)).
- **Date:** 2026-11-16
- **Task:** S0-07 (#11)

## Context

RepoGate changes access in a customer's GitHub organization. Security teams will not give a vendor's hosted service an administrator key to their organization. We still want a hosted product (Cloud) and a self-hosted one (Community and Enterprise) built from the same code.

So the code is split into two parts:

- The **control plane** talks to people: chat, forms, policy questions, approvals, the audit view.
- The **agent** talks to GitHub: it holds the GitHub App keys, applies changes, records them in git and removes temporary access.

In Community and Enterprise both parts run in one container. In Cloud, we run the control plane and the customer runs the agent in their own network.

## Options considered

1. **Hosted service holds the GitHub App key.** Simplest to build. Rejected because it fails the security review we expect at every customer, and a breach of our service would expose every customer's organization.
2. **Customer runs everything; no hosted product.** Safe, but leaves no product to charge for apart from support, and each customer must host the chat endpoint.
3. **Split control plane and agent (chosen).** The hosted part never holds GitHub credentials. The agent connects outward only, so customers open no inbound ports.

## Decision

### What runs where

| Part | Holds | Does |
| --- | --- | --- |
| Control plane | Chat tokens, requests, decisions, a copy of the policy file | Chat adapter, policy questions for forms ("allowed? who approves?"), approval flow, job queue, health monitor (Cloud) |
| Agent | GitHub App private keys, its own store of jobs and grants | Re-checks each job against policy, commits to the settings repository, applies to GitHub, schedules and sweeps expiry, reconciles drift |

### The agent does not trust the control plane

Before applying any job, the agent:

1. Reads the policy file itself, from the policy repository, on **a branch name fixed in the agent's configuration** (default `main`). It does not follow "the default branch", because an app with Administration permission may be able to change which branch is the default (spike S2, probe `switch_default_branch`).
2. Checks the requester, the approver and the action against that policy. The approver's membership of the approving team is checked against GitHub, not taken from the job.
3. Refuses the job, and reports why, if the policy does not allow it or the job is older than 15 minutes.

The control plane sends `policy_commit_seen` with each job. A mismatch is logged, but the agent always uses its own reading.

What this protects against: a compromised or buggy control plane can only cause changes the policy already allows, with an approval from someone who really is an approver. It cannot make the agent grant anything else.

What it does not protect against: theft of the agent's keys. Anyone holding them can call GitHub directly. That is the customer's host to secure, and the threat model (S1-10) says so plainly.

### Job format

| Field | Purpose |
| --- | --- |
| `id`, `idempotency_key` | Running a job twice has the same effect as running it once |
| `type`, `params` | The action and its inputs |
| `requester`, `approver`, `approved_at` | GitHub logins and time, re-checked by the agent |
| `policy_commit_seen` | The policy version the control plane used |
| `created_at`, `not_after` | The agent refuses jobs after `not_after` (15 minutes) |

### Protocol (Cloud)

- The agent opens an outbound HTTPS connection and long-polls `GET /agent/v1/jobs`. No inbound connection is ever needed.
- It authenticates with an agent token: issued at sign-up, shown once, stored by the customer as a secret, rotatable. The token is scoped to one customer account.
- Heartbeat every 30 seconds. The health monitor alerts the customer after five minutes without one.
- Delivery is at least once. The agent acknowledges each job with its result and the commit SHA. The control plane re-delivers until acknowledged. The agent keeps the `idempotency_key` of every job it has run for 30 days and returns the stored result for a repeat.

In the single-container editions the same job interface is called in-process. There is no network hop, but the agent still runs the same checks.

## Consequences

- The policy engine runs in both parts, so it lives in `src/policy/` and is shared.
- Cloud stores no credentials and no code; the list of what it stores is in PLAN.md section 10.
- If the agent is down, approved jobs wait in the queue, and temporary access is not removed until it returns. The backup sweeper (record 0002) covers that gap.
- Every action needs a GitHub login for both requester and approver; record 0004 covers how chat users are linked to GitHub logins.

## How we would know this is wrong

- Design partners' security teams still refuse Cloud after reading the threat model. (Then Cloud is not viable as designed; Enterprise self-hosted becomes the main paid offer.)
- Customers struggle to keep the agent running. Signal: health alerts on more than 1 in 10 agents per week.
- Long-polling is blocked by customers' outbound proxies. (Then add a WebSocket or plain polling fallback.)

## Spike results (Gate A)

- S2 run A: an app with Administration on the policy repository **could** move its default branch, so the fixed branch name is required, not just a safeguard. With the access app installed on selected repositories (record 0003), it cannot reach the policy repository at all.
- S1: Socket Mode passed; see record 0004.
