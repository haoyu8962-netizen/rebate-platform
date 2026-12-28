#!/usr/bin/env bash
# One-time preparation of the node for production (B1-26c). Run by the owner, as root: init-node.sh --production
# Creates the two networks, roles and the empty database in the PostgreSQL that pigsty/install.sh has
# set up, starts Redis, generates passwords and signing keys, and writes the env files with
# everything the owner must fill in left empty (preflight.sh lists what is still missing). Refuses
# to run twice; never touches staging or the other systems on the host. Prints no value.
set -Eeuo pipefail
umask 077
[[ "${1:-}" == --production && $# == 1 ]] || { echo 'usage: init-node.sh --production' >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd -P)"
export COULI_PROD_ROOT="${COULI_PROD_ROOT:-}"
export COULI_PROD_DATA="${COULI_PROD_DATA:-/data/couli-prod}"
ETC="$COULI_PROD_ROOT/etc/couli-prod"
BOOTSTRAP="${COULI_BOOTSTRAP:-$HERE/../../db/bootstrap}"
refuse() { echo "[init] refused: $*" >&2; exit 2; }
[[ ! -e "$ETC/app.env" && ! -e "$ETC/redis" ]] || refuse "$ETC is already initialised"
[[ ! -e "$COULI_PROD_DATA/redis" ]] || refuse "$COULI_PROD_DATA already holds data"
[[ -d "$COULI_PROD_DATA" ]] || refuse "$COULI_PROD_DATA does not exist (mount the data disk there)"
[[ -e "$ETC/pigsty/installed" ]] || refuse 'the database is not installed (pigsty/install.sh)'
[[ -s "$BOOTSTRAP/roles.sql" && -s "$BOOTSTRAP/extensions.sql" ]] || refuse "$BOOTSTRAP is incomplete"
docker image inspect redis:7.4.11-alpine > /dev/null 2>&1 || refuse 'the redis image is not loaded'
if [[ -z "$COULI_PROD_ROOT" ]]; then nft list table inet couli_prod_iso > /dev/null 2>&1 || refuse 'the firewall is not loaded'; fi

# shellcheck source=pg.sh
source "$HERE/pg.sh"
secret() { openssl rand -hex 24; }
own() { chown -R "$1" "$2"; find "$2" -type f -exec chmod 400 {} +; find "$2" -type d -exec chmod 500 {} +; }

echo '[init] networks and redis'
# Subnets outside the node's Docker address pool. The bridge names are what the firewall matches.
network() { docker network create --subnet "10.78.$3.0/24" --gateway "10.78.$3.1" --opt "com.docker.network.bridge.name=$2" "$1" > /dev/null; }
network couli-prod-app cprod-app 40
network couli-prod-payout cprod-pay 41
install -d -m 755 "$ETC" "$ETC/pki"
install -d -m 700 "$ETC/redis"
# The authority Pigsty signed the database certificate with. Not the host's /etc/pki: that is staging's.
install -m 644 "$COULI_PROD_ROOT/pg/cert/ca.crt" "$ETC/pki/ca.crt"
REDIS_PASSWORD="$(secret)"
{ cat "$HERE/data/redis.conf"; printf 'requirepass %s\n' "$REDIS_PASSWORD"; } > "$ETC/redis/redis.conf"
own 999:1000 "$ETC/redis"
install -d -m 700 -o 999 -g 1000 "$COULI_PROD_DATA/redis"

docker compose -f "$HERE/data/compose.yaml" up -d --wait --wait-timeout 180

echo '[init] roles and database'
psql_su -d postgres < "$BOOTSTRAP/roles.sql"
declare -A PASSWORD
for role in migrator app payout readonly maint; do
  PASSWORD[$role]="$(secret)"
  psql_su -d postgres <<< "SET log_statement = 'none'; SET log_min_error_statement = panic; ALTER ROLE couli_$role PASSWORD '${PASSWORD[$role]}';"
done
# template0: without the monitoring objects Pigsty adds to template1, as in the local and CI databases.
psql_su -d postgres <<< 'CREATE DATABASE couli OWNER couli_migrator TEMPLATE template0; REVOKE CONNECT ON DATABASE couli FROM PUBLIC; GRANT CONNECT ON DATABASE couli TO couli_app, couli_payout, couli_readonly, couli_maint;'
psql_su -d couli < "$BOOTSTRAP/extensions.sql"

echo '[init] signing keys and env files'
install -d -m 700 "$ETC"/{jwt,jwt-pub,config-sign,keys,keys-payout,secrets-app,secrets-payout}
install -d -m 755 "$ETC/agent-prompts"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$ETC/jwt/es256.pem" 2> /dev/null
openssl pkey -in "$ETC/jwt/es256.pem" -pubout -out "$ETC/jwt-pub/es256.pub.pem"
date +prod-%Y-%m | tee "$ETC/jwt/key-id" > "$ETC/jwt-pub/key-id"
own 20001:20001 "$ETC/jwt"
own 20001:20001 "$ETC/jwt-pub"
url() { printf 'postgres://couli_%s:%s@10.78.42.1:5432/couli?sslmode=verify-ca&sslrootcert=/etc/pki/ca.crt' "$1" "${PASSWORD[$1]}"; }
key_settings() { cat << 'KEYS'
FIELD_KEY_PROVIDER=kms
FIELD_KEYRING_FILE=/run/couli-keys/keyring.json
PRIOR_IDENTITY_KEY_PROVIDER=kms
PRIOR_IDENTITY_KEYRING_FILE=/run/couli-keys/prior-identity-keyring.json
KMS_SECRET_DIR=/run/couli-secrets
KEYS
}
# Every production process refuses to start without it, payout included; one value for all.
HASH_KEY="$(openssl rand -hex 32)"
{
  echo "DATABASE_URL=$(url app)"
  echo "DATABASE_READ_URL=$(url readonly)"
  echo "DATABASE_MAINT_URL=$(url maint)"
  echo "REDIS_URL=redis://:$REDIS_PASSWORD@couli-prod-redis:6379"
  key_settings
  echo "AGENT_USER_HASH_KEY=$HASH_KEY"
  cat << 'APP'
TRUSTED_PROXIES=10.78.40.1/32
CONFIG_SIGN_KEY_FILE=/run/couli-config-sign/es256.pem
CONFIG_SIGN_KEY_ID=
TAOBAO_OAUTH_REDIRECT_URI=https://admin.couliapp.com/unions/oauth-callback
TAOBAO_USER_OAUTH_REDIRECT_URI=https://h5.couliapp.com/taobao-auth-callback
PDD_CLIENT_ID=
TAOBAO_APP_KEY=
JD_APP_KEY=
DATAOKE_APP_KEY=
SMS_ACCESS_KEY_ID=
SMS_ACCESS_KEY_SECRET=
SMS_SIGN_NAME=
SMS_TEMPLATE_VERIFY_CODE=
APP
} > "$ETC/app.env"
{
  echo "ADMIN_TOKEN_SIGNING_KEY=$(openssl rand 32 | basenc --base64url | tr -d '=\n')"
  echo ADMIN_IP_ALLOWLIST=
  echo ADMIN_CORS_ORIGIN=https://admin.couliapp.com
} > "$ETC/admin.env"
{ echo "DATABASE_URL=$(url payout)"; key_settings; echo "AGENT_USER_HASH_KEY=$HASH_KEY"; echo 'PAYOUT_MODE=dry_run'; } > "$ETC/payout.env"
echo "MIGRATOR_DATABASE_URL=$(url migrator)&uselibpqcompat=true" > "$ETC/migrator.env"
echo '[init] done; next init-keys.sh, then preflight.sh lists what is still to be filled in'
