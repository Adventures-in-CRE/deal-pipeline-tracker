#!/usr/bin/env bash
# Puts the previous release back. The database is not touched.
set -euo pipefail
exec ssh -o BatchMode=yes "${DEPLOY_HOST:-deal-pipeline}" /opt/deal-pipeline/current/infra/server/release.sh rollback
