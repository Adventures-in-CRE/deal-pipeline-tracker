#!/usr/bin/env bash
# Exits non-zero and says why if anything needs attention. Runs every five minutes by timer.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
bad=0; say() { echo "UNHEALTHY: $*" >&2; bad=1; }
want="db api"; [ -f /opt/deal-pipeline/current/HAS_MCP ] && want="$want mcp"
for s in $want; do
  c=$(container "$s")
  [ -n "$c" ] && [ "$(docker inspect -f '{{.State.Health.Status}}' "$c")" = healthy ] || say "$s"
done
if [ -f /opt/deal-pipeline/state/public ]; then
  [ -n "$(container cloudflared)" ] || say tunnel
  # A stranger must be stopped by Access, never served by the app.
  for p in / /mcp /healthz; do
    code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "https://pipeline.example.com$p")
    case $code in 302|401|403) ;; *) say "public address answered $code at $p without sign-in" ;; esac
  done
fi
[ "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 85 ] || say "disk above 85%"
[ -n "$(find /var/backups/deal-pipeline -name '*.dump' -mmin -1560 -print -quit)" ] || say "no database dump in 26 hours"
[ $bad = 0 ] && echo healthy
exit $bad
