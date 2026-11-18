# The policy file

The policy file says who may ask for what, and who approves. It lives in your **policy repository**, on the branch named by `REPOGATE_POLICY_BRANCH` (default `main`), at `REPOGATE_POLICY_PATH` (default `policy.yaml`).

RepoGate checks every request against it twice: once when someone asks, and again in the agent just before the change is made. The agent reads the file itself and does not trust the first check (design record [0001](decisions/0001-control-plane-and-agent.md)).

A complete example: [test/fixtures/policy/example.yaml](../test/fixtures/policy/example.yaml).

## Protect the branch

The policy branch must have a ruleset that requires a reviewed pull request, with **no bypass list**. Also require review from code owners and add a `CODEOWNERS` file naming your approving team, so no bot's approval can count (spike S2). RepoGate refuses to start if the branch has no pull-request rule. `REPOGATE_ALLOW_UNPROTECTED_POLICY=true` overrides this; don't use it outside testing.

On GitHub Free, rulesets work only on public repositories. Make the policy repository public (it holds rules, not secrets) or use a paid plan.

## Format (version 1)

```yaml
version: 1

approvers:                     # named groups of approvers
  platform: { github_team: platform-leads }
  security: { github_users: [sam-sec, rui-sec] }

rules:
  - action: temporary_access
    who: { github_team: engineering }
    repositories: "*"          # or a list: ["svc-*", payments-api]
    roles: [read, triage, write]
    max_duration: 8h           # 30m, 8h, 2d
    approver: platform         # a group above, or none

emergency:                     # optional
  who: { github_team: on-call }
  max_role: write
  max_duration: 2h
  allow_admin: false
  review_by: platform
```

### Who

`who` and approver groups are either `{ github_team: <team slug> }` or `{ github_users: [<login>, …] }`. Team membership is read from GitHub at the time of each check.

### Actions and their fields

| Action | What it allows | Fields it needs |
| --- | --- | --- |
| `create_repository` | Create a repository | `visibility`: any of `private`, `internal`, `public` |
| `archive_repository` | Archive a repository | `repositories` |
| `repository_access` | Permanent access for a person or team | `repositories`, `roles` |
| `temporary_access` | Access that is removed automatically | `repositories`, `roles`, `max_duration` |
| `team_membership` | Join a team | `teams`: list of team slugs, or `"*"` |

Every rule also has `action`, `who` and `approver`. A field that doesn't apply to the action is an error.

**Removals** (taking someone out of a team, removing a person's or team's access to a repository) are checked against the same `team_membership` and `repository_access` rules, without the role check: if you may give access to a repository, you may also remove it.

`/repogate archive` archives a repository (the requester types its name to confirm, and gives a reason); it is checked against `archive_repository` rules and recorded as `archived: true` in the repository's safe-settings file.

People ask in chat with `/repogate team` (add or remove someone from a team, as member or maintainer) and `/repogate access` (give, change or remove a person's or team's access to a repository). Approving **admin**, **maintain** or **team maintainer** needs the approver to re-confirm with GitHub.

Roles, lowest to highest: `read`, `triage`, `write`, `maintain`, `admin`.

Repository and team patterns may use `*` (for example `svc-*`). `"*"` alone means all.

## How a request is decided

1. Rules are checked in file order. The **first** rule whose action, `who` and fields all match decides, and its `approver` approves (or `none`: no approval).
2. If no rule matches, the request is **refused**. The requester is told why (for example "8h is longer than the 2h allowed"), and the refusal includes the rule that would have allowed it, for the policy owners.
3. **Nobody can approve their own request**, even if they are in the approver group.
4. An approver must be in the rule's approver group, checked against GitHub at the time of the click.

### How approvals reach people

- When a rule names an approver group, RepoGate looks up the group's members on GitHub (team members, or the listed logins) and sends the request to **each member's own RepoGate chat**. The requester is never asked, even if they are in the group. Set `REPOGATE_APPROVAL_CHANNEL` to post it to a channel as well.
- Only approvers who have linked their account (`/repogate link`) can be reached. If none has, the request is refused at once and the requester is told who needs to link.
- **The first decision counts.** Everyone else's copy of the message updates, and a later click is told who decided.
- **Deny** asks for an optional note, which the requester receives.
- **Admin and maintain** approvals need the approver to re-confirm with GitHub (a device-flow code) at the moment they approve. If they confirm a different GitHub account from the one linked to their chat account, the approval is refused.
- A request nobody decides **expires after 24 hours** (`REPOGATE_APPROVAL_TIMEOUT`, for example `8h`), and the requester is told.
- Approvals are recorded in the commit that makes the change. Denials and expiries are recorded as their own audit commits.

### Emergency access

Emergency requests skip the rules and approval, within the caps in `emergency`:

- Only temporary access, only for people in `emergency.who`.
- Role at most `max_role`, duration at most `max_duration`. Anything above is refused.
- `admin` is refused unless `allow_admin: true`. `allow_admin` permits `admin` specifically; it does not lift `max_role` for other roles (for example `maintain` when `max_role` is `write`).
- `review_by` names the group that reviews emergency grants afterwards.

## When the file is invalid

RepoGate re-reads the file every minute. If a new version is invalid, it logs each problem with the file, line, column and field, for example:

```
acme/policy@main:policy.yaml:9:19 rules[0].max_duration: must be a duration like 30m, 8h or 2d
```

and **keeps the last valid policy in force**. If no valid version has ever loaded, every request is refused.

Checks include: YAML syntax, unknown keys, wrong types, durations, fields required by or not applying to each action, and approver groups that are not defined.
