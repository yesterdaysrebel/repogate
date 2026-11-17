# Spike S3: safe-settings compatibility (S0-06)

Runbook for [spike S3](../../PLAN.md#s3--safe-settings-compatibility-one-day). No product code: the spike runs [safe-settings](https://github.com/github/safe-settings) by itself and acts as RepoGate by hand with `gh`, to see how the two interact. Record each result in `docs/spikes/S3-safe-settings.md` as you go.

## Needs

- The Team test organization (P-04), as an owner.
- A second account in the organization (`TEST_USER`).
- Docker and the `gh` CLI.

## Setup

1. **Create the repositories** (replace `ORG`):
   ```bash
   gh repo create ORG/admin --private --add-readme
   gh repo create ORG/spike-s3-target --private --add-readme
   ```
   `admin` is the settings repository safe-settings reads by default.
2. **Copy the fixtures** into `admin` and push to its default branch:
   ```bash
   git clone https://github.com/ORG/admin /tmp/s3-admin
   cp -R fixtures/. /tmp/s3-admin/
   sed -i "s/TEST_USER/<second account>/; s/OWNER/<your login>/" /tmp/s3-admin/repogate/ledger/2026/11/spike-0001.yaml
   cd /tmp/s3-admin && git add -A && git commit -m "spike S3 fixtures" && git push
   ```
3. **Deploy safe-settings** (as run on 2026-11-17: built from tag `3.0.0` with its own Dockerfile, with a separate `smee-client` container relaying webhooks, because the image leaves out `smee-client`. Its app needs **Organization → Custom organization roles: read**, or it silently skips removing teams). Follow its README for the release you use (note the version in the report). Create its GitHub App from the repository's `app.yml`, install it on the test organization, and run its container locally with a tunnel such as smee.io for webhooks. Set these environment variables:
   - `ADMIN_REPO=admin`
   - `CRON=*/2 * * * *` (a full sync every 2 minutes, so drift shows up quickly)
   - `DEPLOYMENT_CONFIG_FILE` pointing at `deployment-settings.yml`, which limits it to `spike-s3-target`.

   Check the `restrictedRepos` keys in `fixtures/deployment-settings.yml` against that release's documentation.
4. **Confirm it works.** Change `has_wiki` in `admin/.github/settings.yml` to `true`, push, and check that `spike-s3-target` gains a wiki within one sync. Change it back.

"Force a full sync" below means: wait for the next cron run (2 minutes) and check the safe-settings log for a sync of `spike-s3-target`.

Useful checks:
```bash
gh api repos/ORG/spike-s3-target/collaborators --jq '.[].login'
gh api repos/ORG/spike-s3-target/invitations --jq '.[].invitee.login'
gh api repos/ORG/spike-s3-target/teams --jq '.[] | "\(.slug) \(.permission)"'
```

## Cases

### Case 1: does safe-settings ignore `repogate/ledger/`? (question 1)

1. Edit `repogate/ledger/2026/11/spike-0001.yaml` (for example change `expires_at`), commit and push.
2. Force a full sync.

**Want:** the log shows no error and no attempt to read or apply the ledger file. Nothing changes in `spike-s3-target`.

### Case 2: does it revert a change RepoGate made through the API but did not write to safe-settings' files? (question 3)

1. As yourself (standing in for the RepoGate app), add the collaborator directly:
   ```bash
   gh api -X PUT repos/ORG/spike-s3-target/collaborators/TEST_USER -f permission=push
   ```
2. Note the time. Force a full sync.

**Expected:** safe-settings removes the collaborator, or the invitation, because it is not in `.github/repos/spike-s3-target.yml`. Record how long it took. This confirms that RepoGate must write grants into safe-settings' files, not only its own ledger.

### Case 3: does it keep a change that is in both the API and its files? (question 2)

1. Add the collaborator to `.github/repos/spike-s3-target.yml`:
   ```yaml
   collaborators:
     - username: TEST_USER
       permission: push
   ```
   Commit and push (commit first, as RepoGate will).
2. Straight after, apply it through the API as in case 2.
3. Force a full sync, then another.

**Want:** the collaborator stays after both syncs. Also add a team the same way (`teams: [{name: <team>, permission: push}]` and `gh api -X PUT orgs/ORG/teams/<team>/repos/ORG/spike-s3-target -f permission=push`) and confirm it stays too.

### Case 4: is a temporary grant removed when its entry is deleted? (question 4)

1. Starting from case 3, delete the `TEST_USER` entry from `.github/repos/spike-s3-target.yml` and push. Do not touch the API.
2. Force a full sync.

**Want:** safe-settings removes the collaborator. Record whether it was removed on the push event or only on the full sync, and how long it took. This decides whether RepoGate's expiry must also call the API (belt and braces) or can rely on safe-settings.

Also try restoring prior access: give `TEST_USER` `pull` in the file and through the API, then repeat case 3 with `push` and case 4 by changing the entry back to `pull`. **Want:** the user is left with `pull`, not removed.

### Case 5: does commit-then-apply cause a harmful race? (question 5)

1. Add a collaborator entry to the file and push.
2. Immediately apply the same grant through the API.
3. Repeat five times, alternating the gap between steps 1 and 2: none, 5 seconds, 30 seconds.
4. Check the safe-settings log and the API responses.

**Harmless means:** whichever applies first, the end state is the same, and the second write returns success (`201` or `204`, not an error). **Harmful means:** an error, a duplicate invitation, or a different end state. Record any API error text, because RepoGate's executor must handle it.

## Pass

Questions 1, 2 and 4 behave as wanted; question 5 is harmless or has a workaround.

## Clean up

Delete the safe-settings app and its smee channel, then `gh repo delete ORG/admin --yes` and `gh repo delete ORG/spike-s3-target --yes`.
