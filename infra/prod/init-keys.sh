#!/usr/bin/env bash
# Creates the field encryption keys of production, once (B1-26c): init-keys.sh <image-tag> --production
# Run by the owner, as root, after init-node.sh. The master key is random, stays on this host and
# wraps the two keyrings; payout gets its own copy of the three files and nothing else. They stand
# in for KMS during the closed beta. Refuses to run twice: new keys make the data written with the
# old ones unreadable. Prints no value. Afterwards make the offline backup (README section 4).
set -Eeuo pipefail
umask 077
TAG="${1:-}"
[[ $# == 2 && "$2" == --production && -n "$TAG" ]] || { echo 'usage: init-keys.sh IMAGE_TAG --production' >&2; exit 2; }
ETC="${COULI_PROD_ROOT:-}/etc/couli-prod"
[[ -d "$ETC/secrets-app" && -d "$ETC/keys" ]] || { echo '[keys] run init-node.sh first' >&2; exit 2; }
# Held to the end: two runs at once must not both find the files missing.
exec 9> "$ETC/.init-keys.lock"
flock -n 9 || { echo '[keys] refused: another run is in progress' >&2; exit 2; }
for f in secrets-app/master.key secrets-payout/master.key {keys,keys-payout}/{keyring,prior-identity-keyring}.json; do
  [[ ! -e "$ETC/$f" ]] || { echo "[keys] refused: $ETC/$f exists" >&2; exit 2; }
done
WORK="$(mktemp -d "$ETC/.init-keys.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/secrets" "$WORK/out"
openssl rand -hex 32 > "$WORK/secrets/master.key"
chown -R 20001:20001 "$WORK"
for name in keyring prior-identity-keyring; do
  docker run --rm --pull never --network none --user 20001:20001 --cap-drop ALL -e KMS_SECRET_DIR=/run/couli-secrets \
    --volume "$WORK/secrets:/run/couli-secrets:ro" --volume "$WORK/out:/out" "couli-api:$TAG" node apps/api/scripts/keyring-init-kms.ts "/out/$name.json"
done
place() { # UID SECRETS_DIR KEYS_DIR
  install -m 400 -o "$1" -g "$1" "$WORK/secrets/master.key" "$ETC/$2/master.key"
  install -m 400 -o "$1" -g "$1" "$WORK/out/keyring.json" "$WORK/out/prior-identity-keyring.json" "$ETC/$3/"
  chown "$1:$1" "$ETC/$2" "$ETC/$3"
  chmod 500 "$ETC/$2" "$ETC/$3"
}
place 20001 secrets-app keys
place 20002 secrets-payout keys-payout
echo '[keys] created; make the offline backup before anything else (README section 4)'
