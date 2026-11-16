#!/usr/bin/env bash
# Cuts the spike container's network for SECONDS (default 60), then restores it.
# Run in a second terminal while run.sh is running.
set -euo pipefail
SECONDS_OFF="${1:-60}"
NAME=repogate-spike-s1
NET="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$NAME")"
echo "$(date -u +%FT%TZ) cutting $NAME from $NET for ${SECONDS_OFF}s"
docker network disconnect "$NET" "$NAME"
sleep "$SECONDS_OFF"
docker network connect "$NET" "$NAME"
echo "$(date -u +%FT%TZ) network restored; watch for socket_connected in the app output"
