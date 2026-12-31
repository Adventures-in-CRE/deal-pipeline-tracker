#!/usr/bin/env bash
# Dumps the database and checks the dump is readable. Nightly by timer; also before each deploy.
set -euo pipefail
umask 077
. "$(dirname "$(readlink -f "$0")")/common.sh"
DIR=$DUMPS
out="$DIR/deal_pipeline-$(date -u +%Y%m%dT%H%M%SZ)-${1:-nightly}.dump"
db=$(container db)
[ -n "$db" ] || { echo "Database is not running." >&2; exit 1; }
trap 'rm -f "$out.part"' EXIT
docker exec "$db" pg_dump -U postgres -Fc deal_pipeline > "$out.part"
docker exec -i "$db" pg_restore --list < "$out.part" >/dev/null
mv "$out.part" "$out"
# Old dumps go only after a new one is safely written.
find "$DIR" -name 'deal_pipeline-*.dump' -mtime +14 -delete
echo "$out"
