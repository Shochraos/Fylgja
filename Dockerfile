FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a

WORKDIR /app

COPY backend/package.json backend/bun.lock ./
COPY backend/patches ./patches
RUN bun install --no-env-file --frozen-lockfile --production --ignore-scripts

COPY backend/src ./src
COPY backend/scripts ./scripts
COPY backend/drizzle ./drizzle
RUN chmod -R a+rX /app

USER bun

ENTRYPOINT ["bun", "run", "--no-env-file", "scripts/live-check.ts"]
