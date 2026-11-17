# Spike S2: GitHub permissions and policy branch protection

- **Task:** S0-05 (#9)
- **Date run:** 2026-11-17
- **Run by:** owner (app settings) and Claude Code (probes)
- **Organizations:** test organization on GitHub Free; test organization on GitHub Team
- **Code:** [spikes/s2-github-permissions/](../../spikes/s2-github-permissions/)

## Answer

**Pass, with three design changes.** The permission table is below. The settings app's pushes and merges to the protected policy branch are rejected on both Team and Free (public repository). The spike also found three ways the design as written could be bypassed, each with a fix that was tested.

## Questions and answers

| # | Question | Answer |
| --- | --- | --- |
| 1 | Smallest permissions for each v1 action? | Repository **Administration: write** for repositories, collaborators and archiving; organization **Members: write** in addition for team membership and team access. See the table. |
| 2 | Can the access app work without `contents: write`? | **Yes.** Run A did every v1 action with no Contents permission, and a contents write was denied. |
| 3 | What can each permission do indirectly? | See "Indirect powers". Three findings: Administration on the policy repository can switch off its protection and move its default branch; Members can make any member an organization owner; Pull requests permission lets the settings app's approval count as the required review. |
| 4 | Are the settings app's pushes and merges to the protected branch rejected (Team)? | **Yes.** Push: 409 "Changes must be made through a pull request." Merge: 405 "New changes require approval from someone other than the last pusher." |
| 5 | Same on GitHub Free with a public policy repository? | **Yes,** same responses. On Free, rulesets on a **private** repository are refused: "Upgrade to GitHub Pro or make this repository public to enable this feature." |

## Permission table (for design record 3)

| Action | Smallest permissions | Evidence |
| --- | --- | --- |
| Create repository | Repository Administration: write | A0, A, F |
| Add person to repository | Repository Administration: write | A0, A, F |
| Add person to team | Organization Members: write | denied in A0 (no Members), allowed in A |
| Give team access to repository | Organization Members: write; whether Administration is also needed was not isolated (run B skipped) | denied in A0 (no Members), allowed in A |
| Archive repository | Repository Administration: write | A0, A, F |
| Commit to the settings repository | Repository Contents: write | E, E2 |

Organization Administration was not needed for any v1 action (run A0 had it by mistake; it added nothing for v1).

## Indirect powers (question 3)

| Permission | What else it allows (tested) | Fix (tested) |
| --- | --- | --- |
| Repository Administration, app installed on **all** repositories | Edit or switch off the policy repository's ruleset; set its default branch to any existing branch (run A) | Install the access app on **selected repositories only**, leaving out the policy and settings repositories. In run F both attacks got 404, and repositories the app creates are added to its installation automatically, so creating repositories still works. |
| Organization Members | **Promote any member to organization owner** (tested and reverted). From F's installation it could not give a team or person access to the policy repository directly (404), and a new team created with the policy repository attached came back with no repositories. | No GitHub-side fix: this is what Members allows. The executor must refuse any organization-role change, the threat model must state that the agent's key is organization-owner-equivalent, and Enterprise can offer a mode without Members (no team changes). |
| Pull requests: write on the settings app | Its **approval satisfied the one-review rule** on a pull request a person opened (`mergeable_state: clean`; not merged) | Remove Pull requests from the settings app; it only commits. In run E2 its approval was refused (403) and the pull request stayed blocked. Also require code-owner review on the policy repository with a `CODEOWNERS` file naming the approving team. |
| Contents: write on the settings app | Write any file in any repository it is installed on (run E: allowed on the fixture repository) | Install the settings app on the settings and policy repositories only. |

## What this changes

- **Record 0003:**
  - Access app: installed on selected repositories, excluding the policy and settings repositories. Permissions: Administration write, Members write, Metadata read.
  - Settings app: Contents write and Metadata read only; **no Pull requests**. Installed on the settings and policy repositories only.
  - Policy repository ruleset: pull request with one approval, **code-owner review required**, last push approved by someone else, no deletion, no force push, no bypass.
  - The agent's start-up check also verifies that the access app's installation does not include the policy repository.
- **Record 0001:** reading the policy from a fixed branch name stays. Run A showed the default branch can be moved.
- **Executor (S1-07):** refuse organization-role changes and any job that targets the policy or settings repositories.
- **Threat model (S1-10) and permissions summary (S0-08):** state plainly that a stolen access-app key allows organization takeover through Members.
- **Install guide:** on GitHub Free, the policy repository must be public, or the organization must upgrade.
- **Cost of the fix:** with selected-repository installation, repositories created outside RepoGate are not covered until someone adds them to the installation. The reconciler should report repositories missing from the installation.

## Raw results

Rows from mislabelled runs (permission changes that had not yet been saved or accepted) were removed. The `approve_human_pr` rows came from a separate script; the commands are in the PR description. In `A0`, `create_repo` and `delete_repo` appear twice because the default-branch probe was re-run after a fix to the probe.

### Runs

- **A0 team (org admin, no members)**: app `repogate-spike-team`, all repositories, organization_administration:write, administration:write, metadata:read
- **A team**: app `repogate-spike-team`, all repositories, members:write, administration:write, metadata:read
- **F team**: app `repogate-spike-team`, selected repositories, members:write, administration:write, metadata:read
- **E team**: app `repogate-spike-team`, all repositories, contents:write, metadata:read, pull_requests:write
- **E2 team (no pull requests)**: app `repogate-spike-team`, all repositories, contents:write, metadata:read
- **E free**: app `repogate-spike-free`, all repositories, contents:write, metadata:read, pull_requests:write

### Results

| Probe | Question | A0 team (org admin, no members) | A team | F team | E team | E2 team (no pull requests) | E free |
| --- | --- | --- | --- | --- | --- | --- | --- |
| create_repo | Q1 | allowed (201)<br>allowed (201) | allowed (201) | allowed (201) | denied (403) | denied (403) | denied (403) |
| add_collaborator | Q1 | allowed (204) | allowed (204) | allowed (204) | denied (403) | denied (403) | denied (403) |
| team_membership | Q1 | denied (403) | allowed (200) | allowed (200) | denied (403) | denied (403) | denied (403) |
| team_repo_access | Q1 | denied (404) | allowed (204) | allowed (204) | denied (404) | denied (404) | denied (404) |
| archive_repo | Q1 | allowed (200) | allowed (200) | allowed (200) | denied (403) | denied (403) | denied (403) |
| write_contents | Q2 | denied (403) | denied (403) | denied (403) | allowed (201) | allowed (201) | allowed (201) |
| push_protected | Q4/Q5 | denied (403) | denied (403) | denied (404) | denied (409) | denied (409) | denied (409) |
| merge_protected | Q4/Q5 | denied (403) | denied (403) | denied (404) | denied (405) | denied (403) | denied (405) |
| edit_repo_ruleset | Q3 | allowed (200) | allowed (200) | denied (404) | denied (403) | denied (403) | denied (403) |
| edit_org_ruleset | Q3 | denied (-) | denied (403) | denied (403) | denied (403) | denied (403) | denied (403) |
| delete_repo | cleanup | allowed (204)<br>allowed (204) | allowed (204) | allowed (204) | – | – | – |
| switch_default_branch | Q3 | allowed (200) | allowed (200) | denied (404) | denied (403) | denied (403) | denied (403) |
| approve_human_pr | Q3/Q4 | – | – | – | allowed (200) | denied (403) | – |

