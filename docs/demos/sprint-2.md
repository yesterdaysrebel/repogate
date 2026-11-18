# Sprint 2 demo and end-of-sprint test (v0.2.0)

Twenty minutes for the design partners; the same script is the owner's end-of-sprint test. Run it on a fresh install made with [docs/install.md](../install.md), timing the install (S2-05, S2-06).

## Set-up (before the demo)

- Test organization with: `engineering` and `platform-team` teams; a second person (approver) in `platform-team`, linked in Slack; a repository to give access to; one to archive.
- Policy (from `deploy/templates/policy-repo/policy.yaml`) with: `create_repository` without approval; `repository_access` read/triage/write approved by `platform`; `team_membership` approved by `platform`; `archive_repository` without approval for one repository pattern.
- `curl localhost:8080/readyz` says `ready`.

## Script

| # | Who | Do | Expect |
| --- | --- | --- | --- |
| 1 | Requester | In RepoGate's chat: `help` | Command list |
| 2 | Requester | `link`, enter the code on GitHub | "Linked to GitHub as …" |
| 3 | Requester | `create-repo`: name, Private, owning team | **Done**, with links to the repository and the commit |
| 4 | Requester | `access`: a person, **write**, on that repository | "Waiting for platform to approve"; the approver gets it in their RepoGate chat |
| 5 | Approver | **Approve** | Both told **Done**; the safe-settings file and GitHub agree |
| 6 | Requester | `access`: the same person, **admin** | **Refused**, naming the rule that would be needed |
| 7 | Requester | `team`: add someone to a team | Approver gets it; **Deny** with a note → requester sees the note |
| 8 | Requester | `archive`: type the name wrong, then right | Error next to the field; then **Done** |
| 9 | Anyone | Open the settings repository's history | One commit per change, naming requester, approver and job; a denial commit; nothing for the refusal |
| 10 | Admin | Stop the container mid-request, start it again | The request finishes or is undone; people are told |

## Record

- Install time and every point of confusion (fix the guide).
- Partner feedback: one GitHub issue each, labelled `feedback`.
- Anything that failed: an issue before the release is tagged.

## Release (after the test passes)

1. Merge the Sprint 2 pull requests; `main` green.
2. `git tag -s v0.2.0 -m "v0.2.0" && git push origin v0.2.0`
3. Verify the signature from a clean machine (`docs/releases.md`) before announcing.
4. Move the changelog's "unreleased" to the date.
