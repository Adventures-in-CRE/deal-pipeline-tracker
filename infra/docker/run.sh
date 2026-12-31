#!/bin/sh
# One entry point per process. Plain node, because the container filesystem is read-only.
set -eu
case "${1:-}" in
  api)     cd /app/apps/api && exec node dist/server.js ;;
  mcp)     cd /app/apps/mcp && exec node dist/server.js ;;
  migrate) cd /app/packages/core && exec node dist/cli/migrate.js ;;
  samples) cd /app/packages/core && exec node dist/cli/import-samples.js ../../data/sample-deals.json ;;
  *) echo "usage: run api|mcp|migrate|samples" >&2; exit 64 ;;
esac
