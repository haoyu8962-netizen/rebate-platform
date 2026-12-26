# 生产部署（B1-26c）

生产与 staging 装在同一台机器上，各用一套（规划 `docs/changes/20261205-生产内测起单机.md` §7）。本目录只有脚本、模板和手册，不含真实地址、账号或密钥。

**所有命令只由负责人在服务器上执行；代理不连生产。**

## 1. 现在还不能部署

`preflight.sh` 会把没满足的逐条列出来，有一条就不发布。

| 缺什么 | 谁做 |
| --- | --- |
| 阿里云 KMS：主密钥、`couli/prod/...` 凭据、两个 RAM 用户（应用一个、打款一个） | 负责人（花钱） |
| 备份用的 OSS 私有 bucket 和只能读写它的 RAM 用户 | 负责人（花钱） |
| 单独的数据盘，挂在 `/data/couli-prod` | 负责人（花钱）；不加要显式设 `COULI_PROD_ALLOW_SYSTEM_DISK=1` |
| 京东、拼多多、淘宝的 `config/union-endpoints/*.json` 改成 live；购买跳转放行表 | 另开任务，经真实验证后改 |
| 生产域名解析；短信签名与模板；客服链接 | 负责人 |

`payout` 只能是演练模式（`dry_run`）：和别的系统同机期间，`preflight.sh` 拒绝 `live`。拿到这台机器 root 的人能动所有东西，隔离挡不住。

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
| `preflight.sh` | 发布前检查，只读 |
| `deploy.sh` | 发布与回退 |
| `smoke.sh` | 冒烟：健康检查，并核对 `/v1/config` 的签名 |
| `backup/` | 备份、恢复演练 |
| `firewall/` | 容器出入站规则 |
| `check.sh` | 每 2 分钟查容器、备份、磁盘、内存，可推企业微信 |
| `caddy/`、`systemd/`、`data/`、`sql/` | 入口、定时任务、数据库、首次配置 |

## 4. 首次准备

在服务器上以 root 执行。先把本仓库同一版本的 `infra/prod` 放到 `/opt/couli/prod`，`db/bootstrap` 放到 `/opt/couli/bootstrap`，`db/invariants/ledger` 放到 `/opt/couli/invariants`。

1. 停掉 staging，腾出内存；挂好数据盘。
2. 防火墙：照 `firewall/firewall.env.example` 写 `/etc/couli-prod/firewall.env`。把 `systemd/` 里的文件放到 `/etc/systemd/system/`，`systemctl daemon-reload`，启动 `couliprod.slice` 和 `couli-prod-firewall.service`。
3. 数据库镜像：在开发机按 `data/Dockerfile` 构建，`docker save` 后在服务器 `docker load`。
4. 备份：照 `backup/pgbackrest.conf.example` 写 `/etc/couli-prod/pgbackrest/pgbackrest.conf`。**加密口令另存一份离线的，丢了所有备份都打不开。**
5. 初始化：`COULI_BOOTSTRAP=/opt/couli/bootstrap ./init-node.sh --production`。
6. 密钥文件（属主照写，文件 400、目录 500）：
   - `kms-app/access-key.json`（20001）、`kms-payout/access-key.json`（20002）：两个不同的 RAM 用户，格式 `{"access_key_id": "...", "access_key_secret": "..."}`；
   - `config-sign/es256.pem`（20001）：当前那把配置签名私钥，备用的不放；它的公钥放 `config-sign.pub.pem`，必须是三端包里内置的那把；
   - `keys/` 的两个 keyring：用后端镜像跑 `apps/api/scripts/keyring-init-kms.ts` 各生成一次（20001），同一份再放进 `keys-payout/`（20002）。**生成后不能重做，否则已加密的数据打不开。**
7. 填完 `/etc/couli-prod/app.env`、`payout.env` 里的空项，跑 `./preflight.sh <版本>` 直到没有问题。
8. 第一次 `./deploy.sh <版本> --production` 会在迁移后停下，提示缺客户端配置。执行一次（填真实值）：

   ```bash
   docker exec -i -u postgres couli-prod-pg psql -XqAt -U postgres -d couli -v h5_release=<H5 版本> -v kf_url=<客服链接> < sql/config-required.sql
   ```

   再运行同一条发布命令。
9. 入口：静态文件放 `/srv/couli/{admin,h5,s,l}-prod`；`caddy/couli-prod.caddy` 用单独一行 import 接进 Caddyfile，先 `caddy validate` 再重启。**这个 Caddy 还服务别的系统，重启会一起断。**
10. 启动四个定时器（防火墙刷新、周全量、日增量、检查），再做一次恢复演练。

## 5. 发布与回退

- 发布：`./deploy.sh <版本> --production`。顺序是检查、备份、迁移、切换、冒烟、记录。原地替换，中间有短暂中断。
- 切换或冒烟不过：自动回到上一个成功版本。首次发布没有上一版，就停掉进程。
- 手动回退：同一条命令写旧版本号，会用那一版当时的编排文件。
- **迁移不会回退。**

## 6. 日常

- 恢复演练：先停 staging，再 `COULI_INVARIANTS=/opt/couli/invariants ./backup/restore-drill.sh [时间点]`。恢复到一次性容器，跑账务不变量并比对行数，最后一行记进私有库的演练记录。
- 从备份恢复成正式库之前，先保持 `payout` 关闭，对完支付宝账单再开（ADR-0002 §3）。
- 清磁盘：镜像和 staging 共用 `couli-api` 这个名字，脚本不自动删。手工删时，先看 `/var/lib/couli-prod/current`、`previous` 和 staging 正在用的版本。
- 整机宕机时 `check.sh` 也停了，必须另配外部拨测。

## 7. 上线前核对

| 项 | 谁做 | 怎么核 | 证据放哪 |
| --- | --- | --- | --- |
| 真实短信能收到 | 负责人 | 用自己的手机登录一次 | 私有库上线清单 |
| 客服链接能打开 | 负责人 | App 里点一次 | 同上 |
| 协议版本 `legal.*` 与已发布的协议一致 | 负责人 | 后台配置页对照协议页 | 同上 |
| 最低版本要求没有挡住已上架的包 | 代理给值，负责人确认 | 用已上架的包打开一次 | 同上 |
| 应用的 KMS 凭据取不到打款密钥 | 负责人 | 用应用那份凭据取打款凭据，应被拒绝 | 同上 |
| staging 连不到生产库、打款连不到名单外地址 | 负责人 | 在对应容器里各试一次 | 同上 |
| 恢复演练通过 | 负责人 | §6 | 私有库演练记录 |
| 告警能收到 | 负责人 | 停一个容器，等 2–4 分钟 | 私有库上线清单 |

## 8. 试跑到哪一步

2026-12-26 在内网测试机上跑过，不是生产：

- 用真实后端镜像，但环境改成 staging、密钥用本地文件、备份放本地目录，跑通了初始化、缺配置时停下、发布、坏版本自动回退、恢复演练。演练时账务表是空的，只证明能恢复，没证明有账时不变量照样过。
- 防火墙规则在隔离的网络环境里逐条发包核对过。
- 用 `APP_ENV=prod` 和假凭据启动过五个进程：配置检查都通过；api、stream、worker、admin 停在联盟接口不是 live，payout 停在字段密钥（要真实 KMS）。
- **没有试过**：真实 KMS、OSS、`APP_ENV=prod` 下完整启动、生产域名证书、企业微信推送、`couliprod.slice` 限额、压测。
