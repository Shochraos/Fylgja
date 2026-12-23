FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS frontend-build

WORKDIR /build/frontend

COPY frontend/package.json frontend/bun.lock ./
RUN bun install --no-env-file --frozen-lockfile --ignore-scripts

COPY frontend ./
RUN bun run --no-env-file build

FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS ml-build

COPY --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /usr/local/bin/uv
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl python3 && rm -rf /var/lib/apt/lists/*

WORKDIR /build/ml

COPY ml/pyproject.toml ml/uv.lock ./
COPY ml/src ./src
RUN UV_PROJECT_ENVIRONMENT=/app/ml UV_PYTHON=/usr/bin/python3 UV_PYTHON_DOWNLOADS=never uv sync --locked --no-dev --no-editable --compile-bytecode
# The packages bring their developers' own tests and PyTorch's C++ headers, about 320 MB that nothing here uses.
RUN find /app/ml -type d '(' -name tests -o -path '*/torch/include' -o -path '*/torch/test' ')' -prune -exec rm -rf {} +
COPY ml/fetch-model.sh ./
RUN ./fetch-model.sh /app/ml/share/chronos-3-mini
# This runs here, because a chmod in the final stage would store the whole environment a second time.
RUN chmod -R a+rX /app/ml

FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4

RUN apt-get update && apt-get install --yes --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/package.json backend/bun.lock ./
COPY backend/patches ./patches
RUN bun install --no-env-file --frozen-lockfile --production --ignore-scripts

COPY backend/src ./src
COPY backend/scripts ./scripts
COPY backend/drizzle ./drizzle
COPY --from=frontend-build /build/frontend/dist ./frontend
RUN chmod -R a+rX /app
COPY --from=ml-build /app/ml ./ml
RUN install -d -o bun -g bun -m 0700 /config

USER bun

ENV FRONTEND_DIR=/app/frontend
ENV ML_PYTHON=/app/ml/bin/python

EXPOSE 8080

ENTRYPOINT ["bun", "run", "--no-env-file", "scripts/serve.ts"]
