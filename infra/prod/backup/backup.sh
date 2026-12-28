#!/usr/bin/env bash
# Production database backup to the encrypted OSS bucket (B1-26c): backup.sh full|diff|incr
# pigsty/install.sh made sure the stanza exists; creating it again would fail while WAL is being archived. pgBackRest itself
# turns the first run into a full backup.
set -euo pipefail
TYPE="${1:-}"
[[ "$TYPE" =~ ^(full|diff|incr)$ ]] || { echo 'usage: backup.sh full|diff|incr' >&2; exit 2; }
# shellcheck source=../pg.sh
source "$(dirname "$0")/../pg.sh"
pgb() { as_pg_limited pgbackrest --stanza="$STANZA" --log-level-console=warn "$@"; }
pgb check
pgb --type="$TYPE" backup
echo "[backup] $TYPE backup finished"
