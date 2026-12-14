FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS frontend-build

WORKDIR /build/frontend

COPY frontend/package.json frontend/bun.lock ./
RUN bun install --no-env-file --frozen-lockfile --ignore-scripts

COPY frontend ./
RUN bun run --no-env-file build

FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a

WORKDIR /app

COPY backend/package.json backend/bun.lock ./
COPY backend/patches ./patches
RUN bun install --no-env-file --frozen-lockfile --production --ignore-scripts

COPY backend/src ./src
COPY backend/scripts ./scripts
COPY backend/drizzle ./drizzle
COPY --from=frontend-build /build/frontend/dist ./frontend
RUN chmod -R a+rX /app
RUN install -o root -g root -m 0755 scripts/live-check.sh /usr/local/bin/live-check
RUN install -d -o bun -g bun -m 0700 /config

USER bun

ENV FINANCE_TRACKER_FRONTEND_DIR=/app/frontend

EXPOSE 8080

ENTRYPOINT ["bun", "run", "--no-env-file", "scripts/serve.ts"]
