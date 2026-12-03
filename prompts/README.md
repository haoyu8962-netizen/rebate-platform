# prompts/

只放提示词的**版本引用**（`refs.yaml`）。提示词正文不在公开仓库（BR-AI-21、拍板第二批 TECH-02 / AI-11）：
正文在私有库 `rebate-private` 的 `prompts/<名字>/<版本>.md`。

- 加载器：`apps/api/src/modules/agent/prompt/`（B3-03t）。stream 进程启动时按 `refs.yaml`（镜像常量
  `AGENT_MAIN_PROMPT_REF`）读 `<AGENT_PROMPT_DIR>/<名字>/<版本>.md` 一次，核 sha256、UTF-8、非空与长度上限；
  任一不过，这个进程不建模型路径，照旧走无模型降级并记一条 `agent.prompt_unavailable` 告警（不记正文）。
- 换版本：私有库加新文件（旧版本留着以便回滚）→ 本仓库 PR 改 `refs.yaml` 与镜像常量 → 部署时把新文件放进只读目录。
- staging 的放法见 `infra/staging/README.md`「Agent 模型路径」一节。
