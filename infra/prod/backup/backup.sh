#!/usr/bin/env bash
# Production database backup to the encrypted OSS bucket (B1-26c): backup.sh full|diff|incr
# Creates the stanza on first use; pgBackRest itself turns the first run into a full backup.
set -euo pipefail
TYPE="${1:-}"
[[ "$TYPE" =~ ^(full|diff|incr)$ ]] || { echo 'usage: backup.sh full|diff|incr' >&2; exit 2; }
pgb() { docker exec -u postgres couli-prod-pg pgbackrest --stanza=couli "$@"; }
pgb stanza-create
pgb check
pgb --type="$TYPE" backup
echo "[backup] $TYPE backup finished"
