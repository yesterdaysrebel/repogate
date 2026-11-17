# RepoGate: what it can access, in one page

*For security reviewers at design-partner organizations. Draft, November 2026. The full threat model follows in early December.*

RepoGate is in development. This page describes the design the alpha will ship with. Statements marked *tested* were checked against GitHub's API in our test organizations in November 2026.

## What RepoGate is

Engineers ask for GitHub changes (a new repository, temporary write access, a team change) in Slack. An approver clicks Approve. RepoGate checks the request against a policy file you control, records the change in a git repository, applies it, and removes temporary access when it expires.

## Where it runs and what it holds

- **You run it** on your own infrastructure as one container. In the self-hosted version nothing is sent to us: no telemetry, no account, no calls to any RepoGate server.
- **You create and own the GitHub Apps** in your organization. Their private keys stay in your secret store, mounted into the container. We never see them.
- **Slack:** a Slack app in your workspace using Socket Mode, an outbound connection only. No inbound port and no public address.

## The two GitHub Apps and their permissions

| App | Permissions | Installed on | Why |
| --- | --- | --- | --- |
| **Access app** | Repository: Administration (write), Metadata (read). Organization: Members (write). **No access to code.** | Selected repositories: all except the policy and settings repositories | Create and archive repositories, add people and teams to repositories, change team membership |
| **Settings app** | Repository: Contents (write), Metadata (read). Nothing else. | The settings repository and the policy repository only | Record every change as a commit in the settings repository |

*Tested:* we checked every permission above in two test organizations (GitHub Team, and GitHub Free) by removing permissions one at a time and attempting each action.

## What these permissions allow beyond RepoGate's own actions

We want you to hear this from us first:

- **Members (write) can promote any organization member to owner** (*tested*). RepoGate never makes that change, and the agent refuses any job that would. But **anyone who steals the access app's private key can make someone an organization owner**. Protect that key as you would an owner's account: keep it in your secret store, and limit who can read it or access the host.
- **Administration (write)** can add any person as a repository admin and can delete repositories, on the repositories the app is installed on.
- If your policy never allows team changes, RepoGate can run **without Members**. That lowers the ceiling of a stolen key, at the cost of team requests.

## How the policy is protected from the bot

The policy file (who may ask for what, and who approves) lives in its own repository. Changes need a reviewed pull request.

- **Branch rules with no bypass:** pull request required, approval by a code owner (your approving team), the last push approved by someone else, no force push, no deletion. *Tested:* the settings app was rejected when it pushed directly (HTTP 409) and when it merged without review (HTTP 405).
- **Neither app can review or approve pull requests.** *Tested:* an app holding pull-request permission *could* satisfy a review rule, so neither app has that permission.
- **The access app is not installed on the policy repository,** so it cannot edit the branch rules or change the default branch. With the app installed on every repository it could do both, so we install it on selected repositories only. Repositories the app creates are added to it automatically.
- **The agent re-reads the policy itself, from a fixed branch,** before every change. It does not trust the chat side.
- **On GitHub Free,** branch rules work only on public repositories. The policy repository must be public there (it holds rules, not secrets), or you need a paid plan.

## Audit and revocation

- Every change is a git commit in your settings repository: who asked, who approved, why, and when it expires.
- **To revoke everything, uninstall the two GitHub Apps and the Slack app.** RepoGate keeps no other access.

## What comes next

- **Early December:** a draft threat model (assets, trust boundaries, attacks and mitigations), sent to you for review before the alpha on 18 December.
- **Questions:** reply to the person who sent you this. We'll log every question and answer it in writing.
