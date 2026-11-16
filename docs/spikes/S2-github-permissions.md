# Spike S2: GitHub permissions and policy branch protection

- **Task:** S0-05 (#9)
- **Date run:** _to fill_
- **Run by:** _to fill_
- **Organizations:** _Free test org_, _Team test org (trial)_
- **Code:** [spikes/s2-github-permissions/](../../spikes/s2-github-permissions/)

## Questions and answers

| # | Question | Answer |
| --- | --- | --- |
| 1 | What is the smallest set of permissions for each v1 action (create repository, team membership, repository access, archive)? | _see the permission table below_ |
| 2 | Can the access-changing app work without `contents: write`? | _yes/no_ |
| 3 | What can each permission do indirectly? In particular, can the access-changing app weaken the policy repository's protection or redirect its default branch? | _ |
| 4 | With the settings-writer app installed on the policy repository, are its pushes and merges to the protected branch rejected when it is not on the bypass list? | _yes/no (Team)_ |
| 5 | Same test on GitHub Free with a public policy repository. | _yes/no (Free)_ |

## Permission table (for design record 3)

| Action | Smallest permissions | Notes |
| --- | --- | --- |
| Create repository | _ | |
| Add person to repository | _ | |
| Add person to team | _ | |
| Give team access to repository | _ | |
| Archive repository | _ | |

## Indirect powers (question 3)

| Permission | What else it allows | Mitigation |
| --- | --- | --- |
| Administration: write | _for example: edit rulesets, change the default branch, add a collaborator who can then push_ | _ |
| Members: write | _ | _ |
| Contents: write | _ | _ |

## Raw results

_Paste the output of `node summarise.mjs`._

## Answer

_Pass or fail against the spike's pass line: a permission table for design record 3; push and merge both rejected._

## What this changes

_Changes to design records 3 and 4, the threat model (S1-10) or the plan. If `edit_repo_ruleset` or `switch_default_branch` is allowed in run A but denied in run F, the design should install the access-changing app on selected repositories only, or move the policy repository to a separate organization; state which._
