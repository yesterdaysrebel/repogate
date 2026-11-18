# syntax=docker/dockerfile:1
# RepoGate container image. One image, all-in-one mode for now (record 0001).
# Base image pinned by digest; Dependabot proposes updates.
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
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
