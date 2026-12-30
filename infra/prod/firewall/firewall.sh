#!/usr/bin/env bash
# Production container firewall (B1-26c): firewall.sh apply|refresh|render
#   apply    load table couli_prod_iso (atomically), then refresh. Run before Docker starts, after
#            pigsty/install.sh has created the database users.
#   refresh  resolve the allowed host names into the address sets; every 5 minutes by timer.
#   render   print the table, change nothing.
# Until a name resolves its set is empty and the traffic is refused, never the reverse.
# Settings: /etc/couli-prod/firewall.env (names and addresses, no secret).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
CONF="${COULI_PROD_ROOT:-}/etc/couli-prod/firewall.env"
value() { sed -n "s/^$1=//p" "$CONF" | tail -n 1; }
WAN_IF="$(value WAN_IF)"
SELF_IPS="$(value SELF_IPS)"
WEB_USER="$(value WEB_USER)"
[[ "$WAN_IF" =~ ^[a-z0-9]+$ && "$WEB_USER" =~ ^[a-z0-9_-]+$ && "$SELF_IPS" =~ ^[0-9.]+(,[0-9.]+)*$ ]] || { echo '[firewall] WAN_IF, WEB_USER or SELF_IPS is missing or malformed' >&2; exit 2; }
WEB_UID="$(id -u "$WEB_USER")"
PG_UID="$(id -u postgres)"
ETCD_UID="$(id -u etcd)"
HAPROXY_UID="$(id -u haproxy)"
REDIS_UID="$(id -u redis)"
VICTORIA_UID="$(id -u victoria)"
PROMETHEUS_UID="$(id -u prometheus)"
GRAFANA_UID="$(id -u grafana)"

render() { sed -e "s/@WAN_IF@/$WAN_IF/g" -e "s/@SELF_IPS@/$SELF_IPS/g" -e "s/@WEB_UID@/$WEB_UID/g" -e "s/@PG_UID@/$PG_UID/g" -e "s/@ETCD_UID@/$ETCD_UID/g" -e "s/@HAPROXY_UID@/$HAPROXY_UID/g" -e "s/@REDIS_UID@/$REDIS_UID/g" \
  -e "s/@VICTORIA_UID@/$VICTORIA_UID/g" -e "s/@PROMETHEUS_UID@/$PROMETHEUS_UID/g" -e "s/@GRAFANA_UID@/$GRAFANA_UID/g" "$HERE/couli-prod.nft.template"; }

refresh() {
  local set allowed names name address status=0
  for set in kms4:KMS_HOSTS oss4:OSS_HOSTS payout4:PAYOUT_HOSTS; do
    # Each set takes only the names it is for; payout4 only the gateways of the payout channels.
    case "$set" in
      kms4:*) allowed='^(kms-vpc\.[a-z0-9-]+|[a-z0-9-]+\.cryptoservice\.kms)\.aliyuncs\.com$' ;;
      oss4:*) allowed='^([a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$' ;;
      payout4:*) allowed='^openapi\.alipay\.com$' ;;
    esac
    names="$(value "${set#*:}")"
    for name in ${names//,/ }; do
      [[ "$name" =~ $allowed ]] || { echo "[firewall] $name is not an allowed name" >&2; status=1; continue; }
      local found=0
      for address in $(getent ahostsv4 "$name" | awk '{print $1}' | sort -u); do
        # The metadata service must never enter a set, whatever DNS says.
        [[ "$address" != 100.100.100.200 ]] || continue
        # Kept for a day after it was last seen: a changed DNS answer does not cut a live connection.
        nft "add element inet couli_prod_iso ${set%%:*} { $address timeout 24h }; delete element inet couli_prod_iso ${set%%:*} { $address }; add element inet couli_prod_iso ${set%%:*} { $address timeout 24h }"
        found=1
      done
      [[ "$found" == 1 ]] || { echo "[firewall] $name did not resolve" >&2; status=1; }
    done
  done
  return "$status"
}

case "${1:-}" in
  render) render ;;
  apply) render | nft -f - ; refresh ;;
  refresh) refresh ;;
  *) echo 'usage: firewall.sh apply|refresh|render' >&2; exit 2 ;;
esac
