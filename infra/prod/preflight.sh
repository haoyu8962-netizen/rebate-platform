#!/usr/bin/env bash
# Read-only checks before a production release (B1-26c): preflight.sh <image-tag>
# Prints every problem, not only the first; exit 1 when there is any. Names files and variables,
# never a value. deploy.sh runs it first; it can also be run alone.
set -uo pipefail

TAG="${1:?usage: preflight.sh IMAGE_TAG}"
ROOT="${COULI_PROD_ROOT:-}"
ETC="$ROOT/etc/couli-prod"
DATA="${COULI_PROD_DATA:-/data/couli-prod}"
PROBLEMS=0
problem() { printf '[preflight] PROBLEM: %s\n' "$*" >&2; PROBLEMS=$((PROBLEMS + 1)); }
# value FILE NAME: the raw value (last one wins, as in Docker), empty when unset.
# deploy.sh passes the id of the image it is about to release. Alone: the kept image of a release that
# once succeeded, else the loaded one.
IMAGE="couli-api:$TAG"
! awk -v tag="$TAG" '$2 "" == tag "" { found = 1 } END { exit !found }' "$ROOT/var/lib/couli-prod/history" 2> /dev/null || IMAGE="couli-prod-api:$TAG"
IMAGE="${COULI_PROD_IMAGE:-$IMAGE}"
value() { sed -n "s/^$2=//p" "$1" 2> /dev/null | tail -n 1; }
need() { [[ -n "$(value "$1" "$2")" ]] || problem "$2 is not set in $1"; }
forbid() { [[ -z "$(value "$1" "$2")" ]] || problem "$2 must not be set in $1 ($3)"; }

# --- node files: present, private, owned by the uid of the process that reads them
owned() { # PATH UID
  if [[ ! -s "$1" ]]; then problem "$1 is missing or empty"; return; fi
  [[ "$(stat -c %u "$1")" == "$2" ]] || problem "$1 must be owned by uid $2"
  [[ "$(stat -c %a "$1")" =~ ^[4-7]00$ ]] || problem "$1 must not be accessible to group or others"
}
for f in app.env admin.env payout.env migrator.env; do owned "$ETC/$f" "$(id -u)"; done
[[ -s "$ETC/pki/ca.crt" ]] || problem "$ETC/pki/ca.crt is missing"
for f in keys/keyring.json keys/prior-identity-keyring.json secrets-app/master.key secrets-app/union/{pdd/client-secret,taobao/app-secret,jd/app-secret,dataoke/app-secret} jwt/es256.pem jwt/key-id jwt-pub/es256.pub.pem jwt-pub/key-id config-sign/es256.pem; do owned "$ETC/$f" 20001; done
for f in keys-payout/keyring.json keys-payout/prior-identity-keyring.json secrets-payout/master.key; do owned "$ETC/$f" 20002; done
[[ -d "$ETC/agent-prompts" ]] || problem "$ETC/agent-prompts is missing (may be empty)"
# As installed: one encrypted bucket at OSS. A repository on this machine would be lost with it. Every
# line with the setting counts, so that a section for the stanza cannot override it.
for line in type=s3 cipher-type=aes-256-cbc 's3-endpoint=oss-[a-z0-9-]+\.aliyuncs\.com'; do
  [[ "$(grep -E "^[[:space:]]*repo1-${line%%=*}[[:space:]]*=" "$ROOT/etc/pgbackrest/pgbackrest.conf" 2> /dev/null)" =~ ^repo1-$line$ ]] \
    || problem "database backups: $ROOT/etc/pgbackrest/pgbackrest.conf must say repo1-$line, once"
done
# payout opens the field keyrings and needs nothing else; no transfer credential may lie on this host.
[[ -z "$(find "$ETC/secrets-payout" -mindepth 1 ! -name master.key 2> /dev/null)" ]] || problem "$ETC/secrets-payout may hold master.key only (BR-WDR-13)"
[[ ! -e "$ETC/secrets-app/payout" ]] || problem "$ETC/secrets-app must not hold payout credentials (BR-WDR-13)"
# Without KMS this file is the only way to read the encrypted data, database backups included.
KEYS="$(cd "$ETC" && sha256sum secrets-app/master.key keys/keyring.json keys/prior-identity-keyring.json 2> /dev/null)"
if [[ -z "$KEYS" || "$(cat "$ETC/keys-backup.sha256" 2> /dev/null)" != "$KEYS" ]]; then
  problem 'the offline backup of the keys in use is not confirmed (backup/backup-keys.sh, README section 4)'
fi
for pair in secrets-app/master.key:secrets-payout/master.key keys/keyring.json:keys-payout/keyring.json keys/prior-identity-keyring.json:keys-payout/prior-identity-keyring.json; do
  cmp -s "$ETC/${pair%%:*}" "$ETC/${pair#*:}" || problem "$ETC/${pair#*:} differs from ${pair%%:*}"
done

# --- variables the processes refuse to start without, and those prod must not have
APP="$ETC/app.env"; PAY="$ETC/payout.env"; ADM="$ETC/admin.env"
if [[ -f "$APP" && -f "$PAY" && -f "$ADM" ]]; then
  for n in DATABASE_URL DATABASE_READ_URL DATABASE_MAINT_URL REDIS_URL TRUSTED_PROXIES \
    CONFIG_SIGN_KEY_FILE CONFIG_SIGN_KEY_ID PDD_CLIENT_ID TAOBAO_APP_KEY JD_APP_KEY DATAOKE_APP_KEY \
    SMS_ACCESS_KEY_ID SMS_ACCESS_KEY_SECRET SMS_SIGN_NAME SMS_TEMPLATE_VERIFY_CODE; do need "$APP" "$n"; done
  need "$PAY" DATABASE_URL
  # The console's signing key goes to the admin process alone.
  for n in ADMIN_TOKEN_SIGNING_KEY ADMIN_IP_ALLOWLIST; do need "$ADM" "$n"; done
  if grep -Evq '^(#.*|ADMIN_(TOKEN_SIGNING_KEY|IP_ALLOWLIST|CORS_ORIGIN)=.*|)$' "$ADM"; then problem "$ADM may hold ADMIN_* settings only"; fi
  for f in "$APP" "$PAY"; do
    for n in AGENT_USER_HASH_KEY FIELD_KEYRING_FILE PRIOR_IDENTITY_KEYRING_FILE; do need "$f" "$n"; done
    for n in FIELD_KEY_PROVIDER PRIOR_IDENTITY_KEY_PROVIDER; do [[ "$(value "$f" "$n")" == kms ]] || problem "$n must be kms in $f"; done
    [[ "$(value "$f" KMS_SECRET_DIR)" == /run/couli-secrets ]] || problem "KMS_SECRET_DIR in $f must be /run/couli-secrets, where compose.yaml mounts it"
    if [[ -n "$(sed -n '/^KMS_SECRET_DIR=/d; /^KMS_[^=]*=./p' "$f")" ]]; then problem "$f must set no other KMS_* variable: the secret directory stands in for KMS"; fi
    forbid "$f" ADMIN_TOKEN_SIGNING_KEY 'admin.env only'
    forbid "$f" CLOCK_NOW 'prod uses the real clock'
    forbid "$f" APP_ENV 'compose.yaml sets it'
    for n in STAGING_TEST_PHONES STAGING_TEST_SMS_CODE_FILE STAGING_TEST_REALNAME_USER_IDS UNION_ENDPOINT_OVERRIDE_DIR PAY_CHANNEL_IMPL PAY_ALIPAY_GATEWAY; do forbid "$f" "$n" 'staging only'; done
    if grep -Eqi 'staging|-stg\.|@couli-pg:|@couli-redis:' "$f"; then problem "$f mentions a staging host, database or key id"; fi
  done
  # BR-WDR-13: no Redis, no signing key, nothing of the app processes.
  if grep -Evq '^(#.*|(DATABASE_URL|(FIELD|PRIOR_IDENTITY)_(KEY_PROVIDER|KEYRING_FILE)|KMS_SECRET_DIR|AGENT_USER_HASH_KEY|PAYOUT_MODE)=.*|)$' "$PAY"; then problem "$PAY holds a setting payout does not need"; fi
  forbid "$APP" PAYOUT_MODE 'payout only'
  # Same-host rule: no real payout while production shares the machine (README section 1).
  case "$(value "$PAY" PAYOUT_MODE)" in '' | dry_run) ;; *) problem 'PAYOUT_MODE must stay dry_run while production shares this host' ;; esac
  grep -q 'uselibpqcompat=true' "$ETC/migrator.env" 2> /dev/null || problem "MIGRATOR_DATABASE_URL in $ETC/migrator.env needs uselibpqcompat=true with sslmode=verify-ca"
fi

# --- image: present, contains these files, every union endpoint live
if ! docker image inspect "$IMAGE" > /dev/null 2>&1; then
  problem "image $IMAGE is not loaded"
else
  docker run --rm --pull never --network none "$IMAGE" test -f infra/prod/healthcheck.mjs || problem "image $IMAGE predates infra/prod"
  for p in jd pdd taobao; do
    docker run --rm --pull never --network none "$IMAGE" node -e 'const e = JSON.parse(require("node:fs").readFileSync("config/union-endpoints/" + process.argv[1] + ".json", "utf8")); process.exit(e.mode === "live" ? 0 : 1)' "$p" \
      || problem "union endpoint $p in the image is not live; the processes would refuse to start"
  done
fi

# --- database, firewall, resources
# From where the processes will connect: also finds a host firewall that refuses the containers, and
# an entry open to the wrong network. HAProxy accepts and hangs up at once while the database is down.
reach() { # NETWORK open|closed HOST PORT WHAT
  docker run --rm --pull never --network "$1" "$IMAGE" node -e 'const [want, host, port] = process.argv.slice(1); const end = (got) => process.exit(got === want ? 0 : 1); require("node:net").connect(Number(port), host).on("error", () => end("closed")).on("close", () => end("closed")).on("connect", () => setTimeout(end, 1000, "open")); setTimeout(end, 4000, "closed")' "$2" "$3" "$4" \
    || problem "$5 at $3:$4 must be $2 from network $1 (couli-prod-db-net, haproxy, patroni, redis, firewall; README section 4)"
}
reach couli-prod-app open 10.78.42.1 5433 'the database'
reach couli-prod-app open 10.78.42.1 5434 'the read-only entry of the database'
reach couli-prod-app open 10.78.42.1 6379 Redis
reach couli-prod-payout open 10.78.42.2 5433 'the database'
reach couli-prod-payout closed 10.78.42.1 6379 Redis
reach couli-prod-payout closed 10.78.42.1 5433 'the entry of the applications'
reach couli-prod-app closed 10.78.42.2 5433 'the entry of payout'
# Behind these entries pg_hba.conf must still tell payout from the applications.
[[ "$(awk '!/^[[:space:]]*#/ && /couli_payout/ { print $1, $2, $3, $4 }' "$ROOT/pg/data/pg_hba.conf" 2> /dev/null)" == 'hostssl couli couli_payout 10.78.42.2/32' ]] \
  || problem "couli_payout must have exactly one line in $ROOT/pg/data/pg_hba.conf, from 10.78.42.2/32"
if [[ -z "$ROOT" ]]; then
  nft list table inet couli_prod_iso > /dev/null 2>&1 || problem 'firewall table couli_prod_iso is not loaded (firewall/firewall.sh apply)'
  systemctl is-active -q couliprod.slice || problem 'couliprod.slice is not active, so the group limits are missing'
  if [[ "$(stat -c %d "$DATA" 2> /dev/null)" == "$(stat -c %d /)" && "${COULI_PROD_ALLOW_SYSTEM_DISK:-}" != 1 ]]; then
    problem "$DATA is on the system disk (ADR-0002 wants a separate one); COULI_PROD_ALLOW_SYSTEM_DISK=1 accepts that"
  fi
fi
# Decided by the owner on 2026-12-28: the memory of this host does not cover both at their peaks.
if NAMES="$(docker ps --format '{{.Names}}')"; then
  ! grep -Eq '^couli-(staging-|pg$|redis$)' <<< "$NAMES" || problem 'staging is running; it stays stopped while production runs (README section 4)'
else
  problem 'docker does not list the containers, so nobody can tell whether staging is stopped'
fi
USED="$(df --output=pcent / | tail -n 1 | tr -dc 0-9)"
[[ "$USED" -lt 80 ]] || problem "system disk is ${USED}% full"
AVAILABLE="$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)"
# A first release starts 2304 MB of limits; a later one reuses what the running processes hold.
if [[ "$NAMES" != *couli-prod-api* ]]; then
  [[ "$AVAILABLE" -ge 2560 ]] || problem "only ${AVAILABLE} MB memory available, 2560 needed"
fi

if [[ "$PROBLEMS" -gt 0 ]]; then printf '[preflight] %s problem(s)\n' "$PROBLEMS" >&2; exit 1; fi
echo '[preflight] ok'
