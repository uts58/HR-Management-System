# syntax=docker/dockerfile:1

ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    TZ=UTC

FROM base AS deps
COPY package.json package-lock.json .npmrc ./
# Only the manifests are copied so source edits never invalidate this layer.
# The root postinstall (prisma generate) needs the schema, and the builder
# stage runs it anyway, so it is dropped here; dependency install scripts
# (prisma engines, esbuild) still run.
RUN --mount=type=cache,target=/root/.npm     npm pkg delete scripts.postinstall && npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV SKIP_ENV_VALIDATION=1
RUN npx prisma generate && npm run build
RUN node_modules/.bin/esbuild scripts/create-admin.ts --bundle --platform=node --format=esm \
      --packages=external --tsconfig=scripts/tsconfig.cli.json \
      --outfile=/out/create-admin.mjs

FROM base AS migrator
ENV NODE_ENV=production \
    PRISMA_HIDE_UPDATE_MESSAGE=1
RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs migrator
COPY --from=deps --chown=migrator:nodejs /app/node_modules ./node_modules
COPY --chown=migrator:nodejs package.json prisma7.config.ts ./
COPY --chown=migrator:nodejs prisma ./prisma
COPY --from=builder --chown=migrator:nodejs /out/create-admin.mjs ./create-admin.mjs
USER migrator
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

FROM node:${NODE_VERSION}-alpine AS runner
RUN apk add --no-cache tini
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TZ=UTC \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]
