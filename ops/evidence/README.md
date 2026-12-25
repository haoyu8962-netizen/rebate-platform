# ops/evidence/：证据文件

每个 PR 带一份 `ops/evidence/<任务编号>.json`，只记结论、哈希和测试编号（规划仓库 `规划/11` §3.2）。评审意见全文、blocked 根因放私有库，不放这里。

现状：本目录还没有任何证据文件，也还没有生成器；检查器已经有了。

- TODO(规划/11 §3.2): 证据文件生成器（放 `tools/ops/`） — blocked on B2-01a（10-04 试跑跑通一轮循环后定字段；字段的形状已由检查器固定，见下表）
- CI 必过检查 `evidence-check`（`tools/ci/evidence-check.ts`，`.github/workflows/evidence.yml`）：改动路径按可信副本的 `ops/risk-map.yaml` 算出 RV2 的 PR，必须带本文件且全部字段过检（例外见下面的负责人豁免）；RV0 / RV1 的 PR 直接通过（有证据文件时照样校验）。本地可跑：`node tools/ci/evidence-check.ts --pr <检出> --base <基线提交> --head <头提交> --head-ref task/<编号>`。生成器落地前，RV2 的首次合并由编排者按下表手写一份并用这条命令自检。
- 负责人豁免（负责人 2026-10-02 决定，`ops/approvals.yaml` 第 12 条）：分支不是 `task/<编号>` 的 RV2 PR（测试改动、门禁改动这类），带有效负责人批准标签 `owner-approved-<头提交前 12 位>`（由仓库所有者账号添加，判断与 `protected-paths` 检查相同，实现在 `tools/guard/lib/owner-approval.mjs`）时不要求证据文件——**前提是**没有改动资金与归属实现路径：`packages/money/src/**`、`packages/domain/src/**`、`apps/api/src/modules/{ledger,commission,settlement,payout,withdrawals,reconciliation,orders,linking,union}/**`、`db/migrations/**`（检查器里的 `MONEY_PATHS`）。改到其中任何一处，照旧必须带证据文件，标签不起作用。`task/` 分支不受影响。CI 传 `--pr-number`，检查器只在标签能改变结论时才查 GitHub。
- TODO(规划/11 §3.2): 资金路径 `run_attempt` 不大于 1（不许重跑到绿） — blocked on GitHub remote

证据文件只由脚本生成，不手写、不手改（生成器落地前的例外见上）。

## 格式（11 §3.2）

| 字段 | 含义 | 来源 |
| --- | --- | --- |
| `task` | 任务编号 | `ops/tasks/<编号>.yaml` |
| `spec_ref` | 写规则测试和实现时对应的规划版本 | 仓库根 `SPEC_REF` |
| `spec_commit` | 规则测试提交号；之后规则测试不得改动。CI 的 guard-git 也读它：核对它是头提交的祖先、基线的后代后，路径守卫从它起算，它之前的提交按规则测试作者的路径检查（`tools/README.md`「任务分支按 spec_commit 分段」，`ops/approvals.yaml` 第 14 条） | `couli-runs/state/<编号>.json` |
| `red_tests` | 规则测试先红时的测试名列表（红的原因必须是断言失败、断言型的属性反例或骨架的 `NotImplemented`） | `verify-container.sh --red` 的 `red/<n>/result.json` 的 `red_tests` |
| `runs[]` | 每一次沙箱外运行：`mode`（`container`；`host` 一律拒绝，`ci` 暂不接受）、`script`（`verify` 或 `red`）、`commit`、`tree`、`prop_seed`、`exit_code`、起止时间。2026-10-06 起（`ops/approvals.yaml` 第 21 条）完整验证看 PR 头提交上的必过 CI 检查，检查器不再要求容器 `verify` 记录；列出的容器 `verify` 记录须 `exit_code: 0` 且 `tree` 等于头提交树（不含本证据文件）；`runs` 可为空列表，先红要求见下 | `couli-runs/<编号>/{verify,red}/<n>/result.json`，由 `tools/ops/verify-container.sh` 写出，字段同名 |
| `reviews[]` | 每条评审的结论：`reviewer`（`codex`；台账 `impl: codex` 的任务另有 `claude`；Codex 不可用时由 `claude-independent` 顶替缺的那一家，第 36 条）、`engine`（产出它的引擎，必填，等于 `reviewer`）、`model`（写实际跑的型号，不限定版本：`codex` 条目任意 `gpt-…` 全名，2026-12-25 负责人决定，`ops/approvals.yaml` 第 300 条；`claude-independent` 条目任意 `claude-…` 全名，第 299 条；取自运行的 `meta.json`）、`verdict`、未关闭的 S0 / S1 数、资金清单是否齐全 | 评审输出（`tools/agent/schemas/review.schema.json`；独立 Claude 的是 `review-claude-independent.json`） |
| `handover` | 只在超限换家时有（规划/11 §2.5）：`implementer`（`codex`）、`commit`（换家实现提交）、`note`（原因）。换家时 Claude 评审条目另写 `commit`（评审对象：换家实现提交或其后、头提交的祖先），见下面的合并规则 | 编排者 |
| `trees` | 受保护代码目录的树哈希：路径 → `git rev-parse HEAD:<路径>` | git |
| `longrun` | 长跑属性测试，按实际来源三选一写 `mode`（`ci` / `local` / `required-check`，见下面「longrun 的来源」）；`tree` 必填，等于 `trees` 里某个树哈希 | 长跑运行；填证据时还没跑的由必过检查 `longrun-props` 跑 |

示意（字段名在生成器落地时以它为准）：

```json
{
  "task": "B2-01a",
  "spec_ref": "<40 位提交号>",
  "spec_commit": "<提交号>",
  "red_tests": ["money: mulDivFloor 向下取整"],
  "runs": [
    { "mode": "container", "exit_code": 0, "commit": "<提交号>", "tree": "<树哈希>", "prop_seed": 20261001 }
  ],
  "reviews": [
    { "reviewer": "codex", "engine": "codex", "model": "gpt-6.3-astra", "verdict": "pass", "open_s0_s1": 0, "checklist_complete": true }
  ],
  "trees": { "packages/money": "<树哈希>" },
  "longrun": { "mode": "required-check", "check": "longrun-props", "tree": "<树哈希>" }
}
```

longrun 的来源（CT-06zzzzzzzu，编排 D10-3924 / D10-3956 / D10-3972；可信副本有 `tools/ci/longrun-source.json` 且 `required` 为 true 时生效，没有该文件时只校 `passed` 与 `tree`，读不懂即拒）：各写法只许下列字段，多一个即拒。

- `ci`：`passed: true`、`runs`（正整数）、`job`（作业链接，`https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/<数字>/job/<数字>`）、`head`（该作业检出的 40 位提交号）、`tree`，可有 `note`；CI 不设种子，不写 `seed`。
- `local`（含测试机）：`passed: true`、`runs`、`log`（`couli-runs/` 开头的相对路径，不含 `..`、反斜杠、空白，末段不为空、不是 `.`）、`tree`，可有 `seed`（整数）、`files`、`tests`、`note`。
- `required-check`：填证据时还没跑的写这个，`check: "longrun-props"`、`tree`，可有 `note`；不写 `passed`、`runs`、`seed` 等结果。这一种检查器不要求 `passed`，由 PR 头上的必过检查 `longrun-props` 兜底：`packages`、`apps/api/src`、`test`、`specs`、`pnpm-lock.yaml` 与基线有一处不同就真跑，都相同则以 n/a 成功（CT-06zzzzzzzw）。

已知边界：检查器不联网，不核作业是否真成功、作业跑的树是否就是 `tree`；只拦没写来源与自相矛盾，不拦编造的链接。旧证据不清查（只判 PR 自己带的证据）。

`mode: ci`（指 `runs[]` 的 `mode`）：**暂不接受**（Codex 评审 CR2-06，2026-10-05）。CI 证据归档 `rebate-private/ci-evidence/<run_id>/` 还没接入，检查器核对不了运行、报告内容（实际跑了哪些测试、失败原因、跳过数）和浏览器 job 身份，所以任何 `mode: ci` 记录都报「CI 证据归档未接入，暂不接受」。接入后的口径见规划/11 §3.2（运行链接与 `run_id`、`run_attempt=1`、工作流与 job、被测提交与树哈希、报告 sha256；红测绑定 `spec_commit` 的树，绿测为头提交的祖先且只差本任务证据文件）。

红测（Codex 评审 CR2-05、CR3-03）：除了台账 `tester: none` 的任务和 `tools/guard/legacy-tasks.json` 里的旧台账，其余任务，证据必须有一条有效的容器红测记录：`script: red`、`exit_code: 0`（red-check 通过）、`tree` 等于 `spec_commit` 的树、`expected` 覆盖本任务在 `test_paths` 内新增的每个规则测试文件（基线到 `spec_commit`）、每个文件在 `red_tests` 里至少有一条；缺了就拒绝。台账读不到也拒绝。

合并规则：`runs[].mode` 为 `host` 的结果一律不接受（11 §2.3 第 7 步；宿主回退已取消），完整验证以 PR 头提交上的必过 CI 检查为准（`ops/approvals.yaml` 第 21 条，2026-10-06 起），证据文件里的容器 `verify` 记录可选；长跑结果绑定树哈希，不绑定提交号（11 §3.2）。检查器逐项核对：`task` 等于分支 `task/<编号>` 的编号；`spec_ref` 等于头提交的 `SPEC_REF`；`spec_commit` 是头提交的祖先，且此后第一类测试资产只增未改；`reviews[]` 里 `codex` 是 `pass`、`open_s0_s1` 为 0、`checklist_complete` 为 true；2026-10-09 起（`ops/approvals.yaml` 第 27 条）Claude 写的实现只由 Codex 新只读会话对抗评审，只要求实现方之外的那一家：台账 `impl: claude` 或空（Opus 实现）要求 `codex` 条目，`claude` 条目可选；台账 `impl: codex`（第 23 条，Codex 实现）要求 `claude` 条目，`codex` 条目可选；可选条目有就照样要 `pass`、`open_s0_s1` 为 0（`codex` 另要 `checklist_complete`）；台账读不到两家都要；PR 上有标题带 `(handover, Codex)` 的提交而证据没写 `handover` 时按 Codex 实现论，要求 `claude` 条目（换家例外见下段）；`trees` 里每条路径的树哈希等于 `git rev-parse <头提交>:<路径>`；`longrun.passed` 为 true 且 `longrun.tree` 是 `trees` 里的某个值。

换家（规划/11 §2.5，CR-09）：Opus 实现轮次用完、Codex 实现一次之后，Codex 不评审自己的实现，证据写 `handover`，只要求 Claude 评审通过。检查器只在这些条件都满足时接受：

- 台账（可信副本，没有才读头提交）的 `paths` 按风险图算出低于 RV2；PR 没改资金与归属实现路径（`MONEY_PATHS`）；除第一类规则测试资产、本任务台账与证据文件、`docs/**` 之外的改动也低于 RV2——RV2 不换家。
- `handover.commit` 是 `spec_commit` 之后、头提交祖先上的单亲提交，标题带 `(handover, Codex)`，至少改了一条台账 `paths` 内的文件，且只改台账 `paths` 与 `ops/tasks/<编号>.yaml`。
- 至少有一条 `claude` 条目的 `commit` 是换家实现提交或其后、头提交的祖先（spec-test 评审不算）；这样的条目全部 `pass`、`open_s0_s1` 为 0、`checklist_complete` 为 true；评审提交到头提交之间只改了本任务证据与台账文件。

任一条不满足，换家记录不算数，照旧按上面的合并规则要求评审（这时要去掉 `handover`、补齐评审）。路径守卫（guard-git）另外保证所有改动都在台账 `paths` 内。

独立 Claude（负责人 2026-10-21，`ops/approvals.yaml` 第 36 条；`tools/agent/README.md` §14）：Codex 不可用或额度不足时，无上下文的独立 Claude 子代理（`tools/agent/claude-run.sh`）写的评审记为 `"reviewer": "claude-independent", "engine": "claude-independent", "model": "<实际型号，claude-…>"`（型号不在仓库里写死，如实记录，负责人 2026-12-25，第 299 条），条件与 Codex 条目相同（`pass`、`open_s0_s1` 为 0、`checklist_complete` 为 true），顶替缺的那一家（Opus 实现时顶替 `codex`，Codex 实现时顶替 `claude`；台账读不到时两家里只能一家是顶替；换家时绑定换家提交的独立 Claude 条目算 Claude 评审）。每条评审条目（`reviews[]`，以及有 red_exempt 时的 `spec_test_review`）都要写 `engine`（等于 `reviewer`），codex / claude-independent 条目还要写各自的 `model`；不一致或缺字段都拒收——独立 Claude 的产出不得记成 `codex`。`spec_test_review` 的确认方：台账 `tester: codex` → `claude` 或 `claude-independent`；`claude` → `codex` 或 `claude-independent`；`claude-independent` → `claude` 或另一次 `claude-independent`。

`modify_existing` 的 rule_change 记录可用 `removal_check` 代替 `mutation`（CT-06zzzzzzzt，编排 D10-3873 / D10-3874，补丁 D10-3884 / D10-3899 / D10-3947；来由 B1-18lb，D10-3743：一批块只是拿掉几步断言，写不出诚实的 mutation killed）：记录写 `"removal_check": { "control": "<做了什么：本块还原成合并基原文、实现保持头提交>", "run": "<种类>/<数字>", "tree": "<40 位十六进制被测树哈希>", "result": "red" }`，含义是本块还原成合并基原文、实现保持头提交时本块为红。`mutation` 与 `removal_check` 恰有其一（都有、都缺都拒）；`control` 非空，`run` 是 `tools/ops/verify-container.sh` 的运行目录（`tests/39`、`fast-part/2` 这类，`tests/missing` 拒），`tree` 小写 40 位十六进制，`result` 只认 `"red"`，多余字段拒；带它的记录 `note` 必填非空；tighten_only / ruling_correction / flake_fix 的记录带它即拒；`br`、`before`、`after` 等其余检查照旧。检查器对定位到的块原文调 `tools/guard/lib/removal-only.ts` 判「只删整条语句」：两侧按记号切片（每个 `;` `{` `}` 处切，注释不算记号，带符号指数的数字算一个记号）；头提交的片段去掉新增的 `void <标识符>;`（恰三个记号、在语句列表里、标识符是合并基块里用过的名字）后，须是合并基片段逐记号相同、次序不变的子序列（对上的两侧片段括号嵌套深度须相同；不换序，只要存在一种保序对齐、使合并基里没对上的每段连续片段都划得成下面的整条语句即认，不限定取第一个相同的片段；找不到这样的对齐时，按从左到右贪心对齐报问题）；被删的片段须划成一条条整条语句——括号按整条配平、以 `;` 或 `}` 收尾（`);`、`;`、`else {…}`、`catch`、`finally`、`do {…}` 的 `while (…);` 跟着前面的语句走，留下它们、只删前面的不认；被删语句以 `}` 收尾时，紧跟着留下的记号只认 `}`、不是续接词的标识符，以及这个 `}` 配对的 `{` 前一记号是 `)`、try、else、finally 时的字面量、`(`、`[`、前缀运算符，`{` 一律不认），从语句开头起，所在的 `{` 前一记号须是 `)`、`=>`、try、else、do、finally（对象字面量、调用实参、数组、类体、类型里的内容都不能这样删），不带标签，不含后一记号不是 `{` 的 `do` 记号（不带花括号的 do，属性名也算），不含 return / throw / break / continue 记号（嵌套函数、模板 `${…}`、属性名里的也算）；按行登记的块，行尾注的头逐字相同、行原文去注释后记号全等。不满足即报问题、点出相关片段，这样的块须用 mutation killed。已知边界：整条删掉一条布置语句（准备数据、`await`、mock、遮蔽外层同名变量的声明等），留下的断言会在不同布置下求值——D10-3874 的理由只对「哪些语句执行」成立、对「值」不成立；`void <标识符>;` 在该名字尚未声明处会抛错、或触发全局对象上的 getter；函数表达式的 `}` 与块一样跟在 `)` 后，从 `x = function () {…}(args);`（或 `[k]`、带标签模板、`- y`）里删掉 `x = function () {…}` 时，剩下的部分单独成句——留下的记号照旧求值，只是那个函数（不含跳转）不再被调用、x 不再赋值。兜底是红对照本身、负责人标签与规则测试评审；落地评审书逐块列出被删的非断言语句，由评审方点名核对。
