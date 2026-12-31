#!/usr/bin/env bash
# restore.sh <dump>                 restores into a scratch database, reports, then drops it
# restore.sh <dump> --replace-live  replaces the live database (keeps the old one, renamed)
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
dump=$1 mode=${2:-scratch}
db=$(container db)
[ -s "$dump" ] && [ -n "$db" ] || { echo "Need a dump file and a running database." >&2; exit 1; }
sql() { docker exec -i "$db" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"; }
new="restore_$(date -u +%Y%m%d%H%M%S)"
sql -d postgres -c "CREATE DATABASE $new OWNER owner TEMPLATE template0"
sql -d postgres -c "REVOKE ALL ON DATABASE $new FROM PUBLIC"
trap '[ -z "$new" ] || sql -d postgres -c "DROP DATABASE IF EXISTS $new WITH (FORCE)"' EXIT
docker exec -i "$db" pg_restore -U postgres -d "$new" --exit-on-error < "$dump"
# Exact row count for every table, so two databases can be compared.
counts="SELECT format('%I.%I',schemaname,tablename)||' '||(xpath('/row/n/text()',query_to_xml(format('SELECT count(*) AS n FROM %I.%I',schemaname,tablename),false,true,'')))[1] FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1"
echo "Restored tables and rows:"; sql -d "$new" -c "$counts"
if [ "$mode" = --replace-live ]; then
  apps=$(container api; container mcp)
  # shellcheck disable=SC2086
  [ -z "$apps" ] || docker stop $apps >/dev/null
  old="replaced_${new#restore_}"
  sql -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='deal_pipeline'" >/dev/null
  sql -d postgres <<SQL
BEGIN;
ALTER DATABASE deal_pipeline RENAME TO $old;
ALTER DATABASE $new RENAME TO deal_pipeline;
REVOKE CONNECT ON DATABASE $old FROM app_human, app_agent;
GRANT CONNECT ON DATABASE deal_pipeline TO app_human, app_agent;
COMMIT;
SQL
  new=""
  # shellcheck disable=SC2086
  [ -z "$apps" ] || docker start $apps >/dev/null
  echo "Live database replaced. The old one is kept as $old."
else
  echo "Scratch restore worked; dropping it."
fi
