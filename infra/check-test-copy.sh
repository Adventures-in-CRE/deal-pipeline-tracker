#!/usr/bin/env bash
# Checks sign-in on the private test copy, through SSH, the way a tester reaches it. Changes no data.
set -uo pipefail
HOST="${DEPLOY_HOST:-deal-pipeline}"
forwards=(); for p in 4000 4001 4002 4003 4004 4005; do forwards+=(-L "$p:127.0.0.1:$p"); done
ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -f "${forwards[@]}" "$HOST" sleep 40 || exit 1
fail=0
is() { if [ "$2" = "$3" ]; then echo "PASS  $1: $3"; else echo "FAIL  $1: got $3, wanted $2"; fail=1; fi; }
code() { curl -s -o /dev/null -m 8 -w '%{http_code}' "$@"; }
is "Alex's port" admin "$(curl -s -m 8 localhost:4000/api/me | jq -r .role)"
is "Sam's port" member "$(curl -s -m 8 localhost:4002/api/me | jq -r .role)"
is "signed in but not on the list" 403 "$(code localhost:4003/api/deals)"
is "no sign-in, API" 401 "$(code localhost:4004/api/deals)"
is "no sign-in, page" 401 "$(code localhost:4004/)"
is "spoofed email header" 401 "$(code -H 'Cf-Access-Authenticated-User-Email: alex@example.com' localhost:4004/api/deals)"
while read -r kind want token; do is "token: $kind" "$want" "$(code -H "Cf-Access-Jwt-Assertion: $token" localhost:4004/api/deals)"; done < <(
  ssh -o BatchMode=yes "$HOST" 'for k in "good 200" "agent 401" "expired 401" "wrong-audience 401" "wrong-issuer 401" "wrong-key 401" "unsigned 401" "unlisted 403"; do set -- $k; echo "$1 $2 $(docker exec deal-pipeline-test-access-1 node mint.mjs $1)"; done')
change() { code -X POST -H 'content-type: application/json' -d '{}' "$@" localhost:4002/api/deals; }
is "change from another website" 403 "$(change -H 'Origin: https://evil.example')"
is "change with no origin" 403 "$(change)"
is "empty change from our own page (allowed in, then rejected)" 400 "$(change -H 'Origin: http://localhost:4002')"
exit $fail
