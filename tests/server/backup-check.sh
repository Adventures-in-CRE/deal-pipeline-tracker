#!/usr/bin/env bash
# O1: does a backup bring back everything? Test copy only; live is never touched.
# Needs infra/ on the server and the pipeline owner's go-ahead.
set -euo pipefail
HOST=${DEPLOY_HOST:-deal-pipeline} here=$(cd "$(dirname "$0")" && pwd)
S=/opt/deal-pipeline/current/infra/server P=deal-pipeline-test D=/var/backups/deal-pipeline-test
on() { ssh -o BatchMode=yes "$HOST" "$@"; }
# shellcheck disable=SC2016  # runs on the server
db='$(docker ps -q -f label=com.docker.compose.project='$P' -f label=com.docker.compose.service=db)'
sql="docker exec -i $db psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d deal_pipeline"
print() { on "$sql" < "$here/fingerprint.sql"; }
fail=0
check() { local what=$1; shift; if "$@"; then echo "PASS  $what"; else echo "FAIL  $what"; fail=1; fi; }

before=$(print)
[ "$(wc -l <<<"$before")" -gt 10 ] || { echo "Fingerprint looks wrong; stopping." >&2; exit 1; }
dump=$(on "STACK=test $S/backup.sh gate" | tail -1); echo "Dump: ${dump##*/}"
# A change after the dump, made with the agent's own login, so the comparison can fail.
on "$sql" <<<"set session authorization app_agent; insert into app.deals (name, received_on, source) values ('TEST-BK After the dump', app.today(), 'Backup test');"
changed=$(print)
check "control: the fingerprint notices one new deal" [ "$changed" != "$before" ]

# A damaged dump must be refused and must not disturb the running data.
on "head -c 20000 '$dump' > $D/damaged.dump"
refused() { ! on "STACK=test $S/restore.sh $D/damaged.dump --replace-live" >/dev/null 2>&1; }
check "a damaged dump is refused" refused
on "rm -f $D/damaged.dump"
check "data untouched after the damaged dump" [ "$(print)" = "$changed" ]

on "STACK=test $S/restore.sh '$dump' --replace-live" | tail -1
after=$(print)
check "after restore, every table, rule and permission matches" [ "$after" = "$before" ]
[ "$after" = "$before" ] || diff <(echo "$before") <(echo "$after") || true
if [ $fail = 0 ]; then echo "ALL PASSED. Now sign in, open a deal, and rerun db/agent-attack.mjs on the test copy."; else echo FAILED; fi
exit $fail
