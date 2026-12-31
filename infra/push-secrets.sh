#!/usr/bin/env bash
# push-secrets.sh [--test]   Writes one env file per process on the server. Prints names only.
# Live values come from ~/.secrets/deal-pipeline, test values from its test/ folder.
set -euo pipefail
S="${SECRETS_DIR:-$HOME/.secrets/deal-pipeline}" HOST="${DEPLOY_HOST:-deal-pipeline}" T=/etc/deal-pipeline stack=live
if [ "${1:-}" = --test ]; then
  stack=test S=$S/test T=/etc/deal-pipeline-test; umask 077; mkdir -p "$S"
  for r in postgres owner app_human app_agent; do [ -s "$S/db-$r.txt" ] || openssl rand -hex 24 > "$S/db-$r.txt"; done
fi
v() { tr -d '\r\n' < "$S/$1.txt"; }
opt() { [ -s "$S/$1.txt" ] && v "$1" || true; }
url() { echo "postgresql://$1:$(v "db-$1")@db:5432/deal_pipeline"; }
common() { # port origin aud
  printf 'NODE_ENV=production\nHOST=0.0.0.0\nPORT=%s\nPUBLIC_ORIGIN=%s\n' "$1" "$2"
  if [ $stack = test ]; then printf 'CF_ACCESS_TEAM_DOMAIN=https://access.test:8443\nCF_ACCESS_AUD=%s\n' "$3"
  else printf 'CF_ACCESS_TEAM_DOMAIN=%s\nCF_ACCESS_AUD=%s\n' "$(opt access-team-domain)" "$(opt "$3")"; fi
}
if [ $stack = test ]; then origin=https://pipeline.test web=test-web mcp=test-mcp; else origin=https://pipeline.example.com web=access-aud-api mcp=access-aud-mcp; fi
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; chmod 700 "$d"
printf 'POSTGRES_PASSWORD=%s\nOWNER_PASSWORD=%s\nAPP_HUMAN_PASSWORD=%s\nAPP_AGENT_PASSWORD=%s\n' "$(v db-postgres)" "$(v db-owner)" "$(v db-app_human)" "$(v db-app_agent)" > "$d/db.env"
printf 'NODE_ENV=production\nDATABASE_URL=%s\nDATABASE_URL_OWNER=%s\n' "$(url owner)" "$(url owner)" > "$d/migrate.env"
{ common 3000 "$origin" "$web"; printf 'DATABASE_URL=%s\n' "$(url app_human)"; } > "$d/api.env"
{ common 3001 "$origin" "$mcp"; printf 'DATABASE_URL=%s\n' "$(url app_agent)"; } > "$d/mcp.env"
[ $stack = test ] || printf 'TUNNEL_TOKEN=%s\n' "$(opt tunnel-token)" > "$d/tunnel.env"
# The test copy never gets a tunnel token; compose only needs the file to exist.
[ $stack = live ] || : > "$d/tunnel.env"
tar -C "$d" -c . | ssh -o BatchMode=yes "$HOST" "umask 077; mkdir -p $T && chmod 700 $T && tar -C $T -x --no-same-owner --no-overwrite-dir && chmod 600 $T/*.env && ls $T | xargs echo $stack:"
