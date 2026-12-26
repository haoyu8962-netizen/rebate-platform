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

grep -Eq '^  APP_ENV: prod$' "$HERE/compose.yaml" || { fail 'compose.yaml does not set APP_ENV: prod'; exit 2; }
"${COULI_PROD_PREFLIGHT:-$HERE/preflight.sh}" "$TAG" || { fail 'preflight; nothing was changed'; exit 2; }

PREVIOUS="$(cat "$STATE/current" 2> /dev/null || true)"
# A release that once succeeded is redeployed with its own compose file. Only the running release
# and tags that never succeeded take the file next to this script.
RELEASE="$STATE/releases/$TAG"
mkdir -p "$RELEASE"
if [[ -f "$RELEASE/succeeded" && "$TAG" != "$PREVIOUS" ]]; then
  log "rolling to $TAG with the compose file it was released with"
  COMPOSE="$RELEASE/compose.yaml"
else
  cp "$HERE/compose.yaml" "$RELEASE/compose.candidate.yaml"
  COMPOSE="$RELEASE/compose.candidate.yaml"
fi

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

log "releasing couli-api:$TAG (last successful: ${PREVIOUS:-none})"
log 'step 1/5: database backup'
"${COULI_PROD_BACKUP:-$HERE/backup/backup.sh}" incr

log 'step 2/5: migrate and seed'
docker run --rm --pull never --network couli-prod-app --user 20001:20001 --cap-drop ALL --env-file "$ETC/migrator.env" \
  --volume "$ETC/pki/ca.crt:/etc/pki/ca.crt:ro" "couli-api:$TAG" \
  sh -ec 'node packages/db/scripts/migrate.ts && node packages/db/scripts/seed.ts'

# A new database has no client configuration, and /v1/config refuses to answer without it.
MISSING="$(docker exec -i -u postgres couli-prod-pg psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d couli <<< "SELECT string_agg(k, ', ') FROM unnest(ARRAY['h5_base_url', 'h5_release.stable', 'kf', 'legal.privacy.version', 'legal.privacy.min_version', 'legal.agreement.version']) k WHERE NOT EXISTS (SELECT 1 FROM app.config_items c WHERE c.app_id = 'couli' AND c.key = k)")"
if [[ -n "$MISSING" ]]; then
  fail "configuration missing: $MISSING. The database is migrated and nothing was switched; run sql/config-required.sql (README section 4) and start again"
  exit 1
fi

log 'step 3/5: switch'
if switch "$TAG" "$COMPOSE" && log 'step 4/5: smoke test' && "${COULI_PROD_SMOKE:-$HERE/smoke.sh}" "$TAG" && settle "$TAG" "$COMPOSE"; then
  [[ "$COMPOSE" == "$RELEASE/compose.yaml" ]] || mv -f "$COMPOSE" "$RELEASE/compose.yaml"
  touch "$RELEASE/succeeded"
  printf '%s\n' "$TAG" > "$STATE/current.partial"
  mv -f "$STATE/current.partial" "$STATE/current"
  if [[ "$TAG" != "$PREVIOUS" ]]; then
    printf '%s\n' "$PREVIOUS" > "$STATE/previous"
  fi
  # Images are shared with staging by name, so nothing is removed here (README section 6).
  log "step 5/5: recorded couli-api:$TAG"
  exit 0
fi

fail "couli-api:$TAG did not pass; the migration is not reverted"
if [[ -z "$PREVIOUS" ]]; then
  # Never leave a half-working first release reachable.
  dc "$TAG" "$COMPOSE" stop
  fail 'no earlier release to go back to; the processes are stopped, their logs are kept'
  exit 1
fi
log "going back to couli-api:$PREVIOUS"
if switch "$PREVIOUS" "$STATE/releases/$PREVIOUS/compose.yaml" && settle "$PREVIOUS" "$STATE/releases/$PREVIOUS/compose.yaml"; then
  fail "running couli-api:$PREVIOUS again"
else
  fail "going back to couli-api:$PREVIOUS also failed: production may be down"
fi
exit 1
