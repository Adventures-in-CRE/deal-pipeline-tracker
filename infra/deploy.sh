#!/usr/bin/env bash
# deploy.sh [git-ref] [--placeholder] [--test]
# Sends a committed version to the server and makes it live, or with --test runs it only as the private test copy.
set -euo pipefail
ref=HEAD kind=app copy=live
for a in "$@"; do case $a in --placeholder) kind=placeholder ;; --test) copy=private ;; *) ref=$a ;; esac; done
HOST="${DEPLOY_HOST:-deal-pipeline}"
sha=$(git rev-parse --short=12 "$ref^{commit}")
id="$(date -u +%Y%m%d%H%M%S)-$sha"
# Only committed files travel, so nothing on this computer can leak in.
git -c core.autocrlf=false archive "$sha" | ssh -o BatchMode=yes "$HOST" "set -e; d=/opt/deal-pipeline/releases/$id; mkdir -p \$d; tar -x -C \$d; chmod 0755 \$d/infra/server/*.sh"
run="/opt/deal-pipeline/releases/$id/infra/server/release.sh"
if [ "$copy" = private ]; then ssh -o BatchMode=yes "$HOST" "STACK=test $run up $id $kind"; else ssh -o BatchMode=yes "$HOST" "$run deploy $id $kind"; fi
