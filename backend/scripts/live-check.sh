#!/bin/sh
exec bun run --no-env-file /app/scripts/live-check.ts "$@"
