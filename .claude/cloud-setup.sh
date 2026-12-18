#!/bin/bash
# Setup script for the cloud environment of this repository (claude.ai/code > environment >
# Setup script). It runs as root, before Claude starts. The copy saved on claude.ai is the one
# that runs, so paste this file there again after changing it. Never put a key in it: everyone
# who can use the environment can read the script.
set -eo pipefail

# The Node and pnpm versions the repository asks for. Cloud machines start with Node 22.
if ! /opt/node24/bin/node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a === 24 && b >= 15 ? 0 : 1)'; then
  mkdir -p /opt/node24
  curl -fsSL https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.gz | tar -xz -C /opt/node24 --strip-components=1
fi
export PATH="/opt/node24/bin:$PATH"
npm install --global --silent pnpm@10.33.1

# The planning repository. Set COULI_SPEC_REPO=/opt/couli in the environment variables.
[ -d /opt/couli ] || git clone --quiet https://github.com/haoyu8962-netizen/couli.git /opt/couli ||
  echo "No copy of the planning repository. Claude reads it from GitHub instead."

# What differs in the cloud. AGENTS.md describes the owner's Mac, where an orchestrator commits,
# pushes and installs. A cloud session works alone.
mkdir -p ~/.claude
cat > ~/.claude/CLAUDE.md << 'EOF'
# 云端会话的不同之处

`AGENTS.md` 写的是负责人 Mac 上的分工：编排会话负责提交、推送和安装。你在云端是一个人干活，下面几条替代它的对应部分，其余照旧。

- 要用 node 或 pnpm 的命令，每一条都以 `export PATH=/opt/node24/bin:$PATH;` 开头：上一条命令里的 `export` 留不到下一条，而默认的 Node 22 跑不了这个仓库。`check.sh` 自己会处理。
- 可以自己装依赖、提交，并把自己的分支推上去。分支用 `task/<任务编号>`：只有这样 CI 才会核对有没有改到任务范围以外的文件。`ops/tasks/` 里没有这个编号的登记就停下说明，不要自己编号。
- 类型检查和测试直接在这里跑。收工前运行 `bash scripts/check.sh`，不过就改到过；判断是检查本身有问题时，停下说明，不绕开。
- 规划仓库在 `/opt/couli`（不是 `../couli`）。开工先 `git -C /opt/couli fetch -q origin main`，再按 `SPEC_REF` 读原文；目录不在就用 `curl` 读 `https://raw.githubusercontent.com/haoyu8962-netizen/couli/<SPEC_REF 的值>/<路径>`。没有 `couli-runs`，要写的记录放进 PR 说明。
- 开 PR 用 `gh api repos/haoyu8962-netizen/rebate-platform/pulls`；`gh pr` 在云端用不了。
- 不合并 PR，不加 `owner-approved` 标签，不改 `ops/`。在 GitHub 上你用的是负责人的身份，所以这三件事没有别的关口拦你，只能由负责人做。
- PR 说明用中文写清：改了什么、真的跑过什么、哪些没验证，以及 `check.sh` 有没有提示要负责人加标签。
EOF
