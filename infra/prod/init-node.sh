#!/usr/bin/env bash
# One-time preparation of the node for production (B1-26c). Run by the owner, as root: init-node.sh --production
# Generates passwords, database certificate and signing keys, starts PostgreSQL and Redis, creates
# roles and the empty database, and writes the env files with everything the owner must fill in left
# empty (preflight.sh lists what is still missing). Refuses to run twice; never touches staging or
# the other systems on the host. Prints no value.
# Before: mount the data disk at /data/couli-prod, build the database image (README section 4) and
# fill in /etc/couli-prod/pgbackrest/pgbackrest.conf and firewall.env from their examples.
set -Eeuo pipefail
umask 077
[[ "${1:-}" == --production && $# == 1 ]] || { echo 'usage: init-node.sh --production' >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd -P)"
export COULI_PROD_ROOT="${COULI_PROD_ROOT:-}"
export COULI_PROD_DATA="${COULI_PROD_DATA:-/data/couli-prod}"
ETC="$COULI_PROD_ROOT/etc/couli-prod"
BOOTSTRAP="${COULI_BOOTSTRAP:-$HERE/../../db/bootstrap}"
refuse() { echo "[init] refused: $*" >&2; exit 2; }
[[ ! -e "$ETC/app.env" && ! -e "$ETC/pg" ]] || refuse "$ETC is already initialised"
[[ ! -e "$COULI_PROD_DATA/pg" && ! -e "$COULI_PROD_DATA/redis" ]] || refuse "$COULI_PROD_DATA already holds data"
[[ -d "$COULI_PROD_DATA" ]] || refuse "$COULI_PROD_DATA does not exist (mount the data disk there)"
[[ -s "$ETC/pgbackrest/pgbackrest.conf" ]] || refuse "$ETC/pgbackrest/pgbackrest.conf is missing"
if [[ "$(grep -v '^#' "$ETC/pgbackrest/pgbackrest.conf")" == *'<'* ]]; then refuse 'pgbackrest.conf still has <...> to fill in'; fi
[[ -s "$BOOTSTRAP/roles.sql" && -s "$BOOTSTRAP/extensions.sql" ]] || refuse "$BOOTSTRAP is incomplete"
docker image inspect couli-prod-pg:18-pgbackrest-2.60.2 redis:7.4.11-alpine > /dev/null 2>&1 || refuse 'the database or redis image is not loaded'
if [[ -z "$COULI_PROD_ROOT" ]]; then nft list table inet couli_prod_iso > /dev/null 2>&1 || refuse 'the firewall is not loaded'; fi

secret() { openssl rand -hex 24; }
own() { chown -R "$1" "$2"; find "$2" -type f -exec chmod 400 {} +; find "$2" -type d -exec chmod 500 {} +; }

echo '[init] database certificate and passwords'
install -d -m 755 "$ETC" "$ETC/pki"
install -d -m 700 "$ETC/ca" "$ETC/pg" "$ETC/redis"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -subj /CN=couli-prod-db-ca \
  -addext basicConstraints=critical,CA:TRUE -keyout "$ETC/ca/ca.key" -out "$ETC/ca/ca.crt" 2> /dev/null
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=couli-prod-pg -keyout "$ETC/pg/server.key" -out "$ETC/ca/server.csr" 2> /dev/null
openssl x509 -req -in "$ETC/ca/server.csr" -CA "$ETC/ca/ca.crt" -CAkey "$ETC/ca/ca.key" -CAcreateserial -days 3650 \
  -extfile <(printf 'subjectAltName=DNS:couli-prod-pg\nbasicConstraints=CA:FALSE') -out "$ETC/pg/server.crt" 2> /dev/null
install -m 644 "$ETC/ca/ca.crt" "$ETC/pki/ca.crt"
install -m 400 "$HERE/data/pg_hba.conf" "$ETC/pg/pg_hba.conf"
secret | tr -d '\n' > "$ETC/pg/superuser"
own 999:999 "$ETC/pg"
own 999:999 "$ETC/pgbackrest"
REDIS_PASSWORD="$(secret)"
{ cat "$HERE/data/redis.conf"; printf 'requirepass %s\n' "$REDIS_PASSWORD"; } > "$ETC/redis/redis.conf"
own 999:1000 "$ETC/redis"
install -d -m 700 -o 999 -g 999 "$COULI_PROD_DATA/pg"
install -d -m 700 -o 999 -g 1000 "$COULI_PROD_DATA/redis"

echo '[init] database and redis'
docker compose -f "$HERE/data/compose.yaml" up -d --wait --wait-timeout 180
psql_su() { docker exec -i -u postgres couli-prod-pg psql -Xq -v ON_ERROR_STOP=1 -U postgres "$@"; }
psql_su -d postgres < "$BOOTSTRAP/roles.sql"
declare -A PASSWORD
for role in migrator app payout readonly maint; do
  PASSWORD[$role]="$(secret)"
  psql_su -d postgres <<< "SET log_statement = 'none'; SET log_min_error_statement = panic; ALTER ROLE couli_$role PASSWORD '${PASSWORD[$role]}';"
done
psql_su -d postgres <<< 'CREATE DATABASE couli OWNER couli_migrator; REVOKE CONNECT ON DATABASE couli FROM PUBLIC; GRANT CONNECT ON DATABASE couli TO couli_app, couli_payout, couli_readonly, couli_maint;'
psql_su -d couli < "$BOOTSTRAP/extensions.sql"

echo '[init] signing keys and env files'
install -d -m 700 "$ETC"/{jwt,jwt-pub,config-sign,keys,keys-payout,secrets-app,secrets-payout}
install -d -m 755 "$ETC/agent-prompts"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$ETC/jwt/es256.pem" 2> /dev/null
openssl pkey -in "$ETC/jwt/es256.pem" -pubout -out "$ETC/jwt-pub/es256.pub.pem"
date +prod-%Y-%m | tee "$ETC/jwt/key-id" > "$ETC/jwt-pub/key-id"
own 20001:20001 "$ETC/jwt"
own 20001:20001 "$ETC/jwt-pub"
url() { printf 'postgres://couli_%s:%s@couli-prod-pg:5432/couli?sslmode=verify-ca&sslrootcert=/etc/pki/ca.crt' "$1" "${PASSWORD[$1]}"; }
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
chmod 400 "$ETC/ca"/*
echo '[init] done; next init-keys.sh, then preflight.sh lists what is still to be filled in'
