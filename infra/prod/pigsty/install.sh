#!/usr/bin/env bash
# Installs the production database with Pigsty v4.5.0 (B1-26c, ADR-0002). Run by the owner, as root:
#   install.sh --production
# This host is shared, so only the parts for the database run: certificate authority, etcd and
# PostgreSQL. NEVER run slim.yml, deploy.yml or node.yml in full here: Pigsty's node role overwrites
# /etc/pki/ca.crt, which the staging containers mount, and retunes the whole machine.
# Refuses when installing would upgrade or remove any package already present. After a failure it can
# be run again; after a success it refuses. Prints no value.
set -Eeuo pipefail
umask 077
[[ "${1:-}" == --production && $# == 1 ]] || { echo 'usage: install.sh --production' >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="${COULI_PROD_ROOT:-}"
DATA="${COULI_PROD_DATA:-/data/couli-prod}"
CONF="$ROOT/etc/couli-prod/pigsty"
SOURCE="$ROOT/opt/couli/pigsty"
UNITS="$ROOT/etc/systemd/system"
ARCHIVE_SHA256=64c272eb7bd125dadcac6ff453cd0d03e167974eaee94a52af19bd0988e3cbbc
ADDRESS=10.78.42.1
ETCD_UID=545 # the package would pick 999, the user inside the staging database container
PACKAGES=(etcd postgresql-18 postgresql-client-18 postgresql-18-pgvector patroni python3-etcd pgbackrest)
refuse() { echo "[pigsty] refused: $*" >&2; exit 2; }

[[ ! -e "$CONF/installed" ]] || refuse 'the production database is already installed'
if [[ ! -e "$CONF/pigsty.yml" ]]; then
  # Everything this script and Pigsty write or remove outside /etc/couli-prod.
  for path in "$ROOT"/etc/{patroni,etcd,pgbackrest,pgbackrest.conf,sudoers.d/postgres,postgresql-common/createcluster.conf} \
    "$ROOT"/etc/profile.d/{pgsql,pg-alias,etcdctl}.sh "$UNITS"/{patroni,etcd,postgres}.service{,.d} \
    "$ROOT/pg" "$SOURCE" "$DATA"/{postgres,etcd,pg-backup}; do
    [[ ! -e "$path" && ! -L "$path" ]] || refuse "$path exists: another PostgreSQL or etcd is or was on this host"
  done
  [[ -z "$(getent passwd postgres etcd "$ETCD_UID")" ]] || refuse "a user postgres, etcd or with uid $ETCD_UID exists already"
fi
[[ -d "$DATA" ]] || refuse "$DATA does not exist (mount the data disk there)"
[[ -s "$CONF/repo.yml" ]] || refuse "$CONF/repo.yml is missing"
if [[ "$(grep -v '^#' "$CONF/repo.yml")" == *'<'* ]]; then refuse 'repo.yml still has <...> to fill in'; fi
{ command -v ansible-playbook && python3 -c 'import jmespath'; } > /dev/null 2>&1 || refuse 'ansible or python3-jmespath is not installed'
[[ "$(sha256sum "$CONF/pigsty-v4.5.0.tgz" 2> /dev/null | cut -d' ' -f1)" == "$ARCHIVE_SHA256" ]] || refuse "$CONF/pigsty-v4.5.0.tgz is missing or not the reviewed one"
[[ -n "$(ip -o address show to "$ADDRESS")" ]] || refuse "$ADDRESS is not on this host (couli-prod-db-net.service)"
systemctl is-active -q couliprod.slice || refuse 'couliprod.slice is not active'

echo '[pigsty] packages: checking that nothing already installed would change'
chmod 600 "$CONF/repo.yml"
mkdir -p "$CONF"/apt/{lists/partial,sources}
cat > "$CONF/apt/sources/pigsty.list" << LIST
deb [signed-by=$HERE/keys/pigsty.asc] https://repo.pigsty.cc/apt/infra/ generic main
deb [signed-by=$HERE/keys/pgdg.asc] https://mirrors.aliyun.com/postgresql/repos/apt/ noble-pgdg main
deb [arch=amd64 signed-by=$HERE/keys/pgdg.asc] https://apt-archive.postgresql.org/pub/repos/apt noble-pgdg-archive main
LIST
# The distribution's own packages: in sources.list, which apt reads anyway, or here since Ubuntu 24.04.
UBUNTU="$ROOT/etc/apt/sources.list.d/ubuntu.sources"
[[ ! -e "$UBUNTU" ]] || cp "$UBUNTU" "$CONF/apt/sources/"
# Own sources, pins and lists: the package sources of the host stay as they are.
apt_get() {
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get -o Dir::Etc::sourceparts="$CONF/apt/sources" \
    -o Dir::Etc::preferences="$HERE/packages.pins" -o Dir::State::lists="$CONF/apt/lists" \
    -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= -o Dpkg::Options::=--force-confold "$@"
}
apt_get -qq update
PLAN="$(apt_get -s install --no-install-recommends "${PACKAGES[@]}")"
CHANGED="$(awk '/^Remv/ || (/^Inst/ && $3 ~ /^\[/) { print $2 }' <<< "$PLAN" | tr '\n' ' ')"
[[ -z "$CHANGED" ]] || refuse "installing would upgrade or remove: $CHANGED"

echo '[pigsty] settings and limits'
if [[ ! -e "$CONF/pigsty.yml" ]]; then
  TEXT="$(cat "$HERE/pigsty.yml.template")"
  TEXT="${TEXT//@DATA@/$DATA}"
  # Every line with a setting gets its own value. In the shell, so that none shows in the process list.
  while [[ "$TEXT" == *': @SECRET@'* ]]; do TEXT="${TEXT/': @SECRET@'/": $(openssl rand -hex 24)"}"; done
  printf '%s\n' "$TEXT" > "$CONF/pigsty.yml.partial"
  mv "$CONF/pigsty.yml.partial" "$CONF/pigsty.yml"
fi
# Before anything starts: inside the production limits, and not exempt from the out-of-memory killer
# as Pigsty would have it, which would sacrifice the other systems first.
limit() { # UNIT MEMORY EXTRA...
  install -d -m 755 "$UNITS/$1.service.d"
  printf '%s\n' '[Service]' Slice=couliprod.slice OOMScoreAdjust=550 "MemoryMax=$2" "${@:3}" > "$UNITS/$1.service.d/couli-prod.conf"
  chmod 644 "$UNITS/$1.service.d/couli-prod.conf"
}
limit patroni 1024M ExecStartPre= Restart=on-failure RestartSec=5
limit etcd 128M Restart=on-failure RestartSec=5
systemctl daemon-reload

rm -rf "$SOURCE"
install -d -m 700 "$SOURCE"
tar xzf "$CONF/pigsty-v4.5.0.tgz" -C "$SOURCE" --strip-components 1 --no-same-owner
# The authority that signs the database certificate outlives the unpacked source.
install -d -m 700 "$CONF/pki"
rm -rf "$SOURCE/files/pki"
ln -s "$CONF/pki" "$SOURCE/files/pki"
play() {
  systemd-run --quiet --pipe --wait --collect --slice=couliprod.slice -p WorkingDirectory="$SOURCE" -p UMask=0022 -E HOME=/root -E LANG=C.UTF-8 \
    ansible-playbook -i "$CONF/pigsty.yml" -e "@$CONF/repo.yml" slim.yml "$@" > "$CONF/install.log" 2>&1 \
    || { echo "[pigsty] FAILED: see $CONF/install.log" >&2; exit 1; }
}
echo '[pigsty] users and packages'
getent group etcd > /dev/null || groupadd -r -g "$ETCD_UID" etcd
getent passwd etcd > /dev/null || useradd -r -u "$ETCD_UID" -g etcd -d /var/lib/etcd -s /usr/sbin/nologin etcd
play -t id,pg_dbsu
# No default cluster, and no service starts before its settings are written.
[[ -d "$ROOT/etc/postgresql-common" ]] || install -d -m 755 "$ROOT/etc/postgresql-common"
echo 'create_main_cluster = false' > "$ROOT/etc/postgresql-common/createcluster.conf"
chmod 644 "$ROOT/etc/postgresql-common/createcluster.conf"
# Only these two, and only until a reboot: a policy-rc.d would hold back every package on the host.
systemctl mask --runtime --quiet etcd.service patroni.service
(umask 022 && apt_get -qq -y install --no-install-recommends "${PACKAGES[@]}") > "$CONF/packages.log" 2>&1 || { echo "[pigsty] FAILED: see $CONF/packages.log" >&2; exit 1; }
systemctl unmask --runtime --quiet etcd.service patroni.service

echo '[pigsty] certificate authority, etcd, PostgreSQL'
play -t id,ca,etcd,pgsql --skip-tags pg_service
# Pigsty points every login shell on the host at this database: a psql meant for another one would land here.
rm -f "$ROOT"/etc/profile.d/{pgsql,pg-alias,etcdctl}.sh
date +%F > "$CONF/installed"
echo '[pigsty] done; next the firewall and init-node.sh (README section 4)'
