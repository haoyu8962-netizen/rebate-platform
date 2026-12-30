#!/usr/bin/env bash
# Offline backup of the field encryption keys (B1-26c). Run by the owner, as root.
#   backup-keys.sh create OUTPUT   encrypts master.key and both keyrings; openssl asks for a passphrase
#   backup-keys.sh confirm FILE    decrypts a copy brought back from the offline place, compares it with
#                                  the keys in use and records their digests; preflight.sh asks for that
#                                  record, and any change of a key or keyring needs a new one
# Without KMS these files are the only way to read phone numbers, identities and payout accounts, in
# the database and in every database backup. Prints no key and never writes one in plain outside /run.
set -Eeuo pipefail
umask 077
[[ $# == 2 && ("$1" == create || "$1" == confirm) ]] || { echo 'usage: backup-keys.sh create|confirm FILE' >&2; exit 2; }
ETC="${COULI_PROD_ROOT:-}/etc/couli-prod"
FILES=(secrets-app/master.key keys/keyring.json keys/prior-identity-keyring.json)
CIPHER=(-aes-256-cbc -pbkdf2 -iter 600000)
if [[ "$1" == create ]]; then
  [[ ! -e "$2" ]] || { echo '[keys-backup] refused: the output exists' >&2; exit 2; }
  trap 'rm -f "$2"' ERR
  tar -C "$ETC" -cf - "${FILES[@]}" | openssl enc -e "${CIPHER[@]}" -salt -out "$2"
  echo '[keys-backup] created; copy it off this host, keep the passphrase elsewhere, then run confirm on a copy'
  exit 0
fi
WORK="$(mktemp -d /run/couli-keys-confirm.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
openssl enc -d "${CIPHER[@]}" -in "$2" 2> /dev/null | tar -C "$WORK" -xf - 2> /dev/null \
  || { echo '[keys-backup] FAILED: wrong passphrase or damaged file' >&2; exit 1; }
for f in "${FILES[@]}"; do
  cmp -s "$WORK/$f" "$ETC/$f" || { echo "[keys-backup] FAILED: $f differs from the one in use" >&2; exit 1; }
done
# Digests of the decrypted copy, not of the files in use: those may change while this runs.
(cd "$WORK" && sha256sum "${FILES[@]}") > "$ETC/keys-backup.sha256.partial"
mv -f "$ETC/keys-backup.sha256.partial" "$ETC/keys-backup.sha256"
echo '[keys-backup] confirmed'
