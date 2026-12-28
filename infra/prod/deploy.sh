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

PREVIOUS="$(cat "$STATE/current" 2> /dev/null || true)"
# `current` is the record; the success mark and `previous` follow from it. Whoever was killed right after
# writing it left them undone, so they are derived again here. `replaced` is written before the record.
derive() { # TAG: the release that `current` names
  touch "$STATE/releases/$1/succeeded"
  if [[ -f "$STATE/releases/$1/replaced" ]]; then
    cp "$STATE/releases/$1/replaced" "$STATE/previous.partial"
    mv -f "$STATE/previous.partial" "$STATE/previous"
  fi
}
[[ -z "$PREVIOUS" ]] || derive "$PREVIOUS"
RELEASE="$STATE/releases/$TAG"

dc() { # TAG COMPOSE ARGS...
  local tag="$1" file="$2"
  shift 2
  COULI_API_TAG="$tag" docker compose -f "$file" "$@"
}
switch() { # TAG COMPOSE: recreate all five and require healthy, started once
  local counts
  dc "$1" "$2" up -d --force-recreate --remove-orphans --wait --wait-timeout 240 || return 1
  counts="$(dc "$1" "$2" ps --all --quiet | xargs -r docker inspect --format '{{.RestartCount}}' | tr '\n' ' ')"
  [[ "$counts" == '0 0 0 0 0 ' ]] || { fail "expected five containers without a restart, got: ${counts:-none}"; return 1; }
}
settle() { local service; for service in "${SERVICES[@]}"; do dc "$1" "$2" exec -T "$service" touch /tmp/couli-settled < /dev/null || return 1; done; }
recover() { # back to the last successful release, or stop a first one: never leave an unproven release running
  if [[ -z "$PREVIOUS" ]]; then
    docker ps -q --filter label=com.docker.compose.project=couli-prod | xargs -r docker stop > /dev/null || { fail 'the processes could not be stopped'; return 1; }
    fail 'no earlier release to go back to; the processes are stopped, their logs are kept'
  else
    log "going back to couli-prod-api:$PREVIOUS"
    if ! { switch "$PREVIOUS" "$STATE/releases/$PREVIOUS/compose.yaml" && settle "$PREVIOUS" "$STATE/releases/$PREVIOUS/compose.yaml"; }; then
      fail "going back to couli-prod-api:$PREVIOUS also failed: production may be down"
      return 1
    fi
    fail "running couli-prod-api:$PREVIOUS again"
  fi
  rm -f "$STATE/switching"
}
# From the switch until the release is recorded, any way out (a failure, Ctrl-C, a lost session) goes
# back. The marker covers a kill or a reboot: the next run recovers first, and check.sh reports it.
SWITCHING=''
COMMIT=''
recorded() { # what follows the record; repeated by finish when a signal came in between
  derive "$TAG"
  rm -f "$STATE/switching" # last: until then check.sh reports it and the next run completes the record
}
finish() {
  local status=$?
  trap - EXIT
  trap '' INT TERM HUP
  if [[ -n "$COMMIT" && ! -e "$COMMIT" ]]; then
    recorded
    [[ "$status" == 0 ]] || log "couli-api:$TAG was already recorded as the running release"
  elif [[ -n "$SWITCHING" ]]; then
    fail "couli-api:$TAG did not pass; the migration is not reverted"
    recover || true
    exit 1
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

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
if [[ "$TAG" == "$PREVIOUS" || -f "$RELEASE/succeeded" ]]; then
  [[ "$TAG" == "$PREVIOUS" ]] || SOURCE="$RELEASE/compose.yaml"
  KEPT="$(docker image inspect -f '{{.Id}}' "couli-prod-api:$TAG" 2> /dev/null || true)"
  if [[ -n "$IMAGE_ID" && "$IMAGE_ID" != "$KEPT" ]]; then
    fail "couli-api:$TAG is not the image that was released as $TAG; build it under a new tag"
    exit 2
  fi
  IMAGE_ID="$KEPT"
fi
[[ -n "$IMAGE_ID" ]] || { fail "image couli-api:$TAG is not loaded"; exit 2; }
# Each service must say so itself: a matching line elsewhere in the file does not count. Any key of an
# outer level, however it is written, ends the block.
PROD="$(awk '/^[^ #]/ { top = $1; service = ""; block = "" } top == "services:" && /^  [^ #]/ { service = $1; block = "" } top == "services:" && /^    [^ #]/ { block = $1 }
  block == "environment:" && /^      APP_ENV: prod$/ { print service }' "$SOURCE" | sort | tr -d '\n')"
if [[ "$PROD" != admin:api:payout:stream:worker: ]]; then fail "$SOURCE does not set APP_ENV: prod for all five processes"; exit 2; fi

COULI_PROD_IMAGE="$IMAGE_ID" "${COULI_PROD_PREFLIGHT:-$HERE/preflight.sh}" "$TAG" || { fail 'preflight; the running release was not touched'; exit 2; }
if [[ -n "$PREVIOUS" ]] && ! docker image inspect "couli-prod-api:$PREVIOUS" > /dev/null 2>&1; then
  fail "image couli-prod-api:$PREVIOUS is gone, so there would be no way back"
  exit 2
fi
mkdir -p "$RELEASE"
COMPOSE="$RELEASE/compose.candidate.yaml"
cp "$SOURCE" "$COMPOSE"
docker tag "$IMAGE_ID" "couli-prod-api:$TAG"

log "releasing couli-api:$TAG (last successful: ${PREVIOUS:-none})"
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
printf '%s\n' "$TAG" > "$STATE/switching"
SWITCHING=1
switch "$TAG" "$COMPOSE"
log 'step 4/5: smoke test'
"${COULI_PROD_SMOKE:-$HERE/smoke.sh}" "$TAG"
settle "$TAG" "$COMPOSE"

# The record is one rename: before it any way out goes back, after it the release counts. For the
# running tag that is its compose file, so the last good one is there until then; else `current`.
if [[ "$TAG" == "$PREVIOUS" ]]; then
  COMMIT="$COMPOSE"
  mv -f "$COMPOSE" "$RELEASE/compose.yaml"
else
  mv -f "$COMPOSE" "$RELEASE/compose.yaml"
  printf '%s\n' "$PREVIOUS" > "$RELEASE/replaced"
  printf '%s\n' "$TAG" > "$STATE/current.partial"
  COMMIT="$STATE/current.partial"
  mv -f "$STATE/current.partial" "$STATE/current"
fi
recorded
SWITCHING=''
COMMIT=''
# Images are shared with staging by content, so nothing is removed here (README section 6).
log "step 5/5: recorded couli-api:$TAG"
