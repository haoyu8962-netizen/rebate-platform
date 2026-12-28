# Sourced by the scripts that talk to the production database (B1-26c). Pigsty runs it on the host
# (pigsty/install.sh); commands go through the local socket as the system user postgres.
# shellcheck shell=bash disable=SC2034
PG_BIN=/usr/pgsql/bin
STANZA=couli-prod
as_pg() { (cd / && exec runuser -u postgres -- "$@"); }
psql_su() { as_pg "$PG_BIN/psql" -Xq -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U postgres "$@"; }
