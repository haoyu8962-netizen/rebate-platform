#!/usr/bin/env bash
# Host check every 2 minutes (B1-26c): containers, database, Redis, backup age, WAL archiving, disk, memory,
# firewall, and what the monitoring reports. It needs none of the monitoring, which goes first when memory is short.
# Exit 1 with one line per problem. When /etc/couli-prod/alert-webhook (a WeCom robot address, root,
# 400) exists, a changed list of problems, or an unchanged one every 6 hours, is pushed there.
# It runs on the same machine, so a dead machine stays silent: the outside probe covers that.
set -uo pipefail
ROOT="${COULI_PROD_ROOT:-}"
DATA="${COULI_PROD_DATA:-/data/couli-prod}"
STATE="$ROOT/var/lib/couli-prod"
WEBHOOK="$ROOT/etc/couli-prod/alert-webhook"
PROBLEMS=()
# shellcheck source=pg.sh
source "$(dirname "$0")/pg.sh"

for name in couli-prod-{api-1,stream-1,worker-1,admin-1,payout-1}; do
  health="$(docker inspect -f '{{.State.Health.Status}}' "$name" 2> /dev/null || echo missing)"
  [[ "$health" == healthy ]] || PROBLEMS+=("容器 $name 状态：$health")
done
for path in / "$DATA"; do
  used="$(df --output=pcent "$path" 2> /dev/null | tail -n 1 | tr -dc 0-9)"
  if [[ -z "$used" ]]; then PROBLEMS+=("读不到磁盘 $path"); elif [[ "$used" -ge 80 ]]; then PROBLEMS+=("磁盘 $path 已用八成以上"); fi
done
[[ "$(awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)" -ge 800 ]] || PROBLEMS+=('可用内存低于 800 MB')
[[ -n "$ROOT" ]] || nft list table inet couli_prod_iso > /dev/null 2>&1 || PROBLEMS+=('防火墙规则没有加载')

if names="$(docker ps --format '{{.Names}}' 2> /dev/null)"; then
  ! grep -Eq '^couli-(staging-|pg$|redis$)' <<< "$names" || PROBLEMS+=('测试环境在运行：正式环境运行时要停着')
else
  PROBLEMS+=('Docker 查不到容器，不能确认测试环境停着')
fi
down=()
for unit in "${MONITORING[@]}"; do
  systemctl is-active -q "$unit.service" 2> /dev/null || down+=("$unit")
done
[[ "${#down[@]}" == 0 ]] || PROBLEMS+=("监控服务没在运行：${down[*]}")
# Alerts of the monitoring, by name; INFO is for the dashboards only.
alerts="$(curl -fsS -m 5 'http://127.0.0.1:9059/api/v2/alerts?active=true&silenced=false&inhibited=false' 2> /dev/null \
  | python3 -c 'import json,sys; print(*sorted({a["labels"]["alertname"] for a in json.load(sys.stdin) if a["labels"].get("severity") != "INFO"}))' 2> /dev/null)" \
  && curl -fsS -m 5 -o /dev/null http://127.0.0.1:8428/health 2> /dev/null && curl -fsS -m 5 -o /dev/null http://127.0.0.1:8880/health 2> /dev/null \
  || PROBLEMS+=('监控停了，图表和它的告警都没有')
[[ -z "$alerts" ]] || PROBLEMS+=("监控告警：$alerts")

# Through the entries the processes use.
for entry in 10.78.42.1:5433 10.78.42.1:5434 10.78.42.2:5433; do
  pg_isready -q -t 5 -h "${entry%:*}" -p "${entry#*:}" || PROBLEMS+=("数据库入口 $entry 连不上")
done
# The password goes in through the environment so that it never shows in the process list.
[[ "$(REDISCLI_AUTH="$(sed -n 's/^requirepass //p' "$ROOT/etc/redis/redis-prod-1-6379.conf" 2> /dev/null)" timeout 5 redis-cli -h 10.78.42.1 ping 2> /dev/null)" == PONG ]] || PROBLEMS+=('Redis 连不上')
[[ "$(psql_su -At -d postgres -c 'SELECT NOT pg_is_in_recovery()' 2> /dev/null)" == t ]] || PROBLEMS+=('数据库连不上或不可写')
# Archiving is failing when the last failure is newer than the last success.
archive="$(psql_su -At -d postgres -c "SELECT coalesce(last_failed_time > coalesce(last_archived_time, '-infinity'), false) FROM pg_stat_archiver" 2> /dev/null)"
[[ "$archive" == f ]] || PROBLEMS+=('数据库日志归档失败或查不到')
last="$(as_pg pgbackrest --stanza="$STANZA" --output=json info 2> /dev/null | grep -oE '"stop":[0-9]+' | grep -oE '[0-9]+' | sort -n | tail -n 1)"
[[ -n "$last" && $(($(date +%s) - last)) -lt 93600 ]] || PROBLEMS+=('查不到备份，或超过 26 小时没有成功的备份')

# What runs is what was recorded, and the image to go back to is still there. During a release neither holds.
if [[ ! -e "$STATE/switching" && -s "$STATE/history" ]]; then
  current="$(awk 'END { print $2 }' "$STATE/history")"
  before="$(awk '$2 "" != tag "" { before = tag; tag = $2 } END { print before }' "$STATE/history")"
  for name in couli-prod-{api,stream,worker,admin,payout}-1; do
    image="$(docker inspect -f '{{.Config.Image}}' "$name" 2> /dev/null)"
    [[ -z "$image" || "$image" == "couli-prod-api:$current" ]] || PROBLEMS+=("容器 $name 跑的是 $image，发布记录是 $current")
  done
  [[ -z "$before" ]] || docker image inspect "couli-prod-api:$before" > /dev/null 2>&1 || PROBLEMS+=("上一版本 $before 的镜像不在了，不能回退")
fi
[[ -z "$(find "$STATE/switching" -mmin +20 2> /dev/null)" ]] || PROBLEMS+=('上次发布中断，正在跑的版本没有验收过：重新运行 deploy.sh')

mkdir -p "$STATE"
TEXT="$(printf '%s\n' "${PROBLEMS[@]+"${PROBLEMS[@]}"}")"
LAST="$STATE/check.last"
if [[ "$TEXT" != "$(cat "$LAST" 2> /dev/null)" || ( -n "$TEXT" && -n "$(find "$LAST" -mmin +360 2> /dev/null)" ) ]]; then
  SENT=1
  if [[ -s "$WEBHOOK" ]]; then
    body="$(printf '凑狸生产检查\n%s' "${TEXT:-已恢复正常}" | python3 -c 'import json,sys; print(json.dumps({"msgtype":"text","text":{"content":sys.stdin.read()}}))')"
    # The address goes in through stdin so that it never shows in the process list.
    REPLY_BODY="$(printf 'url = "%s"\n' "$(cat "$WEBHOOK")" | curl -fsS -m 10 -K - -H 'content-type: application/json' -d "$body" 2> /dev/null)" || SENT=0
    [[ "$REPLY_BODY" == *'"errcode":0'* ]] || SENT=0
  fi
  # A push that failed is tried again on the next run.
  [[ "$SENT" == 0 ]] || printf '%s' "$TEXT" > "$LAST"
fi
[[ -z "$TEXT" ]] && exit 0
printf '%s\n' "$TEXT" >&2
exit 1
