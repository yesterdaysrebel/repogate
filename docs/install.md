# Installing RepoGate (self-hosted)

This guide takes you from nothing to a first change made through Slack. Plan on **under an hour**. Work through it in order; each step says how to check it worked.

You will create:

- two private-or-protected GitHub repositories (settings and policy),
- two GitHub Apps (access and settings),
- one Slack app,
- one container running RepoGate.

RepoGate makes **outbound** connections only (GitHub's API and Slack's Socket Mode). It needs no inbound port, no public address and no webhook.

## 0. Before you start

| You need | Why |
| --- | --- |
| Owner of the GitHub organization | To create the apps and the policy branch ruleset |
| GitHub Team or above, **or** a public policy repository | Branch rulesets on a **private** repository need GitHub Team. On GitHub Free, make the policy repository public: it holds rules, not secrets. Both work. |
| A machine with Docker (or any container platform) | Outbound HTTPS to `api.github.com`, `github.com`, `slack.com` and `wss-*.slack.com` |
| Admin of the Slack workspace | To install the Slack app |
| The `gh` command-line tool, signed in as an owner | The commands below use it; the web interface works too |

Set these in your shell for the commands below:

```bash
export ORG=your-org
export IMAGE=ghcr.io/yesterdaysrebel/repogate:0.2.0
```

Until `0.2.0` is published, build the image from a clone of this repository: `docker build -t repogate:local .` and use `IMAGE=repogate:local` (and `REPOGATE_VERSION`/`image:` accordingly in the Compose file).

## 1. The settings repository

This is the record of every change. If you already use safe-settings, use its `admin` repository and skip creating one.

```bash
gh repo create "$ORG/admin" --private --add-readme
```

- It **must be private**: it records who asked for access and why. RepoGate refuses to start if it is public. A private repository works on every GitHub plan, because it needs no rulesets.
- Give **write access to administrators only** (organization base role "Read" or "No permission", no teams with write). Anyone who can write here can change access through safe-settings without RepoGate. RepoGate warns at start, and in `/readyz`, if others can write.

**Check:** `gh repo view "$ORG/admin" --json visibility` says `PRIVATE`.

## 2. The policy repository

The policy says who may ask for what, and who approves (see [policy.md](policy.md)). Changes to it need a reviewed pull request that no bot can approve.

```bash
gh repo create "$ORG/repogate-policy" --private --add-readme     # --public on GitHub Free
git clone "https://github.com/$ORG/repogate-policy" && cd repogate-policy
cp -R /path/to/repogate/deploy/templates/policy-repo/. .
sed -i "s/YOUR-ORG/$ORG/" .github/CODEOWNERS                       # and edit the team names in both files
git add -A && git commit -m "RepoGate policy" && git push
```

Now protect the branch: a pull request with one approval from a **code owner**, last push approved by someone else, no force push, no deletion, and **no bypass list**:

```bash
gh api -X POST "repos/$ORG/repogate-policy/rulesets" --input - <<'JSON'
{"name":"protect-policy","target":"branch","enforcement":"active","bypass_actors":[],
 "conditions":{"ref_name":{"include":["refs/heads/main"],"exclude":[]}},
 "rules":[{"type":"deletion"},{"type":"non_fast_forward"},
  {"type":"pull_request","parameters":{"required_approving_review_count":1,"dismiss_stale_reviews_on_push":true,
   "require_code_owner_review":true,"require_last_push_approval":true,"required_review_thread_resolution":false}}]}
JSON
```

**Check:** `gh api "repos/$ORG/repogate-policy/rules/branches/main" --jq '[.[].type]'` includes `"pull_request"`. RepoGate refuses to start without it.

## 3. The two GitHub Apps

RepoGate uses two apps so that no single key can both change access and rewrite the record ([record 0003](decisions/0003-github-apps.md)). The `setup` command creates each from its manifest with exactly the permissions it needs, and saves its private key to a file only you can read. It never prints the key.

```bash
mkdir -p keys && chmod 700 keys
docker run --rm -it -p 3000:3000 -v "$PWD/keys:/keys" --user "$(id -u):$(id -g)" "$IMAGE" \
  setup github-app --org "$ORG" --kind access --key-file /keys/access.pem
```

Open http://localhost:3000, click **Create the app on GitHub**, confirm on GitHub, and return to the terminal. Then do what it prints. A manifest cannot do these two things:

1. **Turn on device flow** on the access app: its settings page → **Enable Device Flow** → **Save changes**. People use it to link their Slack account to GitHub, and approvers use it to confirm high-risk approvals.
2. **Install it on selected repositories**: every repository RepoGate may manage, but **not** `admin` and **not** `repogate-policy`. RepoGate refuses to start if the access app can reach either. (Repositories RepoGate creates are added automatically.)

Then the settings app, installed on **only** `admin` and `repogate-policy`:

```bash
docker run --rm -it -p 3000:3000 -v "$PWD/keys:/keys" --user "$(id -u):$(id -g)" "$IMAGE" \
  setup github-app --org "$ORG" --kind settings --key-file /keys/settings.pem
```

**Without team changes:** use `--kind access-no-members` for the access app. It has no Members permission, so RepoGate cannot change team membership, and a stolen key cannot make anyone an organization owner ([threat model](security/threat-model.md) T1). RepoGate detects this and turns team changes off.

**Check:** `ls -l keys` shows two files with `-rw-------`.

## 4. The Slack app

1. At [api.slack.com/apps](https://api.slack.com/apps): **Create New App → From a manifest**, choose your workspace, and paste [deploy/slack/manifest.yaml](../deploy/slack/manifest.yaml).
2. **Basic Information → App-Level Tokens → Generate Token and Scopes**: name `socket`, scope `connections:write`. Copy the `xapp-…` token. (A manifest cannot create this.)
3. **Install App → Install to workspace → Allow**. Copy the **Bot User OAuth Token** (`xoxb-…`).

People use RepoGate in its own chat: open **RepoGate** under **Apps** in Slack and type `help`.

## 5. Configure and start

Create `repogate.env` next to the Compose file, readable by you only (`chmod 600 repogate.env`):

```bash
REPOGATE_GITHUB_ORG=your-org
REPOGATE_POLICY_REPOSITORY=repogate-policy
REPOGATE_SETTINGS_REPOSITORY=admin
REPOGATE_ACCESS_APP_ID=…            # printed by setup
REPOGATE_ACCESS_APP_CLIENT_ID=Iv…   # printed by setup
REPOGATE_SETTINGS_APP_ID=…          # printed by setup
REPOGATE_SLACK_BOT_TOKEN=xoxb-…
REPOGATE_SLACK_APP_TOKEN=xapp-…
# Optional:
# REPOGATE_APPROVAL_CHANNEL=C…       # also post approval requests to a channel
# REPOGATE_APPROVAL_TIMEOUT=24h
# REPOGATE_LOG_LEVEL=info
```

Start it with [deploy/docker-compose.yaml](../deploy/docker-compose.yaml), with the `keys` folder beside it. It runs as **your** user, so it can read the owner-only key files and write its `data` folder:

```bash
mkdir -p data
export REPOGATE_UID=$(id -u) REPOGATE_GID=$(id -g)
docker compose --env-file repogate.env -f docker-compose.yaml up -d
curl -s localhost:8080/readyz
```

Keep `data` on persistent storage; back it up if you like. Losing it loses only pending requests and chat links, never a record of a change ([record 0005](decisions/0005-storage.md)).

**Check:** `/readyz` answers `{"status":"ready", …}` with `github`, `policy` and `slack` all fine. If not, it names the failing part: see Troubleshooting. Any `warnings` there (for example, people who can write to the settings repository) are worth fixing.

## 6. A first change

In Slack, open RepoGate's chat:

1. `link`: enter the code at github.com/login/device. RepoGate says "Linked to GitHub as …".
2. `create-repo`: name `repogate-hello`, visibility Private, owning team one of yours.
3. RepoGate answers **Done**, with links to the new repository and to the commit in `admin`.

**Check:** the commit in `admin` names you as requester, and `.github/repos/repogate-hello.yml` exists.

Approvers must link too (step 1) before they can receive approval requests.

## If you use safe-settings

- Point RepoGate at safe-settings' admin repository as the settings repository. safe-settings ignores the `repogate/` folder.
- Give safe-settings' own app **Organization → Custom organization roles: Read**. Without it, safe-settings silently skips removing teams from repositories (spike S3). RepoGate removes access through the API itself either way.

## Configuration reference

| Variable | Default | Meaning |
| --- | --- | --- |
| `REPOGATE_GITHUB_ORG` | — | Organization |
| `REPOGATE_POLICY_REPOSITORY`, `REPOGATE_POLICY_BRANCH`, `REPOGATE_POLICY_PATH` | —, `main`, `policy.yaml` | Where the policy is read from. Always this branch, never "the default branch". |
| `REPOGATE_SETTINGS_REPOSITORY`, `REPOGATE_SETTINGS_BRANCH` | —, `main` | Where changes are recorded |
| `REPOGATE_ACCESS_APP_ID`, `…_PRIVATE_KEY_FILE`, `…_CLIENT_ID` | — | The access app (client ID enables linking) |
| `REPOGATE_SETTINGS_APP_ID`, `…_PRIVATE_KEY_FILE` | — | The settings app |
| `REPOGATE_SLACK_BOT_TOKEN`, `REPOGATE_SLACK_APP_TOKEN` | — | Slack (`xoxb-`, `xapp-`) |
| `REPOGATE_APPROVAL_CHANNEL` | none | Also post approval requests to this channel |
| `REPOGATE_APPROVAL_TIMEOUT` | `24h` | Undecided requests expire after this long |
| `REPOGATE_STORE_PATH` | `/data/repogate.db` | Working state; keep `/data` on a persistent volume |
| `REPOGATE_HEALTH_PORT` | `8080` | `/healthz` and `/readyz` |
| `REPOGATE_LOG_LEVEL` | `info` | |
| `REPOGATE_ALLOW_UNPROTECTED_POLICY` | `false` | **Test setups only.** Start without a protected policy branch |
| `REPOGATE_ALLOW_INSECURE_SETUP` | `false` | **Test setups only.** Start despite failed start-up checks (for example one app for both roles) |

## Troubleshooting

**RepoGate exits at start with "will not start until these are fixed".**
It lists each problem and how to fix it. The usual ones: the access app is installed on all repositories (choose selected repositories, leaving out `admin` and `repogate-policy`); an app has an extra permission (remove it in the app's settings, then accept the change on the installation); the settings repository is public.

**"The policy branch … is not protected".**
The ruleset from step 2 is missing or not active, or the branch name differs from `REPOGATE_POLICY_BRANCH`. On GitHub Free, rulesets need a public repository.

**Slack says "/repogate failed because the app did not respond".**
RepoGate is not running or cannot reach Slack. Check `curl localhost:8080/readyz`: `slack` shows `reconnecting` while the connection is down. It reconnects by itself once the network is back (spike S1); the request is not queued, so ask again.

**`link` says "GitHub said: Device Flow must be explicitly enabled for this App".**
Step 3, item 1: tick **Enable Device Flow** on the access app and **Save changes** at the bottom of the page.

**A request is refused with "Nobody in … can approve yet".**
None of the approver group's members has linked their account. Ask them to type `link` in RepoGate's chat.

**`/readyz` says `github: unreachable`.**
The container cannot reach `api.github.com`, or a key is wrong. The logs (`docker compose logs repogate`) say which; keys and tokens are never printed.

**The policy was changed but RepoGate still uses the old one.**
RepoGate re-reads it every minute. If the new version is invalid, the logs give the line and field, and the last valid policy stays in force.
