#!/usr/bin/env bash
# Acts as a stranger, then as the agent's service token, against the public address.
# Usage: check-access.sh [service-token-name]   Safe any time; prints no secrets.
set -uo pipefail
H=pipeline.example.com D="${SECRETS_DIR:-$HOME/.secrets/deal-pipeline}" T="${1:-agent-fallback}"
# Asked of Cloudflare directly, so a stale local DNS cache cannot mislead.
IP=$(curl -s -m 10 -H 'accept: application/dns-json' "https://1.1.1.1/dns-query?name=$H&type=A" | jq -r '[.Answer[]?.data][0]')
get() { curl -s -m 15 --path-as-is --resolve "$H:443:$IP" -w '\n%{http_code}' "$@"; }
fail=0
want() { # label, allowed codes, response
  local code=${3##*$'\n'}
  if [[ " $2 " == *" $code "* ]] && ! { [ "$2" != 200 ] && grep -q '"process"' <<<"$3"; }; then echo "PASS  $1: $code"; else echo "FAIL  $1: got $code, wanted $2"; fail=1; fi
}
for p in / /healthz /api/deals /index.html /mcpx /.well-known/oauth-authorization-server; do want "stranger at $p" "302 401 403" "$(get "https://$H$p")"; done
for p in /mcp /mcp/ /mcp/x /MCP /%6dcp //mcp /x/../mcp; do want "stranger at $p" "302 401 403" "$(get "https://$H$p")"; done
want "stranger with a forged email header" "302 401 403" "$(get -H 'Cf-Access-Authenticated-User-Email: alex@example.com' "https://$H/")"
want "stranger with a forged assertion" "302 401 403" "$(get -H 'Cf-Access-Jwt-Assertion: eyJhbGciOiJub25lIn0.e30.' "https://$H/mcp")"
want "stranger with a made-up bearer token" "302 401 403" "$(get -H 'Authorization: Bearer nope' "https://$H/mcp")"
v() { tr -d '\r\n' < "$D/$T-$1.txt"; }
as_agent() { get -K - "https://$H$1" <<<"header = \"CF-Access-Client-Id: $(v client-id)\"
header = \"CF-Access-Client-Secret: $(v client-secret)\""; }
want "agent token refused at /" "401 403" "$(as_agent /)"
want "agent token refused at /api/deals" "401 403" "$(as_agent /api/deals)"
# Access treats these as /mcp, but the tunnel would send them to the people API. Both must refuse.
for p in /MCP /Mcp/x //mcp /x/../mcp; do want "agent token cannot reach the people API via $p" "401 403" "$(as_agent "$p")"; done
r=$(as_agent /mcp); echo "INFO  agent token at /mcp: ${r//$'\n'/ }" | cut -c1-240
exit $fail
