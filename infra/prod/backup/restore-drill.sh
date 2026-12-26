#!/usr/bin/env bash
# Restore drill (B1-26c, ADR-0002 section 4): restore-drill.sh [<target time, e.g. 2026-12-26 12:00:00+08>]
# Restores the newest backup (or up to the given time) into a throwaway container and volume, runs
# the ledger invariants there and compares row counts with production. Never writes to production or
# to the backup repository. Stop staging first: the drill needs about 1 GB of memory.
# Prints one CSV line for rebate-private/ops/drills/records.csv.
set -Eeuo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
ETC="${COULI_PROD_ROOT:-}/etc/couli-prod"
INVARIANTS="${COULI_INVARIANTS:-$HERE/../../../db/invariants/ledger}"
TARGET="${1:-}"
IMAGE=couli-prod-pg:18-pgbackrest-2.60.2
NAME=couli-prod-drill
VOLUME=couli-prod-drill
STARTED="$(date +%s)"
[[ -d "$INVARIANTS" ]] || { echo "[drill] $INVARIANTS not found" >&2; exit 2; }
# Same container name means a drill is running or crashed: never remove what this run did not create.
if docker container inspect "$NAME" > /dev/null 2>&1 || docker volume inspect "$VOLUME" > /dev/null 2>&1; then
  echo "[drill] container or volume $NAME already exists; check it and remove it by hand" >&2; exit 2
fi
NEED="$(($(docker exec couli-prod-pg du -sm /var/lib/postgresql | cut -f1) * 2 + 1024))"
FREE="$(df -m --output=avail "$(docker info -f '{{.DockerRootDir}}')" 2> /dev/null | tail -n 1 | tr -dc 0-9)"
[[ -z "$FREE" || "$FREE" -gt "$NEED" ]] || { echo "[drill] needs ${NEED} MB of disk, ${FREE} MB free" >&2; exit 2; }
cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; docker volume rm "$VOLUME" > /dev/null 2>&1 || true; }
trap cleanup EXIT
docker volume create "$VOLUME" > /dev/null

RESTORE=(pgbackrest --stanza=couli restore)
[[ -z "$TARGET" ]] || RESTORE+=(--type=time "--target=$TARGET" --target-action=promote)
# 10.78.40.12 is the one extra address the firewall lets reach OSS. DRILL_ARGS: trial run only.
# shellcheck disable=SC2206
EXTRA=(${DRILL_ARGS:-})
run() { docker run --pull never --network couli-prod-app --ip 10.78.40.12 --cgroup-parent couliprod.slice --memory 1g --cpus 1 --oom-score-adj 900 \
  --volume "$VOLUME:/var/lib/postgresql" --volume "$ETC/pgbackrest:/etc/pgbackrest:ro" "${EXTRA[@]}" "$@"; }
run --rm --user root "$IMAGE" install -d -m 700 -o postgres -g postgres /var/lib/postgresql/18 /var/lib/postgresql/18/docker
run --rm --user postgres "$IMAGE" "${RESTORE[@]}"
# archive_mode=off: the copy must never push WAL into the production repository.
run -d --name "$NAME" --user postgres "$IMAGE" postgres -carchive_mode=off -clisten_addresses= -cshared_buffers=128MB > /dev/null
q() { docker exec -i -u postgres "$1" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d couli; }
for _ in $(seq 1 120); do
  [[ "$(q "$NAME" <<< 'SELECT NOT pg_is_in_recovery()' 2> /dev/null)" == t ]] && READY=1 && break
  sleep 1
done
[[ "${READY:-}" == 1 ]] || { docker logs --tail 20 "$NAME" >&2; echo '[drill] FAILED: the restored database did not finish recovery' >&2; exit 1; }
RESTORED="$(date +%s)"

# The day the invariants check: the last one the daily run has closed for every app in the restored
# copy. The clock of this host says nothing about that (the run of yesterday starts at 01:00 +08).
CHECK_DATE="$(q "$NAME" <<< 'SELECT min(d) FROM (SELECT max(accounting_date) AS d FROM app.daily_balances GROUP BY app_id) closed')"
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
  if ! OUT="$({ echo "BEGIN READ ONLY; SELECT set_config('couli.check_date', '$CHECK_DATE', true) \\g /dev/null"; cat "$file"; printf '\n;ROLLBACK;\n'; } | q "$NAME" 2>&1)"; then
    echo "[drill] invariant $name could not run" >&2; FAILED=1
  else
    # Columns: invariant | checked_rows | scope | ...; one row with scope "none" means no difference.
    DIFFERENCES="$(awk -F'|' '$3 != "none"' <<< "$OUT" | grep -c . || true)"
    [[ -n "$OUT" && "$DIFFERENCES" == 0 ]] || FAILED=1
    printf '[drill] invariant %s: checked %s, differences %s\n' "$name" "$(cut -d'|' -f2 <<< "$OUT" | head -n 1)" "$DIFFERENCES"
  fi
done
COUNTS="SELECT (SELECT count(*) FROM app.users) || '/' || (SELECT count(*) FROM app.orders) || '/' || (SELECT count(*) FROM app.ledger_entries) || '/' || (SELECT count(*) FROM app.config_items)"
LIVE="$(q couli-prod-pg <<< "$COUNTS")"
COPY="$(q "$NAME" <<< "$COUNTS")"
echo "[drill] users/orders/ledger entries/config items: production $LIVE, restored $COPY (the copy may lag by the last minute)"
RESULT=passed
# An empty ledger proves that the restore works, not that the ledger survives it.
[[ "$(cut -d/ -f3 <<< "$COPY")" != 0 ]] || RESULT=passed-without-ledger-data
[[ -n "$CLOSED" || "$RESULT" != passed ]] || RESULT=passed-without-daily-balances
[[ "$FAILED" == 0 ]] || RESULT=failed
printf '%s,prod,%s,restore=%ss,invariants=%s,%s\n' "$(date +%F)" "${TARGET:-latest}" "$((RESTORED - STARTED))" "$COUNTED" "$RESULT"
exit "$FAILED"
