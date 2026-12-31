#!/usr/bin/env bash
# Smoke test of the running production release (B1-26c): smoke.sh <image-tag>. Read-only, prints no value.
# Runs inside the api container: health of the HTTP entries, then GET /v1/config, whose
# bridge_origins signature must verify with the public key built into the apps.
set -euo pipefail

TAG="${1:?usage: smoke.sh IMAGE_TAG}"
HERE="$(cd "$(dirname "$0")" && pwd -P)"
PUB="${COULI_PROD_ROOT:-}/etc/couli-prod/config-sign.pub.pem"
KID="$(sed -n 's/^CONFIG_SIGN_KEY_ID=//p' "${COULI_PROD_ROOT:-}/etc/couli-prod/app.env" | tail -n 1)"
[[ -s "$PUB" ]] || { echo "[smoke] $PUB is missing" >&2; exit 1; }
CONTAINER="$(docker ps -q --filter label=com.docker.compose.project=couli-prod --filter label=com.docker.compose.service=api)"
[[ "$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")" == "couli-prod-api:$TAG" ]] || { echo '[smoke] api does not run this tag' >&2; exit 1; }
docker exec -i -e SMOKE_PUB="$(cat "$PUB")" -e SMOKE_KID="$KID" "$CONTAINER" node --input-type=module - < "$HERE/smoke.mjs"
