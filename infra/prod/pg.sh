# Sourced by the scripts that talk to the production database (B1-26c). Pigsty runs it on the host
# (pigsty/install.sh); commands go through the local socket as the system user postgres.
# shellcheck shell=bash disable=SC2034
PG_BIN=/usr/pgsql/bin
STANZA=couli-prod
# The services of the monitoring: pigsty/install.sh sets them up, check.sh looks at every one.
MONITORING=(vmetrics vlogs vmalert alertmanager grafana-server vector node_exporter pg_exporter pgbackrest_exporter redis_exporter)
as_pg() { (cd / && exec runuser -u postgres -- "$@"); }
# For work that takes memory: inside the production limits, killed before anything else on the host,
# and in the caller's hands (a scope, not a service), so that Ctrl-C reaches it.
as_pg_limited() { (cd / && exec systemd-run --quiet --scope --collect --slice=couliprod.slice choom -n 900 -- runuser -u postgres -- "$@"); }
psql_su() { as_pg "$PG_BIN/psql" -Xq -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U postgres "$@"; }
