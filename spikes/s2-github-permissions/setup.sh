#!/usr/bin/env bash
# Creates the spike fixtures in a TEST organization, as an organization owner
# using the gh CLI: a team, a fixture repository, and a policy repository whose
# default branch is protected by a ruleset (one approving review, no bypass).
# Usage: ./setup.sh <org> <public|private>
#   Use "public" on GitHub Free (rulesets on private repositories need Team).
set -euo pipefail
ORG="${1:?org}"; VIS="${2:?public or private}"
TEAM=spike-s2-team; FIXTURE=spike-s2-fixture; POLICY=spike-s2-policy

gh api "orgs/$ORG/teams/$TEAM" >/dev/null 2>&1 || \
  gh api -X POST "orgs/$ORG/teams" -f name="$TEAM" -f privacy=closed >/dev/null
echo "team $TEAM ready"

for repo in "$FIXTURE" "$POLICY"; do
  gh api "repos/$ORG/$repo" >/dev/null 2>&1 || \
    gh api -X POST "orgs/$ORG/repos" -f name="$repo" -f visibility="$VIS" -F auto_init=true >/dev/null
  echo "repo $repo ready"
done

if [ "$(gh api "repos/$ORG/$POLICY/rulesets" --jq 'map(select(.name=="protect-policy")) | length')" = "0" ]; then
  gh api -X POST "repos/$ORG/$POLICY/rulesets" --input - >/dev/null <<'JSON'
{
  "name": "protect-policy",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": true,
        "required_review_thread_resolution": false } }
  ]
}
JSON
fi
echo "ruleset protect-policy active on $POLICY"
gh api "repos/$ORG/$POLICY/rulesets" --jq '.[] | "  \(.name): \(.enforcement)"'
