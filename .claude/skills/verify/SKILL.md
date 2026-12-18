---
name: verify
description: 把接口、管理后台或 H5 真正跑起来，核对改动有没有生效。改了接口行为、后台页面、H5 页面或数据库之后用；只改说明、测试或工具时不用。
---

# 把项目跑起来核对

`scripts/check.sh` 只证明代码能编译、相关测试通过。这里是真的启动服务、打开页面、发请求。

先看要不要做：

- 只改了说明、注释、测试或工具：不用做，`check.sh` 通过就可以提交。
- 在负责人的 Mac 上：不用做，那里没有 Docker，照 `AGENTS.md` §2 走。
- 其余情况在云端会话里做对应的一节。环境起不来时照样提交，在 PR 说明里写明「没有真的跑起来」和原因。

云端默认是 Node 22。每次运行命令都以 `export PATH=/opt/node24/bin:$PATH;` 开头，上一次的设置留不到下一次。

## 接口（改了 `apps/api`、`packages/`、`db/` 时）

```bash
docker info > /dev/null || service docker start
pnpm install --frozen-lockfile
pnpm dev:stack                          # 数据库 54329、缓存 63790，自动建表并写入默认配置
pnpm --filter @couli/api run build      # 入口只能从编译结果启动
mkdir -p .tmp
# 没有程序会自己读 .env，读进来的变量也留不到下一条命令，所以和启动写在同一行
set -a; . ./.env.example; set +a; node apps/api/dist/main.api.js > .tmp/api.log 2>&1 & echo $! > .tmp/api.pid
curl -s --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:3100/healthz
```

看到 `"code":0` 和 `"status":"ok"` 才算起来了；没起来就看 `.tmp/api.log`，最后一行会写明原因，比如缺哪个变量、连不上数据库。后台接口换成 `main.admin.js`，端口 3102。健康检查只说明进程活着，还要对改到的接口发一次真请求，把状态码和返回内容记下来。

用完收掉：`kill $(cat .tmp/api.pid)`，再 `pnpm dev:stack:down`。

只验证某个连库测试（它自己起一次性数据库，不用上面的栈）：

```bash
pnpm --filter @couli/api run test:int src/test-db.int.test.ts
```

## 管理后台和 H5（改了 `apps/admin`、`apps/h5` 时）

靠浏览器测试看，它会用真的浏览器打开页面：

```bash
pnpm --filter @couli/spec-tests exec playwright install --with-deps --only-shell chromium
pnpm --filter @couli/spec-tests run test:browser spec/frontend/<目录>
pnpm --filter @couli/spec-tests run test:smoke      # 真实打包，逐个入口打开并截图
```

第一条要下载浏览器；云端环境没放行 `cdn.playwright.dev` 时装不上，照实说没验证，交给 CI。

单独把页面起起来能看到的很少，只适合确认能启动、控制台没有报错：

- 后台：`pnpm --filter @couli/admin exec vite --host 127.0.0.1 --port 5173 --strictPort`，停在登录页。第一个管理员只能由人在终端里建，所以代理登录不了。
- H5：`pnpm --filter @couli/h5 exec vite --mode app --host 127.0.0.1 --port 5174 --strictPort`，`--mode` 必须写。登录态要由 App 给，所以打开 `/messages` 这类地址只显示「页面暂未开放」。

## 汇报

写清真的启动了什么、发了什么请求、看到什么，哪些只跑了测试、哪些没验证。云端没有真实的联盟、短信、支付和打款密钥，这些环境里一律是假实现，不能写成「真实平台已验证」。
