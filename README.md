# rebate-platform（凑狸代码仓库）

凑狸返利 App 的后端、H5、管理后台、接口契约和数据库。三端原生 App 各有自己的仓库：`rebate-ios`、`rebate-android`、`rebate-harmony`。

产品规划和业务规则不在这里，在规划仓库 [couli](https://github.com/haoyu8962-netizen/couli)。本仓库对应它的哪个版本，写在根目录的 `SPEC_REF` 文件里（一行提交号）。

## 里面有什么

| 位置 | 内容 |
| --- | --- |
| `apps/api` | 后端：一份代码，五个进程（用户接口、流式输出、后台接口、后台任务、打款） |
| `apps/h5`、`apps/admin` | App 里打开的 H5 页面；管理后台 |
| `contracts/` | 接口、错误码、枚举，以这里为准 |
| `db/` | 数据库迁移和表结构 |
| `packages/` | 共享代码：金额、领域规则、数据库访问、契约类型等 |
| `test/` | 业务规则测试 |
| `tools/`、`ops/` | 门禁和调度脚本；任务台账、负责人批准过的事项 |
| `infra/`、`docs/` | 部署和本地环境的配置；运行手册和验收记录 |

做到哪了不写在这里，写了很快会过期，看 `ops/tasks/`。

## 常用命令

先装 Node 24（24.15 或更新的 24.x）和 pnpm 10.33.1，再运行 `pnpm install --frozen-lockfile`。要在本机提交，还要装 gitleaks 并运行 `git config core.hooksPath .githooks`，提交前会查有没有带上密钥。

| 命令 | 作用 |
| --- | --- |
| `bash scripts/check.sh` | 只查这个分支改过的部分；云端会话收工前会自动跑。负责人的 Mac 上不要跑，照 `AGENTS.md` §2 用 `tools/ops/verify-container.sh` |
| `pnpm verify:fast` | 全部静态检查和单元测试，不需要数据库 |
| `pnpm verify` | 再加真实数据库测试和浏览器测试，需要 Docker |
| `pnpm dev:stack` | 起本地数据库和缓存并建好表，需要 Docker；停止用 `pnpm dev:stack:down` |

怎么把接口、后台和 H5 真正跑起来，见 `.claude/skills/verify/SKILL.md`。

## 改动怎么进 main

所有改动都走 PR，GitHub 上六项检查全绿才能合并。合并不会自动上线。改门禁、CI 或 `.claude/` 这类文件，还要负责人的批准标签。

规则全文在 `AGENTS.md`；谁实现、谁评审、什么时候要停下来问负责人，在规划仓库的 `规划/11_开发协作与自主推进.md`。
