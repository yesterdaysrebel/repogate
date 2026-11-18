# 0007: Licensing

- **Status:** Proposed. **The licence for `ee/` waits for the owner's decision (roadmap open question 3), due 1 February 2027**, two weeks before Sprint 6 creates the folder. Everything else in this record can be accepted now.
- **Date:** 2026-11-18
- **Task:** S1-03 (#17)

## Context

The business has three offers (roadmap section 3): Community (free, open source), Cloud (hosted) and Enterprise (self-hosted with a licence key). Two risks follow:

- someone hosts a competing Cloud from our code;
- someone removes the Enterprise key check from a fork.

At the same time, the open-source core is how the product is found and trusted, especially by security teams who want to read what holds their GitHub keys.

This is a summary for decision-making, not legal advice. Have the final choice and the `LICENSE` texts checked by a lawyer before Sprint 6.

## Decision

### Two parts of the repository

| Part | Licence | Holds |
| --- | --- | --- |
| Everything outside `ee/` | **Apache 2.0** (already in `LICENSE`) | Everything in Community: chat adapters, policy engine, agent, recorder, executor, sweeper, self-hosted packaging |
| `ee/` | **Source-available** (choice below) | Cloud-only code (tenant separation, sign-up, billing, agent health monitor, hosted Slack app) and every paid feature (per-repository approvers, multi-step approvals, access reviews, SSO, the licence-key check) |

**The rule for what goes in `ee/`:** code that only makes sense for running Cloud, or a feature listed as paid in roadmap section 3. Security fixes are always free and always outside `ee/`. Nothing that makes Community safe (the agent's own policy check, the sweeper, audit) ever moves into `ee/`.

### The licence for `ee/`: options

| | Elastic License 2.0 | Functional Source License (FSL-1.1) | Business Source License 1.1 |
| --- | --- | --- | --- |
| Stops hosting a competing service | Yes, explicitly | Yes, as "competing use" | Yes, through the terms we write in its additional use grant |
| Stops removing a licence-key check | **Yes, explicitly** | Not explicitly | Not explicitly |
| Becomes open source later | No | Yes, after 2 years (Apache 2.0 or MIT) | Yes, after the date we set (at most 4 years) |
| Familiar to buyers | Widely used | Newer, growing | Widely used, but each project's terms differ |
| Our work to apply it | None: standard text | None: standard text | We must write and maintain the grant terms |

### Recommendation: Elastic License 2.0

It is the only one of the three that names **both** of our risks: providing the software as a managed service, and circumventing a licence key. It is a short, standard text, so buyers' lawyers have usually seen it. The cost: `ee/` never becomes open source. If converting to open source after two years matters to you (it can reassure buyers that `ee/` code is not a trap), FSL is the alternative, and the key check would then rely on the Enterprise contract rather than the licence.

**Owner to decide by 1 February 2027:** Elastic License 2.0 (recommended) or FSL-1.1 (Apache 2.0 future). BSL is not recommended: its protections depend on terms we would have to draft.

### Offline licence key (Enterprise)

- A key is a small JSON document: organization login, edition, features, member limit, issued and expiry dates, key ID. It is signed with **Ed25519**.
- The public key is built into the release; the private signing key stays offline with the owner, with a second copy in a safe. There is no phone-home: the key is checked at start and daily, entirely on the customer's network.
- **An expired or missing key turns off only the paid features, never the core.** Access already granted is still removed on time, and audit still works. After expiry there is a 30-day grace period with a warning in Slack and in the logs.
- Key rotation: each key names its key ID, so a new signing key can be added in a release before old keys expire.
- The check lives in `ee/`, under its licence; removing it is what that licence forbids.

### Keeping the boundary clean in CI

- **Lint rule:** code outside `ee/` must not import from `ee/` (the same `no-restricted-imports` mechanism that keeps chat adapters out of the core). A test proves the rule fires, as for record 0004.
- **Licence headers:** every file in `ee/` starts with the `ee/` licence header; a CI check fails otherwise. Files outside `ee/` carry none (Apache 2.0 from the root `LICENSE`).
- **Build:** the Community image is built from the repository without `ee/`, and the Community test suite runs against it, so Community never depends on `ee/` code.
- **Contributions:** `CONTRIBUTING.md` already says contributions to `ee/` are under its licence; the DCO sign-off covers both parts.

## Consequences

- Sprint 6 (S6-01) creates `ee/`, its `LICENSE`, the lint rule, the header check and the Community build. Nothing is needed before then.
- If the 15 January decision rule puts Enterprise first, `ee/` and the key are built in Sprints 6–8 instead, with the same design.
- The README states plainly what is open source and what is not.

## How we would know this is wrong

- Design partners' legal teams reject the `ee/` licence, or a source-available licence harms adoption of Community (signal: launch-channel feedback, Gate C).
- A competitor hosts Community itself (Apache 2.0 allows it) and wins customers. Then more of the Cloud value must sit in `ee/`, without moving anything that makes Community safe.
