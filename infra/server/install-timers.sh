#!/usr/bin/env bash
set -euo pipefail
unit() { # name schedule script
  printf '[Unit]\nDescription=Deal Pipeline %s\nAfter=docker.service\n[Service]\nType=oneshot\nExecStart=/opt/deal-pipeline/current/infra/server/%s\n' "$1" "$3" > "/etc/systemd/system/deal-pipeline-$1.service"
  printf '[Unit]\nDescription=Deal Pipeline %s\n[Timer]\nOnCalendar=%s\nPersistent=true\n[Install]\nWantedBy=timers.target\n' "$1" "$2" > "/etc/systemd/system/deal-pipeline-$1.timer"
}
unit backup '*-*-* 07:15:00' backup.sh
unit health '*:0/5' healthcheck.sh
systemctl daemon-reload
systemctl enable --now deal-pipeline-backup.timer deal-pipeline-health.timer
