# syntax=docker/dockerfile:1
# RepoGate container image. One image, all-in-one mode for now (record 0001).
# Base image pinned by digest; Dependabot proposes updates.
FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
# Working state (record 0005); mount a persistent volume here.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
# Liveness only; readiness (GitHub, Slack, policy) is /readyz.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -q -O /dev/null "http://127.0.0.1:${REPOGATE_HEALTH_PORT:-8080}/healthz" || exit 1
ENTRYPOINT ["node", "dist/main.js"]
