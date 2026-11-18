# 0005: Storage

- **Status:** Proposed. For acceptance at the end of Sprint 1.
- **Date:** 2026-11-18
- **Task:** S1-03 (#17)

## Context

RepoGate keeps two kinds of state:

- **Durable facts**: what changed, who asked, who approved, which temporary grants exist and when they expire. Principle 4 says git is the record, so these live in the settings repository (records 0002 and 0006).
- **Working state**: requests waiting for approval, links between chat users and GitHub logins, job results kept for idempotency, and the job queue.

Self-hosted installs must stay simple: one container, no database to run. Cloud serves many customers from one control plane and must keep their data apart.

## Options considered

1. **Git for everything.** No database at all. Rejected: pending requests and chat links change often, are not worth a commit each, and some (chat user IDs) do not belong in a repository the whole organization can read.
2. **PostgreSQL everywhere.** One code path. Rejected for self-hosted: it doubles what a small team must run and back up.
3. **SQLite self-hosted, PostgreSQL in Cloud (chosen),** behind one store interface.

## Decision

### Self-hosted (Community and Enterprise)

- **SQLite** in one file on a persistent volume (`/data/repogate.db`). Node 24's built-in `node:sqlite` module, so there is no native build step; `better-sqlite3` is the fallback if `node:sqlite` turns out to be missing something we need.
- **One replica only.** SQLite allows one writer; the Helm chart uses `replicas: 1` and the `Recreate` update strategy, so two pods never open the file at once. High availability is not offered; a restart takes seconds and the sweeper catches up (record 0002).
- WAL mode, `synchronous=NORMAL`, and a schema version table with forward-only migrations run at start.

### Cloud

- **PostgreSQL** for the control plane. Every table has `tenant_id`; **row-level security** policies restrict each query to the tenant set for the transaction (`SET LOCAL app.tenant_id`), so a missing `WHERE` clause cannot leak another customer's rows. A test runs every query as a second tenant and expects nothing back (S6-04).
- The **agent**, running at the customer, keeps its own small SQLite file for idempotency results. It never needs Cloud's database.

### What is stored where

| Data | Where | Kept for | If lost |
| --- | --- | --- | --- |
| Changes, approvals, audit entries | Settings repository (git) | Forever | Not lost: git is the record |
| Temporary grants and expiry | Ledger in the settings repository | Forever | Not lost; the sweeper reads it |
| Policy | Policy repository (git) | Forever | Not lost |
| Requests waiting for approval | Store | Until decided or timed out | **Lost**: requesters ask again; nothing was granted |
| Chat user ↔ GitHub login links | Store | Until unlinked | **Lost**: people run `/repogate link` again |
| Job results by idempotency key | Agent store | 30 days | Safe: every operation checks GitHub's state first (S1-07), and the recorder finds earlier commits by their audit entry (S1-08) |
| Job queue | Store (from Sprint 2; in memory until then) | Until acknowledged | Approved jobs not yet applied are lost; nothing was changed on GitHub, and the requester can ask again. Once the queue is in the store (Sprint 2), a restart resumes them |

**Losing the volume never loses a grant record or leaves access in place past its expiry**: the ledger is in git, and the sweeper removes overdue access on start.

### Not stored

GitHub App private keys and Slack tokens are read from files or environment variables at start, never written to the store. No repository contents, no policy copies beyond the one in memory.

## Consequences

- The store interface is small: pending requests, identity links, idempotency results. The in-memory versions used today (`InMemoryIdentityLinks`, the agent's result map) are replaced by SQLite in Sprint 2, before the alpha.
- Backups are optional for self-hosted users; the install guide says what a lost volume costs (the table above).
- Cloud's tenant separation is enforced by the database, not only by application code.

## How we would know this is wrong

- Design partners need two replicas for their platform's rules. (Then offer PostgreSQL self-hosted as an option; the interface already allows it.)
- `node:sqlite` misbehaves under load or lacks a needed feature. (Switch to `better-sqlite3`.)
- People find re-linking after a lost volume annoying enough to complain. (Back up the store, or keep links in Cloud for Cloud customers.)
