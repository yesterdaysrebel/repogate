#!/usr/bin/env bash
# Lists, then deletes after confirmation, every repository named spike-s2-*
# in the TEST organization, and the spike team. Needs gh with the delete_repo
# scope: gh auth refresh -s delete_repo
set -euo pipefail
ORG="${1:?org}"
REPOS="$(gh repo list "$ORG" --limit 500 --json name --jq '.[].name | select(startswith("spike-s2-"))')"
echo "Will delete in $ORG:"; echo "$REPOS" | sed 's/^/  /'; echo "  team spike-s2-team"
read -r -p "Type the organization name to confirm: " ok
[ "$ok" = "$ORG" ] || { echo "Cancelled"; exit 1; }
for r in $REPOS; do gh repo delete "$ORG/$r" --yes; done
gh api -X DELETE "orgs/$ORG/teams/spike-s2-team" || true
