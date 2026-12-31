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
| 限额组 | `couli.slice` | `couliprod.slice`（名字里不能有短横线，否则会变成 staging 的下级）；监控单独一组 `couliprodmon.slice` |
| 网络 | 10.78.16.0/24 | 应用 10.78.40.0/24，打款 10.78.41.0/24，数据库和 Redis 10.78.42.1，打款的数据库入口 10.78.42.2 |
| 数据库、Redis | 容器 | 直接装在主机上，由 Pigsty 管（ADR-0002） |
| 本机端口 | 3100–3102、9461–9463 | 3200–3202、9561–9563 |
| 容器账号 | uid 1000 | 应用 20001，打款 20002（主机上不要建同号账号） |
| 配置 | `/etc/couli*` | `/etc/couli-prod` |
| 数据 | staging 自己的目录 | `/data/couli-prod` |

防火墙是单独的一张表 `couli_prod_iso`，不改 staging 那张。

这两个地址只在本机存在，只有生产容器连得到：

| 从哪里 | 能连 |
| --- | --- |
| 应用网络 | 10.78.42.1 的 5433（主库）、5434（只读，单节点时也是主库）、6379（Redis） |
| 打款网络 | 只有 10.78.42.2 的 5433，连不到 Redis（BR-WDR-13） |

5433、5434 是 HAProxy，直接转到数据库，没有连接池。经过它以后数据库看到的来源是入口地址，所以打款单独一个入口：打款账号只能从 10.78.42.2 登录，其余账号只能从 10.78.42.1 登录，都要加密连接。数据库进程自己只能访问备份用的 OSS，HAProxy 和 Redis 不能访问外面。

**在这台机器上不要直接运行 Pigsty 的 `slim.yml`、`deploy.yml`、`node.yml`。** 它们会改整机设置，并覆盖 staging 正在用的 `/etc/pki/ca.crt`。只用 `pigsty/install.sh`。

## 3. 文件

| 文件 | 作用 |
| --- | --- |
| `pigsty/` | 用 Pigsty 4.5.0 装数据库、HAProxy、Redis 和它们的监控：`install.sh`、锁定的软件版本。清单在私有仓库 `ops/pigsty/prod/`，`install.sh` 只认评审过的那一份（核对校验值），改清单要同时改这里的校验值 |
| `init-node.sh` | 首次准备：建网络、数据库账号和空库，生成签名密钥，写配置文件 |
| `init-keys.sh` | 生成字段主密钥和两份密钥环，只能跑一次 |
| `preflight.sh` | 发布前检查，只读 |
| `deploy.sh` | 发布与回退 |
| `smoke.sh` | 冒烟：健康检查，并核对 `/v1/config` 的签名 |
| `backup/` | 数据库备份、恢复演练；`backup-keys.sh` 备份主密钥 |
| `firewall/` | 容器出入站规则 |
| `check.sh` | 每 2 分钟查容器、数据库、备份、磁盘、内存，可推企业微信 |
| `caddy/`、`systemd/`、`sql/` | 入口、定时任务、首次配置 |

## 4. 首次准备

在服务器上以 root 执行。先把本仓库同一版本的 `infra/prod` 放到 `/opt/couli/prod`，`db/bootstrap` 放到 `/opt/couli/bootstrap`，`db/invariants/ledger` 放到 `/opt/couli/invariants`。

1. 停掉 staging：应用和数据库两个 compose 项目都执行 `docker compose stop`，重启机器后也不会自己起来。**正式环境运行期间 staging 一直停着**（负责人 2026-12-28 定）。这台机器的内存装不下两套同时到高点；staging 开着时 `preflight.sh` 不放行，`check.sh` 会报。挂好数据盘。
2. 把 `systemd/` 里的文件放到 `/etc/systemd/system/`，`systemctl daemon-reload`，`systemctl start couliprod.slice`，`systemctl enable --now couli-prod-db-net.service`（数据库和 Redis 的地址，**必须 enable**）。
3. 数据库和 Redis：
   - 机器上不能已有别的 PostgreSQL、Patroni、etcd、HAProxy、Redis、Grafana 或 VictoriaMetrics（容器里的不算），有就先卸掉。装好 `ansible`、`python3-jmespath` 和 `python3-requests`。
   - 把 `https://repo.pigsty.cc/src/pigsty-v4.5.0.tgz` 放到 `/etc/couli-prod/pigsty/`，脚本会核对它的校验值。
   - 把私有仓库的 `ops/pigsty/prod/pigsty.yml.template` 放到同一个目录，不用改，口令由脚本生成。
   - 照 `pigsty/repo.yml.example` 写 `/etc/couli-prod/pigsty/repo.yml`（备份桶）。**加密口令另存一份离线的，丢了所有备份都打不开。**
   - 照 `firewall/firewall.env.example` 写 `/etc/couli-prod/firewall.env`。
   - `./pigsty/install.sh --production`。如果会升级或删除机器上已有的软件包，它会拒绝并列出包名，先自己决定要不要更新。最后会真的往备份桶写一段日志，桶名或密钥不对就算失败。中途失败可以改对后重跑，成功后不能再跑。
4. 防火墙：上一步装完软件包就启用了 `couli-prod-firewall.service`，之后才启动数据库和 Redis。核对：`systemctl show -p Requires docker.service patroni.service` 里都有它。以后改了规则用 `firewall/firewall.sh apply`，不要重启这个服务，那会连带重启 Docker 和数据库。主机开着 ufw 时还要放行容器到数据库和 Redis，没放行 `preflight.sh` 会报：

   ```bash
   for p in 5433 5434 6379; do ufw allow in on cprod-app to 10.78.42.1 port $p proto tcp; done; ufw allow in on cprod-pay to 10.78.42.2 port 5433 proto tcp
   ```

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
   runuser -u postgres -- /usr/pgsql/bin/psql -XqAt -h /var/run/postgresql -d couli -v h5_release=<H5 版本> -v kf_url=<客服链接> < sql/config-required.sql
   ```

   再运行同一条发布命令。
9. 入口：静态文件放 `/srv/couli/{admin,h5,s,l}-prod`；`caddy/couli-prod.caddy` 用单独一行 import 接进 Caddyfile，先 `caddy validate`，通过后平滑重载：`systemctl kill --signal=SIGUSR1 --kill-whom=main <Caddy 的服务名>`。**不要重启它：这个 Caddy 还服务别的系统，重启会一起断。** 它关了管理接口，`caddy reload` 用不了；发信号要 2.11 以上的版本，更早的版本收到会直接退出，先用 `caddy version` 核对。配置有错时重载失败，旧配置和进程照常服务，看服务日志里有没有 `successfully reloaded`。
10. 对四个定时器（防火墙刷新、周全量、日增量、检查）各执行 `systemctl enable --now`，再做一次恢复演练。第一次上线后重启一次机器，核对数据库、防火墙和定时器都还在。

## 5. 发布与回退

- 发布：`./deploy.sh <版本> --production`。顺序是检查、备份、迁移、切换、冒烟、记录。原地替换，中间有短暂中断。
- 切换或冒烟不过、中途按 Ctrl-C 或断线：自动回到上一个成功版本。首次发布没有上一版，就停掉进程。发布时整机断电或进程被强杀，`check.sh` 会报，重新运行 `deploy.sh` 会先回退再发布。
- 手动回退：同一条命令写旧版本号，会用那一版当时的编排文件和镜像。镜像发布时另存名 `couli-prod-api`，staging 重新加载同名镜像不影响。同一个版本号换了内容会被拒，要换新版本号。
- **迁移不会回退。**

## 6. 日常

- 恢复演练：`COULI_INVARIANTS=/opt/couli/invariants ./backup/restore-drill.sh [时间点]`。恢复到 `/data/couli-prod/restore-drill` 里的一次性数据库（不监听端口、不写备份桶），磁盘要有库的两倍以上空闲；跑账务不变量并比对行数，最后一行记进私有库的演练记录。
- 改数据库参数用 Patroni：`runuser -u postgres -- patronictl -c /etc/patroni/patroni.yml edit-config`，不要直接改 `postgresql.conf`。
- Redis 的设置在 `/etc/redis/redis-prod-1-6379.conf`。重新跑 Pigsty 的 `redis.yml` 会把 `appendfsync` 改回 `everysec`，已确认的写入可能丢，跑完要改回 `always` 再重启。
- 从备份恢复成正式库之前，先停掉 `payout` 和 `worker`（自动审核、入账都在 `worker` 里），并关掉 `payout.enabled` 和各平台 `credit.enabled`；这期间不要运行 `deploy.sh`，它会把五个进程都拉起来。用支付宝账单逐单核对 `PAYING`、`APPROVED`、`PENDING_REVIEW` 三类提现单，用联盟订单补齐缺的订单，账务不变量全过，才恢复进程，最后再开开关（ADR-0002 §3）。
- 看版本：`/var/lib/couli-prod/history` 是唯一的发布记录，每行“序号 版本”，最后一行是当前版本，往上第一个不同的版本就是上一版本；`releases/<序号>.yaml` 是那次发布用的编排文件。不要手改。实际运行的版本和它不一致，或上一版本的镜像不在，`check.sh` 会报。
- 清磁盘：脚本不自动删镜像。手工删时，留下当前版本、上一版本和 staging 正在用的版本；`switching` 还在就先不删，重新运行一次 `deploy.sh` 再看。
- 监控：Grafana、指标、日志都在本机，各留 15 天，只有 root 能连。看图表先开隧道 `ssh -L 3000:127.0.0.1:3000 <服务器>`，再打开 `http://127.0.0.1:3000/ui/`，用户名 `admin`，口令是 `/etc/couli-prod/pigsty/pigsty.yml` 里的 `grafana_admin_password`。
- 监控的告警由 `check.sh` 一起推到企业微信，INFO 级的只在图表里看。任何一个监控服务停了，它会报出名字。机器指标只取整机的负载、处理器、内存，和生产自己的磁盘挂载点、网卡，不采别的系统的；图表里磁盘读写和 TCP 连接那几格因此是空的。监控合计最多用 1.2 GB 内存，整机内存不够时系统最先停它。那时图表和它的告警会断，`check.sh` 自己的检查照常，并会报监控停了。
- 两条告警可能不是故障：监控刚装好的约 5 分钟里会报 `PostgresReplicationBreak`，之后自己消失；整机用到的交换内存超过 1% 满 5 分钟就报 `NodeMemSwapped`，直到降下来。`pg_exporter` 的日志里反复出现 `pg_table_bloat`、`pg_index_bloat` 不存在也不是故障：业务库没建 Pigsty 的这两个视图，图表里没有膨胀那几格。
- 防火墙加载不了时，数据库、Redis、监控和 Docker 都不会启动。改好 `firewall.env` 后重启机器；不重启就要先启动 `couli-prod-firewall`，再把 etcd、patroni、haproxy、`redis-prod-1-6379`、Docker 和十个监控服务都启动，漏了监控的 `check.sh` 会报名字。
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
| staging 和别的系统连不到生产库、打款连不到名单外地址 | 负责人 | 在对应容器里各试一次 | 同上 |
| 恢复演练通过 | 负责人 | §6 | 私有库演练记录 |
| 告警能收到 | 负责人 | 停一个容器，等 2–4 分钟 | 私有库上线清单 |

## 8. 试跑到哪一步

都在内网测试机上，不是生产。

2026-12-28 至 29，数据库、HAProxy、Redis 和监控都由 Pigsty 管，在一个带 systemd 的隔离节点里照 §4 从头走了一遍（`APP_ENV=prod`、假凭据、当前分支构建的后端镜像；三家联盟换成连不通的假地址，外部域名解析切断；OSS 用一个 S3 兼容服务代替，走 TLS 和加密）：

- 安装：备份桶不存在时报失败，建好后重跑能装完；装完已有软件包、`/etc/pki/ca.crt` 没变。
- 登录和网络：五个账号各从自己的入口能登录；走错入口、不加密、口令不对、换数据库、用超级用户都被拒。打款只连得到自己的数据库入口，连不到 Redis；别的容器和机器上的普通用户都连不到。
- Redis：清空和调试命令已禁用，没口令连不上；写入确认后立刻强杀，200 个键都在，约 6 秒自动拉起。强杀 HAProxy 也约 6 秒恢复。
- 发布：Redis 停着或缺配置时停下、发布成功、冒烟不过自动回退。
- 故障：重启数据库或 Redis 后五个进程不用重启就恢复；整机重启 43 秒后全部健康，防火墙先于数据库、HAProxy、Redis 和监控；防火墙加载不了时它们和 Docker 都不启动。
- 监控：数据库、etcd、Redis、HAProxy、备份的指标都有，75 张图表；日志只收本目录这些服务的，不收别的系统的。别的机器、容器和普通用户都连不到。平时约占 650～950 MB，故意占满 1.2 GB 时只停掉了占内存的那个，数据库没重启。停掉指标库，`check.sh` 会报。没试过存满 15 天数据，也没有真实负载。
- staging 的容器在跑时，发布前检查不放行，`check.sh` 会报。
- 恢复演练：恢复到最新通过。账务表是空的，只证明能恢复，没证明有账时不变量照样过。

2026-12-31，合并后的版本（B1-26d）在新的隔离节点上照 §4 又从头装了一遍，数据放在单独挂的盘上。一次装完，约 7 分钟；登录和端口隔离、发布与自动回退、强杀 Redis 和 HAProxy、恢复演练（账务表仍是空的）、整机重启（48 秒全部健康）和防火墙加载不了时都不启动，结果和上面一致。这次重点看按评审改的四处：

- 十个监控服务逐个停掉，`check.sh` 每次只报停的那一个。
- 停掉 Docker，发布前检查不放行，`check.sh` 会报；Docker 恢复后约 32 秒五个进程全部健康。
- 机器指标里，磁盘只有生产的数据盘，网卡只有三个生产网卡；节点上另挂的盘、别的网桥和主网卡都没有。节点的根目录是容器的叠加文件系统，采集器默认跳过，所以没看到 `/` 这一项。
- 共用的 Caddy（2.11.9，关了管理接口）按 §4 第 9 步重载：进程不变，别的系统和进行中的请求没断；配置写坏时继续用旧的。证书是本机自签的，没有向外申请。

那次发现监控账号连不上业务库，看不到各表大小，还每 10 秒记一条错误。已在 `init-node.sh` 补上连接授权。授权在那个节点上手工试过：能看到 222 张表的大小，231 张表都读不到内容。改后的脚本没有再整套重装。

2026-12-28 稍早，Redis 还是容器、应用直连 5432 时试过，这次没有重跑的：会升级已有软件包、已有同名文件时拒绝安装；安装中途被强杀后接着装完（要先按提示跑 `dpkg --configure -a`）；数据库大量写入时备份；两次演练同时启动；恢复到指定时间点；备份桶断开时告警；ufw 没放行时发布前检查会报。

2026-12-26 至 27，数据库还在容器里时试过、这次没有重跑的：

- 密钥：没备份主密钥时被拦；打款容器只看得到主密钥；主密钥换成别的就起不来；`PAYOUT_MODE=live` 时检查拒绝，绕过检查直接启动，进程也拒绝；两个初始化命令同时跑只有一个成功。
- 发布中断：冒烟中连续两次中断、强杀、记录刚写完就强杀、检查途中镜像被换、同一版本号换了内容、编排文件有改动、发布记录损坏。每次都回到上一个好版本，或在动手前拒绝。
- 强杀发布脚本后，它启动的子进程可能还占着发布锁，这时重跑会提示有另一个发布在进行。等它结束再跑。

**没有试过**：真实的 OSS、联盟、短信、生产域名证书、企业微信推送、`couliprod.slice` 限额打满、压测，以及在真正那台共用机器上安装。
