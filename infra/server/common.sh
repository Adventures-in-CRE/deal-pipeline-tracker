# shellcheck shell=bash
# Which copy a script acts on. STACK=live (default) or STACK=test.
STACK=${STACK:-live}
ROOT=/opt/deal-pipeline
case $STACK in
  live) PROJECT=deal-pipeline ENV_DIR=/etc/deal-pipeline STATE=$ROOT/state DUMPS=/var/backups/deal-pipeline ;;
  test) PROJECT=deal-pipeline-test ENV_DIR=/etc/deal-pipeline-test STATE=$ROOT/state-test DUMPS=/var/backups/deal-pipeline-test ;;
  *) echo "STACK must be live or test" >&2; exit 64 ;;
esac
export ENV_DIR
mkdir -p "$STATE"; install -d -m 0700 "$DUMPS"
container() { docker ps -q -f "label=com.docker.compose.project=$PROJECT" -f "label=com.docker.compose.service=$1"; }
read_state() { cat "$STATE/$1" 2>/dev/null || true; }
