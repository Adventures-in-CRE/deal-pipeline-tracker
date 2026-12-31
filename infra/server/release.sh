#!/usr/bin/env bash
# Runs on the server.
# Live: release.sh deploy <release-id> <app|placeholder> | rollback | publish | unpublish | status
# Test: STACK=test release.sh up [release-id] [app|placeholder] | down | wipe | status
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
exec 9>"$ROOT/lock"; flock -n 9 || { echo "Another release command is running." >&2; exit 1; }

compose() { # release-id args...
  local id=$1 dir=$ROOT/releases/$1/infra; shift
  local opts=(-p "$PROJECT" --project-directory "$dir" -f "$dir/compose.yaml")
  [ -f "$ROOT/releases/$id/HAS_MCP" ] && opts+=(--profile mcp)
  if [ "$STACK" = test ]; then opts+=(-f "$dir/compose.test.yaml")
  elif [ -f "$STATE/public" ]; then opts+=(--profile tunnel); fi
  APP_TAG=$id docker compose "${opts[@]}" "$@"
}
build() { # release-id app|placeholder
  local src=$ROOT/releases/$1 file=$ROOT/releases/$1/infra/docker/app.Dockerfile
  if [ "$2" = placeholder ]; then file=$src/infra/placeholder/Dockerfile; touch "$src/HAS_MCP"
  elif [ -f "$src/apps/mcp/package.json" ]; then touch "$src/HAS_MCP"; fi
  docker build -q -t "deal-pipeline-app:$1" -f "$file" "$src" >/dev/null
  # A fixed path, so the database container is not recreated on every release.
  install -m 0755 "$src/infra/db/init.sh" "$ROOT/db-init.sh"
}
migrate() { compose "$1" --profile migrate run --rm -T migrate; }
live_only() { [ "$STACK" = live ] || { echo "Not available for the test copy." >&2; exit 64; }; }
guard() { # Live must never carry a test setting, whatever the app itself checks.
  [ "$STACK" = test ] && return
  if grep -qE '^DEV_SIGN_IN' "$ENV_DIR"/*.env; then echo "Refusing: a development sign-in setting is in $ENV_DIR." >&2; exit 1; fi
  for f in api mcp; do
    grep -qxE 'CF_ACCESS_TEAM_DOMAIN=https://[a-z0-9-]+\.cloudflareaccess\.com' "$ENV_DIR/$f.env" || { echo "Refusing: $f.env does not trust Cloudflare Access." >&2; exit 1; }
  done
}
start() { compose "$1" up -d --wait --wait-timeout 150 --remove-orphans; }

case "${1:-}" in
  deploy)
    id=$2 kind=$3 src="$ROOT/releases/$2" cur=$(read_state current)
    live_only; guard
    [ "$id" != "$cur" ] || { echo "$id is already live"; exit 0; }
    build "$id" "$kind"
    compose "$id" up -d --wait --wait-timeout 150 db
    # A dump before every migration, so a bad one can be undone.
    [ -z "$cur" ] || "$src/infra/server/backup.sh" pre-deploy
    migrate "$id"
    if start "$id"; then
      [ -z "$cur" ] || echo "$cur" > "$STATE/previous"
      echo "$id" > "$STATE/current"; ln -sfn "$src" "$ROOT/current"
      echo "Live: $id"
    else
      compose "$id" logs --tail 40 api || true
      echo "New release is unhealthy." >&2
      [ -z "$cur" ] || { start "$cur" && echo "Put $cur back." >&2; }
      exit 1
    fi
    # Keep the five newest releases plus whatever is live or next in line.
    ls -1t "$ROOT/releases" | tail -n +6 | while read -r old; do
      [ "$old" = "$(read_state current)" ] || [ "$old" = "$(read_state previous)" ] || [ "$old" = "$(cat "$ROOT/state-test/current" 2>/dev/null)" ] && continue
      rm -rf "${ROOT:?}/releases/$old"; docker image rm "deal-pipeline-app:$old" >/dev/null 2>&1 || true
    done ;;
  up)
    # The private test copy. Uses the live build unless another release is named.
    [ "$STACK" = test ] || { echo "Use deploy for live." >&2; exit 64; }
    id=${2:-$(cat "$ROOT/state/current")}
    [ -z "${3:-}" ] || build "$id" "$3"
    if [ ! -f "$ENV_DIR/tls/sign.pem" ]; then # Test-only keys. They never leave the server.
      mkdir -p "$ENV_DIR/tls"
      openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=access.test -addext subjectAltName=DNS:access.test -keyout "$ENV_DIR/tls/key.pem" -out "$ENV_DIR/tls/cert.pem" 2>/dev/null
      openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$ENV_DIR/tls/sign.pem"
      chown -R 1000:1000 "$ENV_DIR/tls"
    fi
    compose "$id" build -q access
    compose "$id" up -d --wait --wait-timeout 150 db; migrate "$id"; start "$id"
    echo "$id" > "$STATE/current"; echo "Test copy is up on $id" ;;
  down|wipe)
    [ "$STACK" = test ] || { echo "Only the test copy can be taken down." >&2; exit 64; }
    if [ "$1" = wipe ]; then compose "$(read_state current)" down -v; else compose "$(read_state current)" down; fi ;;
  rollback)
    live_only; guard
    cur=$(read_state current) prev=$(read_state previous)
    [ -n "$prev" ] || { echo "No earlier release to go back to." >&2; exit 1; }
    start "$prev"
    echo "$prev" > "$STATE/current"; echo "$cur" > "$STATE/previous"; ln -sfn "$ROOT/releases/$prev" "$ROOT/current"
    echo "Live: $prev (was $cur). Database left as it is." ;;
  publish)
    live_only; guard
    # Only after infra/check-access.sh confirms Access turns strangers away.
    touch "$STATE/public"; start "$(read_state current)"; echo "Tunnel is on." ;;
  unpublish)
    live_only
    compose "$(read_state current)" rm -sf cloudflared; rm -f "$STATE/public"; echo "Tunnel is off. The address no longer reaches the app." ;;
  migrate)
    # Brings a restored, older database up to the running version.
    migrate "$(read_state current)" ;;
  samples)
    # Loads the fictional deals, credited to System. Uses the owner login, which no app process has.
    compose "$(read_state current)" --profile migrate run --rm -T migrate /app/run samples ;;
  status)
    cur=$(read_state current); echo "current: ${cur:-none}  previous: $(read_state previous)  stack: $STACK  public: $([ -f "$STATE/public" ] && echo yes || echo no)"
    [ -z "$cur" ] || compose "$cur" ps --format 'table {{.Service}}\t{{.Status}}' ;;
  *) echo "usage: see the top of release.sh" >&2; exit 64 ;;
esac
