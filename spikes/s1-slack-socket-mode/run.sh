#!/usr/bin/env bash
# Starts the spike app in a container named repogate-spike-s1.
# Needs SLACK_BOT_TOKEN and SLACK_APP_TOKEN in .env (see README.md).
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Create .env first (see README.md)"; exit 1; }
docker run --rm -it --name repogate-spike-s1 --env-file .env \
  -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:22-alpine \
  sh -c 'npm ci --no-audit --no-fund --silent && node app.mjs'
