#!/usr/bin/env bash
# clean-start.sh save      keeps the database as it is now as the clean starting point
# clean-start.sh restore   puts that back; the database being replaced is kept under a new name
set -euo pipefail
umask 077
here=$(dirname "$(readlink -f "$0")")
. "$here/common.sh"
file=$DUMPS/clean-start.dump
case "${1:-}" in
  save)
    [ ! -e "$file" ] || mv "$file" "$DUMPS/clean-start-until-$(date -u +%Y%m%dT%H%M%SZ).dump"
    cp "$("$here/backup.sh" clean-start)" "$file"; echo "Saved clean starting data." ;;
  restore)
    [ -s "$file" ] || { echo "No clean starting data has been saved." >&2; exit 1; }
    "$here/backup.sh" before-clean-start
    "$here/restore.sh" "$file" --replace-live
    "$here/release.sh" migrate ;;
  *) echo "usage: clean-start.sh save|restore" >&2; exit 64 ;;
esac
