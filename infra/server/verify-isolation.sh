#!/usr/bin/env bash
# Proves on the live server that each process is confined. Prints PASS/FAIL, never a secret.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (expected $2, got $3)"; fail=1; fi; }
api=$(container api) mcp=$(container mcp) db=$(container db)
val() { grep "^$2=" "$ENV_DIR/$1" | cut -d= -f2-; }
sees() { if docker exec "$1" sh -c 'env; cat /proc/1/environ' 2>/dev/null | tr '\0' '\n' | grep -qF "$2"; then echo yes; else echo no; fi; }
reach() { docker exec "$1" node -e "const s=require('net').connect($3,'$2');s.setTimeout(3000);s.on('connect',()=>{console.log('open');process.exit()});for(const e of ['error','timeout'])s.on(e,()=>{console.log('closed');process.exit()})"; }

check "api logs in as app_human" yes "$(sees "$api" "$(val db.env APP_HUMAN_PASSWORD)")"
check "mcp logs in as app_agent" yes "$(sees "$mcp" "$(val db.env APP_AGENT_PASSWORD)")"
for k in OWNER APP_HUMAN POSTGRES; do check "mcp does not hold the $k password" no "$(sees "$mcp" "$(val db.env "$([ $k = POSTGRES ] && echo POSTGRES_PASSWORD || echo ${k}_PASSWORD)")")"; done
for k in OWNER APP_AGENT; do check "api does not hold the $k password" no "$(sees "$api" "$(val db.env ${k}_PASSWORD)")"; done
check "mcp can reach the database" open "$(reach "$mcp" db 5432)"
check "mcp cannot reach api" closed "$(reach "$mcp" api 3000)"
check "api cannot reach mcp" closed "$(reach "$api" mcp 3001)"
if [ "$STACK" = live ]; then
  check "live containers publish no ports" 0 "$(docker ps -f "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | grep -c -- '->')"
  check "live has no test or development sign-in" 0 "$(docker inspect -f '{{join .Config.Env "\n"}}' "$api" "$mcp" | grep -cE '^DEV_SIGN_IN|access\.test')"
else
  check "test ports answer on the server itself only" 0 "$(docker ps -f "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | tr ',' '\n' | grep -- '->' | grep -vc '127.0.0.1:')"
  check "test has no tunnel" 0 "$(docker ps -a -q -f "label=com.docker.compose.project=$PROJECT" -f label=com.docker.compose.service=cloudflared | wc -l)"
  check "test shares no password with live" 0 "$(cat "$ENV_DIR"/*.env | grep -cF -f <(grep PASSWORD= /etc/deal-pipeline/db.env | cut -d= -f2-))"
  check "agent process cannot borrow a person's test sign-in" 403 "$(docker exec "$mcp" node -e "fetch('http://access.test:4000/').then(r=>console.log(r.status),()=>console.log('error'))")"
  live=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$(docker ps -q -f label=com.docker.compose.project=deal-pipeline -f label=com.docker.compose.service=db)")
  for ip in $live; do for who in "$api" "$mcp"; do check "test process cannot reach the live database" closed "$(reach "$who" "$ip" 5432)"; done; done
fi
check "server listens publicly on SSH only" 22 "$(ss -Hltn | awk '{print $4}' | grep -v -E '^(127\.|\[::1\])' | sed 's/.*://' | sort -un | xargs)"
super=$(docker run --rm --network "${PROJECT}_data_mcp" --env-file "$ENV_DIR/db.env" postgres:17-bookworm sh -c 'PGPASSWORD=$POSTGRES_PASSWORD psql -h db -U postgres -d deal_pipeline -c "select 1"' >/dev/null 2>&1 && echo allowed || echo refused)
check "database superuser cannot log in over the network" refused "$super"
roles=$(docker exec "$db" psql -XqAt -U postgres -d postgres -c "select string_agg(rolname,',' order by rolname) from pg_roles where rolname in ('owner','app_human','app_agent') and not (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication)")
check "three plain database roles" "app_agent,app_human,owner" "$roles"
exit $fail
