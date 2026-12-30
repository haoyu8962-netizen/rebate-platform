#!/usr/bin/env bash
# Installs the production database, Redis and their monitoring with Pigsty v4.5.0 (B1-26c, ADR-0002).
# Run by the owner, as root:
#   install.sh --production
# This host is shared, so only these parts run: certificate authority, etcd, PostgreSQL, HAProxy, Redis
# and the monitoring without nginx and DNS. The inventory is in the private repository
# (ops/pigsty/prod); only the reviewed text is taken. NEVER run slim.yml, deploy.yml, infra.yml or
# node.yml in full here: Pigsty's node role overwrites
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
MANIFEST_SHA256=ce33d4ff08dafc1fadadf6256d54377cf8ee1bdbb008efec282e92073b26977b
REDIS=redis-prod-1-6379
ETCD_UID=545 # the package would pick 999, the user inside the staging database container
PACKAGES=(etcd postgresql-18 postgresql-client-18 postgresql-18-pgvector patroni python3-etcd pgbackrest haproxy redis-server
  victoria-metrics victoria-logs vmutils alertmanager grafana grafana-victoriametrics-ds grafana-victorialogs-ds
  vector node-exporter pg-exporter pgbackrest-exporter redis-exporter)
# shellcheck source=../pg.sh
source "$HERE/../pg.sh"
refuse() { echo "[pigsty] refused: $*" >&2; exit 2; }

[[ ! -e "$CONF/installed" ]] || refuse 'the production database is already installed'
if [[ ! -e "$CONF/pigsty.yml" ]]; then
  # Everything this script and Pigsty write or remove outside /etc/couli-prod.
  for path in "$ROOT"/etc/{patroni,etcd,haproxy,redis,default/haproxy,default/redis-server,tmpfiles.d/redis.conf,pgbackrest,pgbackrest.conf,sudoers.d/postgres,postgresql-common/createcluster.conf} \
    "$ROOT"/etc/profile.d/{pgsql,pg-alias,etcdctl}.sh "$UNITS"/{patroni,etcd,postgres,haproxy,redis-server,"$REDIS"}.service{,.d} \
    "$ROOT"/etc/{grafana,dashboards,vector,alertmanager.yml,pg_exporter.yml} "${MONITORING[@]/#/$ROOT/etc/default/}" \
    "${MONITORING[@]/#/$UNITS/}" "$ROOT/infra" "$ROOT/var/lib/grafana" \
    "$ROOT/pg" "$SOURCE" "$DATA"/{postgres,etcd,pg-backup,redis,infra,vector}; do
    [[ ! -e "$path" && ! -L "$path" && ! -e "$path.service" && ! -e "$path.service.d" ]] || refuse "$path exists: another database, Redis or monitoring is or was on this host"
  done
  [[ -z "$(getent passwd postgres etcd haproxy redis victoria prometheus grafana "$ETCD_UID")" ]] \
    || refuse "a user postgres, etcd, haproxy, redis, victoria, prometheus, grafana or with uid $ETCD_UID exists already"
fi
[[ -d "$DATA" ]] || refuse "$DATA does not exist (mount the data disk there)"
[[ -s "$CONF/repo.yml" ]] || refuse "$CONF/repo.yml is missing"
if [[ "$(grep -v '^#' "$CONF/repo.yml")" == *'<'* ]]; then refuse 'repo.yml still has <...> to fill in'; fi
{ command -v ansible-playbook && python3 -c 'import jmespath, requests'; } > /dev/null 2>&1 || refuse 'ansible, python3-jmespath or python3-requests is not installed'
[[ "$(sha256sum "$CONF/pigsty-v4.5.0.tgz" 2> /dev/null | cut -d' ' -f1)" == "$ARCHIVE_SHA256" ]] || refuse "$CONF/pigsty-v4.5.0.tgz is missing or not the reviewed one"
[[ "$(sha256sum "$CONF/pigsty.yml.template" 2> /dev/null | cut -d' ' -f1)" == "$MANIFEST_SHA256" ]] || refuse "$CONF/pigsty.yml.template is missing or not the reviewed one"
# Written once with its passwords. A retry after a failure takes it as it was written.
[[ ! -e "$CONF/pigsty.yml" || "$(sha256sum "$CONF/pigsty.yml" | cut -d' ' -f1)" == "$(cat "$CONF/pigsty.yml.sha256" 2> /dev/null)" ]] || refuse "$CONF/pigsty.yml was changed after it was written"
[[ -s "$ROOT/etc/couli-prod/firewall.env" ]] || refuse "$ROOT/etc/couli-prod/firewall.env is missing"
for address in 10.78.42.1 10.78.42.2; do
  [[ -n "$(ip -o address show to "$address")" ]] || refuse "$address is not on this host (couli-prod-db-net.service)"
done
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
  TEXT="$(cat "$CONF/pigsty.yml.template")"
  TEXT="${TEXT//@DATA@/$DATA}"
  # Every line with a setting gets its own value. In the shell, so that none shows in the process list.
  while [[ "$TEXT" == *': @SECRET@'* ]]; do TEXT="${TEXT/': @SECRET@'/": $(openssl rand -hex 24)"}"; done
  printf '%s\n' "$TEXT" > "$CONF/pigsty.yml.partial"
  sha256sum "$CONF/pigsty.yml.partial" | cut -d' ' -f1 > "$CONF/pigsty.yml.sha256"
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
limit haproxy 128M
limit "$REDIS" 256M RestartSec=5
# The monitoring shares one limit of its own, goes first when the host runs out of memory, and stays
# away for a minute. Pigsty would exempt its stores from the killer.
for unit in "${MONITORING[@]}"; do
  install -d -m 755 "$UNITS/$unit.service.d"
  printf '%s\n' '[Unit]' Requires=couli-prod-firewall.service After=couli-prod-firewall.service \
    '[Service]' Slice=couliprodmon.slice OOMScoreAdjust=900 Restart=on-failure RestartSec=60 > "$UNITS/$unit.service.d/couli-prod.conf"
  chmod 644 "$UNITS/$unit.service.d/couli-prod.conf"
done
# Pigsty lets everyone look without a login. Grafana cannot reach the internet, so it need not try.
printf '%s\n' Environment=GF_AUTH_ANONYMOUS_ENABLED=false Environment=GF_PLUGINS_PREINSTALL_DISABLED=true \
  Environment=GF_ANALYTICS_REPORTING_ENABLED=false Environment=GF_ANALYTICS_CHECK_FOR_UPDATES=false \
  Environment=GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false >> "$UNITS/grafana-server.service.d/couli-prod.conf"
systemctl daemon-reload

rm -rf "$SOURCE"
install -d -m 700 "$SOURCE"
tar xzf "$CONF/pigsty-v4.5.0.tgz" -C "$SOURCE" --strip-components 1 --no-same-owner
# The authority that signs the database certificate outlives the unpacked source.
install -d -m 700 "$CONF/pki"
rm -rf "$SOURCE/files/pki"
ln -s "$CONF/pki" "$SOURCE/files/pki"
play() { # PLAYBOOK ARGUMENTS...
  systemd-run --quiet --pipe --wait --collect --slice=couliprod.slice -p WorkingDirectory="$SOURCE" -p UMask=0022 -E HOME=/root -E LANG=C.UTF-8 \
    ansible-playbook -i "$CONF/pigsty.yml" -e "@$CONF/repo.yml" "$@" > "$CONF/install.log" 2>&1 \
    || { echo "[pigsty] FAILED: see $CONF/install.log" >&2; exit 1; }
}
echo '[pigsty] users and packages'
getent group etcd > /dev/null || groupadd -r -g "$ETCD_UID" etcd
getent passwd etcd > /dev/null || useradd -r -u "$ETCD_UID" -g etcd -d /var/lib/etcd -s /usr/sbin/nologin etcd
play slim.yml -t id,pg_dbsu
# Pigsty's own task would add users for nginx and DNS as well.
getent group infra > /dev/null || groupadd -r infra
for user in victoria prometheus grafana; do
  getent passwd "$user" > /dev/null || useradd -r -U -G infra -d /infra -s /usr/sbin/nologin "$user"
done
# No default cluster, and no service starts before its settings are written.
[[ -d "$ROOT/etc/postgresql-common" ]] || install -d -m 755 "$ROOT/etc/postgresql-common"
echo 'create_main_cluster = false' > "$ROOT/etc/postgresql-common/createcluster.conf"
chmod 644 "$ROOT/etc/postgresql-common/createcluster.conf"
# Only these, and only until a reboot: a policy-rc.d would hold back every package on the host. The
# instance the Redis package brings stays off for good.
systemctl mask --quiet redis-server.service
systemctl mask --runtime --quiet etcd.service patroni.service haproxy.service "${MONITORING[@]/%/.service}"
(umask 022 && apt_get -qq -y install --no-install-recommends "${PACKAGES[@]}") > "$CONF/packages.log" 2>&1 || { echo "[pigsty] FAILED: see $CONF/packages.log" >&2; exit 1; }
systemctl unmask --runtime --quiet etcd.service patroni.service haproxy.service "${MONITORING[@]/%/.service}"

echo '[pigsty] firewall'
# Before anything listens; the packages have just created the users its rules name. Never restarted:
# Docker and the services depend on it. apply takes settings corrected since a failed run.
systemctl enable --now --quiet couli-prod-firewall.service
"$HERE/../firewall/firewall.sh" apply || true
nft list table inet couli_prod_iso > /dev/null || { echo '[pigsty] FAILED: the firewall is not loaded' >&2; exit 1; }

# Before etcd, which registers itself there. Pigsty would link /infra to /data/infra.
ln -sfn "$DATA/infra" "$ROOT/infra"
play infra.yml -t id,infra_dir --skip-tags infra_dir_link

echo '[pigsty] certificate authority, etcd, PostgreSQL'
play slim.yml -t id,ca,etcd,pgsql --skip-tags pg_service

echo '[pigsty] HAProxy, Redis'
# Written first, started after the corrections: Pigsty opens the statistics page to every network.
play slim.yml -t id,haproxy_install,haproxy_config,pg_service_config --skip-tags haproxy_reload
correct() { # FILE FROM TO
  sed -i "s|^\( *\)$2\( .*\)\?$|\1$3\2|" "$1"
  awk -v line="$3" '{ sub(/^ */, "") } $0 == line || index($0, line " ") == 1 { found = 1 } END { exit !found }' "$1" \
    || { echo "[pigsty] FAILED: $1 has no line $3" >&2; exit 1; }
}
correct "$ROOT/etc/haproxy/haproxy.cfg" 'bind \*:9101' 'bind 10.78.42.1:9101'
play redis.yml -t redis_dir,redis_config
correct "$ROOT/etc/redis/$REDIS.conf" 'appendfsync everysec' 'appendfsync always'
systemctl daemon-reload
systemctl enable --quiet haproxy.service "$REDIS.service"
systemctl restart haproxy.service "$REDIS.service"
# Pigsty points every login shell on the host at this database: a psql meant for another one would land here.
rm -f "$ROOT"/etc/profile.d/{pgsql,pg-alias,etcdctl}.sh
# Pigsty goes on when it cannot create the repository in the bucket, and nothing would create it later.
as_pg pgbackrest --stanza="$STANZA" check > "$CONF/backup.log" 2>&1 \
  || { echo "[pigsty] FAILED: the backup bucket does not take the database log, see $CONF/backup.log; correct repo.yml and run again" >&2; exit 1; }

echo '[pigsty] monitoring'
# Pigsty's default reads every disk, mount and interface, also those of the other systems on this host. Here:
# the mounts and interfaces of production, and load, processor and memory of the machine as a whole.
METRICS="--collector.disable-defaults --collector.cpu --collector.loadavg --collector.meminfo --collector.stat --collector.vmstat --collector.time --collector.uname"
METRICS+=" --collector.filesystem --collector.filesystem.mount-points-include=^(/|$DATA)$ --collector.netdev --collector.netdev.device-include=^cprod"
# Without the parts for nginx and DNS. No database login for Grafana (add_ds), and vector starts only
# after its correction: it would read the journal of the other systems on this host too.
play infra.yml -t id,infra_cert_issue,vmetrics,vlogs,vmalert,alertmanager,grafana,node_exporter,vector_config,node_register,infra_register --skip-tags add_ds \
  -e "{\"node_exporter_options\": \"$METRICS\"}"
correct "$ROOT/etc/vector/node.yaml" 'since_now: false' \
  "include_units: [couli-prod-firewall, couli-prod-check, etcd, patroni, haproxy, $REDIS, $(sed 's/ /, /g' <<< "${MONITORING[*]}")]"
# Pigsty's certificates stay out of /etc/pki, which belongs to staging.
install -d -m 750 -g infra "$ROOT/infra/pki"
install -m 640 -g infra "$CONF"/pki/{ca/ca.crt,infra/infra-1.crt,infra/infra-1.key} "$ROOT/infra/pki/"
correct "$ROOT/infra/prometheus.yml" 'ca_file: *\/etc\/pki\/ca.crt' 'ca_file: /infra/pki/ca.crt'
correct "$ROOT/infra/prometheus.yml" 'cert_file: *\/etc\/pki\/infra.crt' 'cert_file: /infra/pki/infra-1.crt'
correct "$ROOT/infra/prometheus.yml" 'key_file: *\/etc\/pki\/infra.key' 'key_file: /infra/pki/infra-1.key'
rm -f "$ROOT"/infra/targets/ping/*.yml "$ROOT/etc/vector/nginx.yaml" # nothing here answers for these
play pgsql.yml -t id,pg_exporter,pgbackrest_exporter,pg_register --skip-tags add_ds
play redis.yml -t redis_exporter,redis_register
systemctl enable --quiet "${MONITORING[@]/%/.service}"
systemctl restart "${MONITORING[@]/%/.service}"
sleep 5
# Pigsty goes on when one of them does not start.
for unit in "${MONITORING[@]}"; do
  systemctl is-active -q "$unit.service" || { echo "[pigsty] FAILED: $unit did not start" >&2; exit 1; }
done
date +%F > "$CONF/installed"
echo '[pigsty] done; next init-node.sh (README section 4)'
