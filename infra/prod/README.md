# 生产部署（B1-26c）

生产与 staging 装在同一台机器上，各用一套（规划 `docs/changes/20261205-生产内测起单机.md` §7）。本目录只有脚本、模板和手册，不含真实地址、账号或密钥。

**所有命令只由负责人在服务器上执行；代理不连生产。**

## 1. 现在还不能部署

`preflight.sh` 会把没满足的逐条列出来，有一条就不发布。

| 缺什么 | 谁做 |
| --- | --- |
| 字段主密钥的离线加密备份（§4 第 6 步） | 负责人 |
| 淘宝、京东、拼多多、大淘客的正式密钥文件 | 负责人 |
| 备份用的 OSS 私有 bucket 和只能读写它的 RAM 用户 | 负责人（花钱） |
| 单独的数据盘，挂在 `/data/couli-prod` | 负责人（花钱）；不加要显式设 `COULI_PROD_ALLOW_SYSTEM_DISK=1` |
| 京东、拼多多、淘宝的 `config/union-endpoints/*.json` 改成 live；购买跳转放行表 | 另开任务，经真实验证后改 |
| 生产域名解析；短信签名与模板；客服链接 | 负责人 |

`payout` 只能是演练模式（`dry_run`）：和别的系统同机期间，`preflight.sh` 拒绝 `live`。拿到这台机器 root 的人能动所有东西，隔离挡不住。

**内测期不用阿里云 KMS**（负责人 2026-12-26 定，规划 `docs/changes/20261226-生产内测密钥改用服务器文件.md`）：原来放 KMS 的内容改放服务器上只有对应容器读得到的目录，由 `KMS_SECRET_DIR` 指定。打款密钥一律不放这里，程序也不从这里读；打款转真之前必须换成真正的 KMS。

## 2. 两套不重叠的地方

| | staging | 生产 |
| --- | --- | --- |
| compose 项目 | `couli-staging`、`couli-data` | `couli-prod`、`couli-prod-data` |
| 限额组 | `couli.slice` | `couliprod.slice`（名字里不能有短横线，否则会变成 staging 的下级） |
| 网络 | 10.78.16.0/24 | 应用 10.78.40.0/24，打款 10.78.41.0/24 |
| 本机端口 | 3100–3102、9461–9463 | 3200–3202、9561–9563 |
| 容器账号 | uid 1000 | 应用 20001，打款 20002（主机上不要建同号账号） |
| 配置 | `/etc/couli*` | `/etc/couli-prod` |
| 数据 | staging 自己的目录 | `/data/couli-prod` |

防火墙是单独的一张表 `couli_prod_iso`，不改 staging 那张。

## 3. 文件

| 文件 | 作用 |
| --- | --- |
| `init-node.sh` | 首次准备：生成口令、证书、签名密钥，起数据库和 Redis，写配置文件 |
| `init-keys.sh` | 生成字段主密钥和两份密钥环，只能跑一次 |
| `preflight.sh` | 发布前检查，只读 |
| `deploy.sh` | 发布与回退 |
| `smoke.sh` | 冒烟：健康检查，并核对 `/v1/config` 的签名 |
| `backup/` | 数据库备份、恢复演练；`backup-keys.sh` 备份主密钥 |
| `firewall/` | 容器出入站规则 |
| `check.sh` | 每 2 分钟查容器、备份、磁盘、内存，可推企业微信 |
| `caddy/`、`systemd/`、`data/`、`sql/` | 入口、定时任务、数据库、首次配置 |

## 4. 首次准备

在服务器上以 root 执行。先把本仓库同一版本的 `infra/prod` 放到 `/opt/couli/prod`，`db/bootstrap` 放到 `/opt/couli/bootstrap`，`db/invariants/ledger` 放到 `/opt/couli/invariants`。

1. 停掉 staging，腾出内存；挂好数据盘。
2. 防火墙：照 `firewall/firewall.env.example` 写 `/etc/couli-prod/firewall.env`。把 `systemd/` 里的文件放到 `/etc/systemd/system/`，`systemctl daemon-reload`，`systemctl start couliprod.slice`，`systemctl enable --now couli-prod-firewall.service`。**必须 enable**，否则机器重启后容器自己起来，防火墙不会。核对：`systemctl show -p Requires docker.service` 里有它。
3. 数据库镜像：在开发机按 `data/Dockerfile` 构建，`docker save` 后在服务器 `docker load`。
4. 备份：照 `backup/pgbackrest.conf.example` 写 `/etc/couli-prod/pgbackrest/pgbackrest.conf`。**加密口令另存一份离线的，丢了所有备份都打不开。**
5. 初始化：`COULI_BOOTSTRAP=/opt/couli/bootstrap ./init-node.sh --production`。
6. 密钥文件（属主照写，文件 400、目录 500）：
   - 字段主密钥和密钥环：`./init-keys.sh <版本> --production` 生成并放好（应用、打款各一份）。**只能做一次，重做会让已加密的数据打不开。**
   - 备份主密钥：`./backup/backup-keys.sh create <文件>`，按提示设口令。把文件拷离服务器，口令另存一处；再把拷出去的那份拿回来，跑 `./backup/backup-keys.sh confirm <文件>`。没确认过，`preflight.sh` 不放行。**主密钥和备份都丢了，手机号、实名、收款账号就再也解不开，数据库备份也一样。**
   - `secrets-app/union/` 下四个联盟密钥（20001），每个文件只放密钥本身：`pdd/client-secret`、`taobao/app-secret`、`jd/app-secret`、`dataoke/app-secret`；
   - `secrets-payout/`（20002）只有主密钥，别的都不放；
   - `config-sign/es256.pem`（20001）：当前那把配置签名私钥，备用的不放；它的公钥放 `config-sign.pub.pem`，必须是三端包里内置的那把。
7. 填完 `/etc/couli-prod/app.env`、`admin.env`（只给后台进程）、`payout.env` 里的空项，跑 `./preflight.sh <版本>` 直到没有问题。
8. 第一次 `./deploy.sh <版本> --production` 会在迁移后停下，提示缺客户端配置。执行一次（填真实值）：

   ```bash
   docker exec -i -u postgres couli-prod-pg psql -XqAt -U postgres -d couli -v h5_release=<H5 版本> -v kf_url=<客服链接> < sql/config-required.sql
   ```

   再运行同一条发布命令。
9. 入口：静态文件放 `/srv/couli/{admin,h5,s,l}-prod`；`caddy/couli-prod.caddy` 用单独一行 import 接进 Caddyfile，先 `caddy validate` 再重启。**这个 Caddy 还服务别的系统，重启会一起断。**
10. 对四个定时器（防火墙刷新、周全量、日增量、检查）各执行 `systemctl enable --now`，再做一次恢复演练。第一次上线后重启一次机器，核对防火墙和定时器都还在。

## 5. 发布与回退

- 发布：`./deploy.sh <版本> --production`。顺序是检查、备份、迁移、切换、冒烟、记录。原地替换，中间有短暂中断。
- 切换或冒烟不过、中途按 Ctrl-C 或断线：自动回到上一个成功版本。首次发布没有上一版，就停掉进程。发布时整机断电或进程被强杀，`check.sh` 会报，重新运行 `deploy.sh` 会先回退再发布。
- 手动回退：同一条命令写旧版本号，会用那一版当时的编排文件和镜像。镜像发布时另存名 `couli-prod-api`，staging 重新加载同名镜像不影响。同一个版本号换了内容会被拒，要换新版本号。
- **迁移不会回退。**

## 6. 日常

- 恢复演练：先停 staging，再 `COULI_INVARIANTS=/opt/couli/invariants ./backup/restore-drill.sh [时间点]`。恢复到一次性容器，跑账务不变量并比对行数，最后一行记进私有库的演练记录。
- 从备份恢复成正式库之前，先停掉 `payout` 和 `worker`（自动审核、入账都在 `worker` 里），并关掉 `payout.enabled` 和各平台 `credit.enabled`；这期间不要运行 `deploy.sh`，它会把五个进程都拉起来。用支付宝账单逐单核对 `PAYING`、`APPROVED`、`PENDING_REVIEW` 三类提现单，用联盟订单补齐缺的订单，账务不变量全过，才恢复进程，最后再开开关（ADR-0002 §3）。
- 看版本：`/var/lib/couli-prod/history` 是唯一的发布记录，每行“序号 版本”，最后一行是当前版本，往上第一个不同的版本就是上一版本；`releases/<序号>.yaml` 是那次发布用的编排文件。不要手改。实际运行的版本和它不一致，或上一版本的镜像不在，`check.sh` 会报。
- 清磁盘：脚本不自动删镜像。手工删时，留下当前版本、上一版本和 staging 正在用的版本；`switching` 还在就先不删，重新运行一次 `deploy.sh` 再看。
- 整机宕机时 `check.sh` 也停了，必须另配外部拨测。

## 7. 上线前核对

| 项 | 谁做 | 怎么核 | 证据放哪 |
| --- | --- | --- | --- |
| 真实短信能收到 | 负责人 | 用自己的手机登录一次 | 私有库上线清单 |
| 客服链接能打开 | 负责人 | App 里点一次 | 同上 |
| 协议版本 `legal.*` 与已发布的协议一致 | 负责人 | 后台配置页对照协议页 | 同上 |
| 最低版本要求没有挡住已上架的包 | 代理给值，负责人确认 | 用已上架的包打开一次 | 同上 |
| 打款容器读不到联盟密钥，应用和打款的密钥目录互不可见 | 负责人 | 在两个容器里各列一次 `/run/couli-secrets` | 同上 |
| 主密钥备份能打开 | 负责人 | `backup-keys.sh confirm` | 同上 |
| staging 连不到生产库、打款连不到名单外地址 | 负责人 | 在对应容器里各试一次 | 同上 |
| 恢复演练通过 | 负责人 | §6 | 私有库演练记录 |
| 告警能收到 | 负责人 | 停一个容器，等 2–4 分钟 | 私有库上线清单 |

## 8. 试跑到哪一步

2026-12-26 在内网测试机上跑过，不是生产：

- 用真实后端镜像，但环境改成 staging、密钥用本地文件、备份放本地目录，跑通了初始化、缺配置时停下、发布、坏版本自动回退、恢复演练。演练时账务表是空的，只证明能恢复，没证明有账时不变量照样过。
- 防火墙规则在隔离的网络环境里逐条发包核对过。
- 密钥改用服务器文件后，又用 `APP_ENV=prod` 和假凭据走了一遍：初始化、生成密钥、没备份主密钥时被拦、备份与核对、发布、9 项冒烟，五个进程都健康。为了能启动，试跑镜像把三家联盟的地址换成了连不通的假地址，并切断了外部域名解析。
- 同一次还核对了：打款容器只看得到主密钥；主密钥换成别的就起不来；`PAYOUT_MODE=live` 时发布前检查拒绝，绕过检查直接启动，进程也拒绝。
- 发布出错的情况逐个试过：冒烟不过、冒烟中途被打断、被强杀后再次运行、检查途中镜像被换、同一版本号换了内容、重发当前版本时编排文件有改动。每次都回到上一个好版本，或在动手前拒绝。两个初始化密钥的命令同时跑，只有一个成功。
- 发布记录改成一份 `history` 之后（2026-12-27）重新试过：正常升级和回到旧版本、冒烟不过、冒烟中连续两次中断、冒烟中强杀、记录刚写完就强杀、三种没有写对 `APP_ENV` 的编排文件；记录中间一行损坏、正在运行的版本丢了编排文件、切换标记写不成，这三种都在切换前停下，正在运行的容器没有重建。
- 强杀发布脚本后，它启动的子进程可能还占着发布锁，这时重跑会提示有另一个发布在进行。等它结束再跑。
- **没有试过**：真实的联盟、短信、OSS、生产域名证书、企业微信推送、`couliprod.slice` 限额、压测。
