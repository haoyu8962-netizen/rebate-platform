#!/usr/bin/env bash
# Restore drill (B1-26c, ADR-0002 section 4): restore-drill.sh [<target time, e.g. 2026-12-26 12:00:00+08>]
# Restores the newest backup (or up to the given time) into a throwaway directory and server, runs
# the ledger invariants there and compares row counts with production. Never writes to production or
# to the backup repository. Stop staging first: the drill needs about 1 GB of memory.
# Prints one CSV line for rebate-private/ops/drills/records.csv.
set -Eeuo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
INVARIANTS="${COULI_INVARIANTS:-$HERE/../../../db/invariants/ledger}"
TARGET="${1:-}"
DATA="${COULI_PROD_DATA:-/data/couli-prod}"
COPY_DIR="$DATA/restore-drill"
UNIT=couli-prod-drill
# shellcheck source=../pg.sh
source "$HERE/../pg.sh"
STARTED="$(date +%s)"
[[ -d "$INVARIANTS" ]] || { echo "[drill] $INVARIANTS not found" >&2; exit 2; }
# Either exists: a drill is running or crashed. Never remove what this run did not create.
if [[ -e "$COPY_DIR" ]] || systemctl is-active -q "$UNIT"; then
  echo "[drill] $COPY_DIR or unit $UNIT already exists; check and remove it by hand" >&2; exit 2
fi
NEED="$(($(du -sm "$DATA/postgres" | cut -f1) * 2 + 1024))"
FREE="$(df -m --output=avail "$DATA" 2> /dev/null | tail -n 1 | tr -dc 0-9)"
[[ -n "$FREE" && "$FREE" -gt "$NEED" ]] || { echo "[drill] needs ${NEED} MB of disk, ${FREE:-unknown} MB free" >&2; exit 2; }
cleanup() { systemctl stop "$UNIT" > /dev/null 2>&1 || true; rm -rf "$COPY_DIR"; }
# mkdir fails when another drill got here first; only then is the directory ours to remove.
mkdir -m 700 "$COPY_DIR"
trap cleanup EXIT
chown postgres:postgres "$COPY_DIR"

# archive_mode=off, twice: the copy must never push WAL into the production repository. Its log goes to
# the journal, not into the directory of the production log.
RESTORE=(pgbackrest --stanza="$STANZA" --pg1-path="$COPY_DIR" --archive-mode=off --log-level-console=warn)
[[ -z "$TARGET" ]] || RESTORE+=(--type=time "--target=$TARGET" --target-action=promote)
job() { systemd-run --quiet --collect --slice=couliprod.slice -p User=postgres -p WorkingDirectory=/ -p MemoryMax=1G -p CPUQuota=100% -p OOMScoreAdjust=900 "$@"; }
job --wait --pipe "${RESTORE[@]}" restore
job --unit="$UNIT" "$PG_BIN/postgres" -D "$COPY_DIR" -c "config_file=$COPY_DIR/postgresql.conf" -c "hba_file=$COPY_DIR/pg_hba.conf" \
  -c archive_mode=off -c logging_collector=off -c log_destination=stderr -c listen_addresses= -c "unix_socket_directories=$COPY_DIR" -c shared_buffers=128MB
q() { psql_su -At -d couli "$@"; } # production
copy() { q -h "$COPY_DIR"; }
for _ in $(seq 1 120); do
  [[ "$(copy <<< 'SELECT NOT pg_is_in_recovery()' 2> /dev/null)" == t ]] && READY=1 && break
  # Stopped: for one, the target time is newer than the last archived WAL.
  systemctl is-active -q "$UNIT" || break
  sleep 1
done
[[ "${READY:-}" == 1 ]] || { journalctl -u "$UNIT" -n 20 --no-pager >&2; echo '[drill] FAILED: the restored database did not finish recovery' >&2; exit 1; }
RESTORED="$(date +%s)"

# The day the invariants check: the last one the daily run has closed for every app in the restored
# copy. The clock of this host says nothing about that (the run of yesterday starts at 01:00 +08).
CHECK_DATE="$(copy <<< 'SELECT min(d) FROM (SELECT max(accounting_date) AS d FROM app.daily_balances GROUP BY app_id) closed')"
CLOSED="$CHECK_DATE"
if [[ -n "$CLOSED" ]]; then
  echo "[drill] checking accounting date $CLOSED, the last closed one"
else
  CHECK_DATE=1970-01-01
  echo '[drill] no accounting date is closed yet: daily balances cannot be verified, the other checks run'
fi

FAILED=0
COUNTED=0
for file in "$INVARIANTS"/*.sql; do
  # Same convention as the daily runner: superseded files are skipped.
  name="$(basename "$file")"
  if grep -Eq "\"file\": *\"$name\"" "$INVARIANTS/superseded.json" 2> /dev/null; then continue; fi
  COUNTED=$((COUNTED + 1))
  if ! OUT="$({ echo "BEGIN READ ONLY; SELECT set_config('couli.check_date', '$CHECK_DATE', true) \\g /dev/null"; cat "$file"; printf '\n;ROLLBACK;\n'; } | copy 2>&1)"; then
    echo "[drill] invariant $name could not run" >&2; FAILED=1
  else
    # Columns: invariant | checked_rows | scope | ...; one row with scope "none" means no difference.
    DIFFERENCES="$(awk -F'|' '$3 != "none"' <<< "$OUT" | grep -c . || true)"
    [[ -n "$OUT" && "$DIFFERENCES" == 0 ]] || FAILED=1
    printf '[drill] invariant %s: checked %s, differences %s\n' "$name" "$(cut -d'|' -f2 <<< "$OUT" | head -n 1)" "$DIFFERENCES"
  fi
done
COUNTS="SELECT (SELECT count(*) FROM app.users) || '/' || (SELECT count(*) FROM app.orders) || '/' || (SELECT count(*) FROM app.ledger_entries) || '/' || (SELECT count(*) FROM app.config_items)"
LIVE="$(q <<< "$COUNTS")"
COPY="$(copy <<< "$COUNTS")"
echo "[drill] users/orders/ledger entries/config items: production $LIVE, restored $COPY (the copy may lag by the last minute)"
RESULT=passed
# An empty ledger proves that the restore works, not that the ledger survives it.
[[ "$(cut -d/ -f3 <<< "$COPY")" != 0 ]] || RESULT=passed-without-ledger-data
[[ -n "$CLOSED" || "$RESULT" != passed ]] || RESULT=passed-without-daily-balances
[[ "$FAILED" == 0 ]] || RESULT=failed
printf '%s,prod,%s,restore=%ss,invariants=%s,%s\n' "$(date +%F)" "${TARGET:-latest}" "$((RESTORED - STARTED))" "$COUNTED" "$RESULT"
exit "$FAILED"
