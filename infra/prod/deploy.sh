#!/usr/bin/env bash
# Production release (B1-26c). Run by the owner, as root, on the node:
#   ./deploy.sh <image-tag> --production
# Lock -> preflight -> database backup -> migrate and seed -> switch the five processes and wait for
# health -> smoke test -> record. A failed switch or smoke test goes back to the last successful
# release. Processes are replaced in place, so there is a short interruption. Migrations are never
# reverted. A manual rollback is the same command with an older tag: each release keeps the
# compose file it was deployed with. Prints paths and names only, never a value.
set -Eeuo pipefail

log() { printf '[deploy-prod] %s\n' "$*"; }
fail() { printf '[deploy-prod] FAILED: %s\n' "$*" >&2; }

TAG="${1:-}"
if [[ $# -ne 2 || "${2:-}" != --production || ! "$TAG" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  fail 'usage: deploy.sh IMAGE_TAG --production'
  exit 2
fi
HERE="$(cd "$(dirname "$0")" && pwd -P)"
export COULI_PROD_ROOT="${COULI_PROD_ROOT:-}"
ETC="$COULI_PROD_ROOT/etc/couli-prod"
STATE="$COULI_PROD_ROOT/var/lib/couli-prod"
SERVICES=(api stream worker admin payout)
mkdir -p "$STATE/releases"

exec 9> "$STATE/deploy.lock"
if ! flock -n 9; then fail 'another production release is running'; exit 2; fi

# `history` is the only record of what was released: one line "NUMBER TAG" per success, oldest first,
# replaced as a whole. The last line is the current release and releases/NUMBER.yaml its compose file,
# never written again. A file with a number that has no line is an attempt that did not pass.
# Every line is checked, numbers counting up from 1: a number used twice would overwrite a kept file.
HISTORY="$STATE/history"
last() { tail -n 1 "$HISTORY" 2> /dev/null || true; }
# Tags are compared as text ("" appended): awk would take 1 and 01 for the same number.
kept() { awk -v tag="$1" '$2 "" == tag "" { n = $1 } END { print n }' "$HISTORY" 2> /dev/null || true; } # TAG: its latest number
RECORD="$(if [[ -e "$HISTORY" ]]; then cat "$HISTORY"; fi)"
if [[ -e "$HISTORY" ]] && ! awk '!/^[1-9][0-9]* [A-Za-z0-9][A-Za-z0-9._-]*$/ || $1 != NR { bad = 1 } END { exit bad || NR == 0 }' "$HISTORY"; then
  fail "$HISTORY is damaged; nothing was changed. Compare it with the running containers and releases/ first"
  exit 2
fi
read -r NUMBER CURRENT <<< "${RECORD##*$'\n'}" || true
CURRENT_FILE="$STATE/releases/$NUMBER.yaml"
ENTRY="$((${NUMBER:-0} + 1)) $TAG"
COMPOSE="$STATE/releases/${ENTRY% *}.yaml"

replace() { # FILE < TEXT: all of it or nothing, also after a power loss
  cat > "$1.partial"
  sync "$1.partial"
  mv -f "$1.partial" "$1"
  sync "$(dirname "$1")"
}
dc() { # TAG COMPOSE ARGS...
  local tag="$1" file="$2"
  shift 2
  COULI_API_TAG="$tag" docker compose -f "$file" "$@"
}
# What Docker makes of the file, not what it looks like. That output holds the values of the env files:
# it goes into the pipe only, and messages, which may quote them, are dropped.
usable() { # TAG COMPOSE: readable, and APP_ENV is prod for exactly the five processes
  dc "$1" "$2" config --format json 2> /dev/null | python3 -c '
import json, sys
services = json.load(sys.stdin)["services"]
sys.exit(sorted(services) != sorted(sys.argv[1:]) or any((s.get("environment") or {}).get("APP_ENV") != "prod" for s in services.values()))
' "${SERVICES[@]}" 2> /dev/null
}
switch() { # TAG COMPOSE: recreate all five and require healthy, started once
  local counts
  dc "$1" "$2" up -d --force-recreate --remove-orphans --wait --wait-timeout 240 || return 1
  counts="$(dc "$1" "$2" ps --all --quiet | xargs -r docker inspect --format '{{.RestartCount}}' | tr '\n' ' ')"
  [[ "$counts" == '0 0 0 0 0 ' ]] || { fail "expected five containers without a restart, got: ${counts:-none}"; return 1; }
}
settle() { local service; for service in "${SERVICES[@]}"; do dc "$1" "$2" exec -T "$service" touch /tmp/couli-settled < /dev/null || return 1; done; }
recover() { # back to the last successful release, or stop a first one: never leave an unproven release running
  if [[ -z "$CURRENT" ]]; then
    docker ps -q --filter label=com.docker.compose.project=couli-prod | xargs -r docker stop > /dev/null || { fail 'the processes could not be stopped'; return 1; }
    fail 'no earlier release to go back to; the processes are stopped, their logs are kept'
  else
    log "going back to couli-prod-api:$CURRENT"
    if ! { switch "$CURRENT" "$CURRENT_FILE" && settle "$CURRENT" "$CURRENT_FILE"; }; then
      fail "going back to couli-prod-api:$CURRENT also failed: production may be down"
      return 1
    fi
    fail "running couli-prod-api:$CURRENT again"
  fi
  rm -f "$STATE/switching"
}
# From the switch until the release is recorded, any way out (a failure, Ctrl-C, a lost session) goes
# back. The marker covers a kill or a reboot: the next run recovers first, and check.sh reports it.
SWITCHING='' # marker: only the marker is being written, nothing was switched yet; yes: from the switch on
finish() { # STATUS. Signals call it too: a second Ctrl-C while it starts must not skip going back
  trap '' INT TERM HUP
  trap - EXIT
  local status="$1"
  if [[ "$SWITCHING" == marker ]]; then
    rm -f "$STATE/switching" "$STATE/switching.partial"
    fail 'stopped before the switch; the running release was not touched'
  elif [[ -n "$SWITCHING" && "$(last)" == "$ENTRY" ]]; then
    rm -f "$STATE/switching"
    [[ "$status" == 0 ]] || log "couli-api:$TAG was already recorded as the running release"
  elif [[ -n "$SWITCHING" ]]; then
    fail "couli-api:$TAG did not pass; the migration is not reverted"
    recover || true
    exit 1
  fi
  exit "$status"
}
trap 'finish $?' EXIT
trap 'finish 130' INT TERM HUP

if [[ -e "$STATE/switching" ]]; then
  log "the release of $(cat "$STATE/switching") was interrupted"
  recover || exit 1
fi
# A release that once succeeded keeps its image under couli-prod-api: staging shares the couli-api
# name on this host and may load another build with the same tag. It is also redeployed with its own
# compose file; only the running release and tags that never succeeded take the file next to this script.
# The image is resolved once: preflight checks, and the production name is given to, this very image.
SOURCE="$HERE/compose.yaml"
IMAGE_ID="$(docker image inspect -f '{{.Id}}' "couli-api:$TAG" 2> /dev/null || true)"
KEPT_NUMBER="$(kept "$TAG")"
if [[ -n "$KEPT_NUMBER" ]]; then
  [[ "$TAG" == "$CURRENT" ]] || SOURCE="$STATE/releases/$KEPT_NUMBER.yaml"
  KEPT="$(docker image inspect -f '{{.Id}}' "couli-prod-api:$TAG" 2> /dev/null || true)"
  if [[ -n "$IMAGE_ID" && "$IMAGE_ID" != "$KEPT" ]]; then
    fail "couli-api:$TAG is not the image that was released as $TAG; build it under a new tag"
    exit 2
  fi
  IMAGE_ID="$KEPT"
fi
[[ -n "$IMAGE_ID" ]] || { fail "image couli-api:$TAG is not loaded"; exit 2; }
COULI_PROD_IMAGE="$IMAGE_ID" "${COULI_PROD_PREFLIGHT:-$HERE/preflight.sh}" "$TAG" || { fail 'preflight; the running release was not touched'; exit 2; }
if [[ -n "$CURRENT" ]] && ! docker image inspect "couli-prod-api:$CURRENT" > /dev/null 2>&1; then
  fail "image couli-prod-api:$CURRENT is gone, so there would be no way back"
  exit 2
fi
if [[ -n "$CURRENT" ]] && ! usable "$CURRENT" "$CURRENT_FILE"; then
  fail "$CURRENT_FILE of the running release is gone or damaged, so there would be no way back"
  exit 2
fi
replace "$COMPOSE" < "$SOURCE"
if ! usable "$TAG" "$COMPOSE"; then
  fail "$SOURCE cannot be read or does not set APP_ENV: prod for exactly the five processes"
  exit 2
fi
docker tag "$IMAGE_ID" "couli-prod-api:$TAG"

log "releasing couli-api:$TAG (last successful: ${CURRENT:-none})"
log 'step 1/5: database backup'
"${COULI_PROD_BACKUP:-$HERE/backup/backup.sh}" incr

log 'step 2/5: migrate and seed'
docker run --rm --pull never --network couli-prod-app --user 20001:20001 --cap-drop ALL --env-file "$ETC/migrator.env" \
  --volume "$ETC/pki/ca.crt:/etc/pki/ca.crt:ro" "couli-prod-api:$TAG" \
  sh -ec 'node packages/db/scripts/migrate.ts && node packages/db/scripts/seed.ts'

# A new database has no client configuration, and /v1/config refuses to answer without it.
MISSING="$(docker exec -i -u postgres couli-prod-pg psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d couli <<< "SELECT string_agg(k, ', ') FROM unnest(ARRAY['h5_base_url', 'h5_release.stable', 'kf', 'legal.privacy.version', 'legal.privacy.min_version', 'legal.agreement.version']) k WHERE NOT EXISTS (SELECT 1 FROM app.config_items c WHERE c.app_id = 'couli' AND c.key = k)")"
if [[ -n "$MISSING" ]]; then
  fail "configuration missing: $MISSING. The database is migrated and nothing was switched; run sql/config-required.sql (README section 4) and start again"
  exit 1
fi

log 'step 3/5: switch'
SWITCHING=marker
replace "$STATE/switching" <<< "$TAG"
SWITCHING=yes
switch "$TAG" "$COMPOSE"
log 'step 4/5: smoke test'
"${COULI_PROD_SMOKE:-$HERE/smoke.sh}" "$TAG"
settle "$TAG" "$COMPOSE"

# The record is one rename: before it any way out goes back, after it the release counts.
replace "$HISTORY" <<< "${RECORD:+$RECORD$'\n'}$ENTRY"
rm -f "$STATE/switching"
SWITCHING=''
# Images are shared with staging by content, so nothing is removed here (README section 6).
log "step 5/5: recorded couli-api:$TAG"
