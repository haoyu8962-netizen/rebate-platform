import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { repoRoot } from '../lib/paths.ts';
import { listTaskIds, loadTask } from '../lib/task-file.ts';
import {
  ADVISED_BRIEF_BYTES,
  agentsFilesFor,
  briefSizeNotice,
  COMPACT_HOPS_BYTES,
  COMPACT_HOPS_NOTE,
  FAILURE_TAIL_BYTES,
  FAILURE_TAIL_LINES,
  generateBrief,
  ruleTestFiles,
  sectionSizes,
} from './brief.ts';
import type { GenerateOptions } from './brief.ts';
import { findRule } from './spec.ts';
import { isCodexFirst, loadCodexImplTasks } from '../lib/codex-impl-tasks.ts';
import { bumpAttempt, updateState } from './state.ts';
import { taskDelivery } from './task.ts';
import {
  CLI_TIMEOUT,
  fixedRisk,
  fixtureGit,
  memorySpec,
  removeDir,
  runCli,
  scratchDir,
  taskYaml,
  writeFiles,
} from './test-helpers.ts';

const RULES = [
  '| 编号 | 规则 | 状态 | 影响面 |',
  '| --- | --- | --- | --- |',
  '| BR-DEMO-01 | **演示规则**<br>金额用整数分，见 BR-DEMO-02 | 已确认 | packages/demo 影响面文字 |',
  '| BR-DEMO-02 | **被引用的规则**<br>比例用万分之一 | 默认假设 | 另一处影响面 |',
  '',
  '#### BR-DEMO-01 细则 · 演示规则',
  '',
  '- 状态：已确认',
  '- 例：1 分',
  '',
  '#### BR-DEMO-02 细则 · 被引用的规则',
  '',
  '- 状态：默认假设',
  '- 这段细则不该出现在一跳引用里',
  '',
].join('\n');
const CASES = [
  '| 编号 | 目标 | Given | When | Then |',
  '| --- | --- | --- | --- | --- |',
  '| AC-S1-01 | 演示用例 | 已登录 | 下单 | 见 BR-DEMO-01 |',
  '',
].join('\n');
const spec = memorySpec({
  '规划/08_业务规则/01_DEMO.md': RULES,
  '规划/10_首个完整流程验收用例.md': CASES,
});
const PROTECTED = JSON.stringify({
  class1_add_only: ['test/spec/**', 'packages/testing/**'],
  class2_verify_config: ['**/vitest*.config.*', 'turbo.json'],
  class3_gates: ['tools/**', '**/AGENTS.md'],
});
// D10-2404 / 2406: what every brief allows locally, and who runs the heavy checks.
const LOCAL_BLOCK =
  '```\npnpm exec prettier --check <改动文件>\npnpm exec eslint <改动的 .ts / .tsx 文件>\n```';
const ORCHESTRATOR_RUNS =
  '类型检查、lint 与测试由负责该任务的主会话在测试机上跑（`tools/ops/verify-container.sh <编号> --fast`，及 `--tests` / `--related` 轻量档）';
const LOCAL_ONLY = `本机只许对改动文件跑 \`pnpm exec prettier --check <改动文件>\` 与 \`pnpm exec eslint <改动的 .ts / .tsx 文件>\`；不跑 tsc、\`pnpm typecheck\`、\`pnpm lint\`（全量）、\`vitest\`、\`pnpm test\`、\`pnpm verify:fast\`；${ORCHESTRATOR_RUNS}。`;

let base = '';
let root = '';
let specCommit = '';
const clean = (): { ok: boolean; detail: string } => ({ ok: true, detail: '' });
const opts = (over: Partial<GenerateOptions> = {}): GenerateOptions => ({
  root,
  spec,
  risk: fixedRisk('RV2'),
  bannedTerms: clean,
  ...over,
});

beforeAll(() => {
  base = scratchDir('brief');
  root = join(base, 'repo');
  process.env.COULI_RUNS = join(base, 'runs');
  writeFiles(root, {
    'AGENTS.md': '# AGENTS.md（fixture）\n\n根规则第一行。\n',
    'packages/AGENTS.md': '# packages\n\n中间一级的规则。\n',
    'packages/demo/AGENTS.md': '# packages/demo\n\n模块规则：单一写者。\n',
    'packages/demo/src/deep/AGENTS.md': '# deep\n\n更深一级的规则。\n',
    'packages/other/AGENTS.md': '# other\n\n不相关的模块。\n',
    'packages/demo/node_modules/x/AGENTS.md': '# vendored\n',
    'tools/guard/protected-paths.json': PROTECTED,
    'ops/tasks/X1-01.yaml': taskYaml({
      title: '演示任务：金额类型',
      refs: '[BR-DEMO-01, AC-S1-01]',
      accept: "\n  - 'pnpm verify'\n  - 'pnpm --filter demo test'\n  - 'test/spec/demo/**'",
    }),
    'ops/tasks/X1-02.yaml': taskYaml({ id: 'X1-02', paths: "\n  - 'packages/**'" }),
  });
  fixtureGit(root, ['init', '-q', '-b', 'main']);
  fixtureGit(root, ['add', '-A']);
  fixtureGit(root, ['commit', '-q', '-m', 'fixture']);
  fixtureGit(root, ['checkout', '-q', '-b', 'task/X1-01']);
  writeFiles(root, {
    'test/spec/demo/money.spec.test.ts': '// red test\n',
    'packages/demo/src/index.ts': 'export {};\n',
  });
  fixtureGit(root, ['add', '-A']);
  fixtureGit(root, ['commit', '-q', '-m', 'test(spec): demo']);
  specCommit = fixtureGit(root, ['rev-parse', 'HEAD']);
});

afterAll(() => removeDir(base));

it('collects the nested AGENTS.md chain shallowest first, plus the ones below the glob, never the root', () => {
  expect(agentsFilesFor(['packages/demo/src/**'], root)).toEqual([
    'packages/AGENTS.md',
    'packages/demo/AGENTS.md',
    'packages/demo/src/deep/AGENTS.md',
  ]);
  expect(agentsFilesFor(['packages/demo/src/index.ts'], root)).toEqual([
    'packages/AGENTS.md',
    'packages/demo/AGENTS.md',
  ]);
  expect(agentsFilesFor(['docs/**', 'packages/other/**'], root)).toEqual([
    'packages/AGENTS.md',
    'packages/other/AGENTS.md',
  ]);
  // A path at the repository root only has the root file, which Codex injects by itself.
  expect(agentsFilesFor(['README.md'], root)).toEqual([]);
});

it(
  'lists the rule-test files that the spec commit added',
  () => {
    expect(ruleTestFiles(specCommit, root, ['test/spec/**', 'packages/testing/**'])).toEqual([
      'test/spec/demo/money.spec.test.ts',
    ]);
  },
  CLI_TIMEOUT,
);

it(
  'measures the rule-test files from origin/main, not from a stale local main (D10-222)',
  () => {
    const repo = join(base, 'stale-main');
    writeFiles(repo, { 'README.md': 'fixture\n' });
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'old main']);
    const oldMain = fixtureGit(repo, ['rev-parse', 'HEAD']);
    // Another task's rule test merged after this clone's local main was last moved.
    writeFiles(repo, { 'test/spec/other/merged.spec.test.ts': '// merged elsewhere\n' });
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'test(spec): other task']);
    const newMain = fixtureGit(repo, ['rev-parse', 'HEAD']);
    fixtureGit(repo, ['update-ref', 'refs/remotes/origin/main', newMain]);
    fixtureGit(repo, ['checkout', '-q', '-b', 'task/X1-03']);
    fixtureGit(repo, ['branch', '-f', 'main', oldMain]);
    writeFiles(repo, { 'test/spec/demo/own.spec.test.ts': '// red test\n' });
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'test(spec): own']);
    const spec = fixtureGit(repo, ['rev-parse', 'HEAD']);
    expect(ruleTestFiles(spec, repo, ['test/spec/**'])).toEqual([
      'test/spec/demo/own.spec.test.ts',
    ]);
    // Without the remote-tracking ref the local main is still used.
    fixtureGit(repo, ['update-ref', '-d', 'refs/remotes/origin/main']);
    expect(ruleTestFiles(spec, repo, ['test/spec/**'])).toEqual([
      'test/spec/demo/own.spec.test.ts',
      'test/spec/other/merged.spec.test.ts',
    ]);
  },
  CLI_TIMEOUT,
);

it('writes the eight sections of the template in order', () => {
  const out = generateBrief('X1-01', opts());
  expect(out).toBe(join(base, 'runs', 'X1-01', 'brief.md'));
  const text = readFileSync(out, 'utf8');
  const marks = [
    '# 任务 X1-01：演示任务：金额类型',
    '- 仓库：rebate-platform；分支：`task/X1-01`；第 1 次尝试',
    '- 规格版本：`SPEC_REF=',
    '- 风险级：RV2；实现：codex；规则测试作者：claude',
    '- 本轮阶段：impl（实现：规则测试已冻结，不改不删；类型检查、lint 与测试由负责该任务的主会话在测试机上跑）',
    '- 依赖任务：无',
    '## 1. 目标',
    '演示任务：金额类型。关联验收编号：AC-S1-01。',
    '## 2. 规则原文（来自 08，版本同 SPEC_REF）',
    '### BR-DEMO-01（状态：已确认）',
    '| BR-DEMO-01 | **演示规则**<br>金额用整数分，见 BR-DEMO-02 | 已确认 |',
    '#### BR-DEMO-01 细则 · 演示规则',
    '### AC-S1-01',
    '| AC-S1-01 | 演示用例 | 已登录 | 下单 | 见 BR-DEMO-01 |',
    '### 一跳引用',
    '| BR-DEMO-02 | **被引用的规则**<br>比例用万分之一 | 默认假设 |',
    '列名、错误码、枚举值以 `contracts/` 与 `db/schema.sql` 为准',
    '## 3. 可以改的路径',
    '- `packages/demo/src/**`',
    '## 4. 不能改的',
    '- 保护路径（落在你的允许路径之内、仍然不能动的）：`**/vitest*.config.*`、`**/AGENTS.md`',
    '- 保护路径（验收用的规则测试所在，不能改、不能删，也不要为了变绿去动它们）：`test/spec/**`',
    '- 其余保护路径都在允许路径之外，同样不能碰；完整清单见 `tools/guard/protected-paths.json`。',
    '- 已有规则测试：本任务还没有规则测试提交',
    '- `ops/`、`docs/` 下任何文件；结果只写进 JSON 输出。',
    '## 5. 必须遵守的仓库规则',
    '根 AGENTS.md 由 Codex 与 Claude Code 自动读取，这里不再内嵌；',
    '<!-- packages/AGENTS.md 全文开始 -->',
    '中间一级的规则。',
    '模块规则：单一写者。',
    '更深一级的规则。',
    '## 6. 验收命令',
    '```\npnpm verify:fast\npnpm --filter demo test\n```',
    '必须变绿的规则测试：`test/spec/demo/**`。上面的验收命令由负责该任务的主会话在测试机上跑，完整验证由负责该任务的主会话在沙箱外跑。',
    '本机只许对改动文件跑 `pnpm exec prettier --check <改动文件>` 与 `pnpm exec eslint <改动的 .ts / .tsx 文件>`；',
    '## 7. 上一轮失败输出（第 2 次起才有）',
    '（第 1 次尝试，没有上一轮。）',
    '## 8. 输出',
    '| `task_done` | 是否认为完成 |',
    '| `notes` | 需要评审方注意的地方，三句以内 |',
    'Do not commit. Do not install dependencies. Do not modify any file under `ops/` or `docs/`. 规则测试已冻结，不改不删；它们是 Codex 写的，只在容器里运行，不在宿主上跑。不在本机跑 tsc / pnpm typecheck / pnpm lint / vitest / verify:fast；不要运行需要网络、Docker、数据库或监听端口的命令。',
  ];
  const positions = marks.map((m) => text.indexOf(m));
  expect(positions.filter((p) => p < 0)).toEqual([]);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  // The 影响面 column, unrelated modules and vendored files stay out.
  expect(text).not.toContain('影响面文字');
  expect(text).not.toContain('这段细则不该出现在一跳引用里');
  expect(text).not.toContain('不相关的模块');
  expect(text).not.toContain('vendored');
  // The root AGENTS.md is auto-injected by Codex (codex-run.sh runs at the repository root).
  expect(text).not.toContain('根规则第一行。');
  expect(text).not.toContain('<!-- AGENTS.md 全文开始 -->');
  // Protected globs that neither reach into `paths` nor hold the accepted rule tests are
  // not repeated: the path guard refuses them anyway.
  expect(text).not.toContain('`turbo.json`');
  expect(text).not.toContain('`packages/testing/**`');
  expect(text.endsWith('监听端口的命令。\n')).toBe(true);
});

it(
  'adds the spec commit, the attempt number and the tail of the previous failure',
  () => {
    const log = join(base, 'verify-log.txt');
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
    lines[250] = 'fence ``` inside the log';
    writeFileSync(log, `${lines.join('\n')}\n`);
    bumpAttempt('X1-01', 'impl');
    bumpAttempt('X1-01', 'impl');
    updateState('X1-01', { state: 'doing', spec_commit: specCommit, last_error: log });

    const text = readFileSync(generateBrief('X1-01', opts()), 'utf8');
    expect(text).toContain('第 2 次尝试');
    expect(text).toContain(
      `- 已有规则测试（\`spec_commit=${specCommit}\` 之后不得改动）：\`test/spec/demo/money.spec.test.ts\``,
    );
    const section = text.slice(text.indexOf('## 7.'), text.indexOf('## 8.'));
    expect(section).toContain('\nline 101\n');
    expect(section).not.toContain('\nline 100\n');
    expect(section).toContain('\nline 300\n```');
    expect(section).toContain("fence ''' inside the log");

    // --attempt overrides the state; attempt 1 never carries a failure section.
    const first = readFileSync(generateBrief('X1-01', opts({ attempt: 1 })), 'utf8');
    expect(first).toContain('（第 1 次尝试，没有上一轮。）');
  },
  CLI_TIMEOUT,
);

it('[ops/approvals.yaml id 19] the test phase lets Codex add rule tests and skeletons only; review is read-only', () => {
  // A ledger without test_paths gets no test-phase brief (CR-06).
  expect(() => generateBrief('X1-01', opts({ phase: 'test' }))).toThrow(/没有 test_paths/);
  writeFiles(root, {
    'ops/tasks/X1-05.yaml': taskYaml({
      id: 'X1-05',
      tester: 'codex',
      impl: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      accept: "\n  - 'pnpm verify'\n  - 'test/spec/demo/**'",
    }),
  });
  const test = readFileSync(generateBrief('X1-05', opts({ phase: 'test', attempt: 1 })), 'utf8');
  const marks = [
    '- 本轮阶段：test（写规则 / 验收测试（Codex）',
    '## 3. 可以改的路径',
    '- 本任务的规则测试（台账 `test_paths`；只新增文件，已有的不改不删）：`test/spec/demo/**`',
    '- 任务路径内只放 `NotImplemented` 骨架，逐条顶层语句检查',
    '- `packages/demo/src/**`',
    '- 第一类保护路径（规则测试资产）里已有的文件：不能改、不能删；`test_paths` 以外的规则测试资产不能碰。',
    '```\npnpm exec prettier --check <改动文件>\npnpm exec eslint <改动的 .ts / .tsx 文件>\n```',
    '本轮要的是「先红」：改动文件的 prettier 与 eslint 通过；',
    '找不到模块、`TypeError`、语法错误的红不算',
    'Codex 沙箱里只做不执行测试的静态检查',
    '| `tests_passed` | 改动文件的 prettier 与 eslint 通过时填 true（类型检查与测试由负责该任务的主会话在测试机上跑，先红由它核对） |',
    '只写规则 / 验收测试与 `NotImplemented` 骨架，不写实现。只做静态检查，不运行测试，不跑 tsc / pnpm typecheck / pnpm lint 全量；不要运行需要网络、Docker、数据库或监听端口的命令。',
  ];
  const positions = marks.map((m) => test.indexOf(m));
  expect(positions.filter((p) => p < 0)).toEqual([]);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  // RO-04: Codex writing tests in its sandbox never gets the container entry or Docker.
  // Codex is told the orchestrator runs the red run; it never gets the container entry itself.
  expect(test).not.toContain('verify-container.sh X1-05 --fast');
  expect(test).toContain('负责该任务的主会话用 `tools/ops/verify-container.sh X1-05 --red`');
  // RO2-01/04: the Codex sandbox executes no test; the orchestrator runs them in a container.
  expect(test).not.toContain('```\npnpm verify:fast');
  expect(test).not.toContain('规则测试已冻结');
  expect(test).not.toContain('验收用的规则测试所在，不能改、不能删');

  const handover = readFileSync(generateBrief('X1-01', opts({ phase: 'handover' })), 'utf8');
  expect(handover).toContain('- 本轮阶段：handover（换家实现（Codex，一次）');
  expect(handover).toContain(
    '```\npnpm exec prettier --check <改动文件>\npnpm exec eslint <改动的 .ts / .tsx 文件>\n```',
  );
  expect(handover).toContain('Codex 沙箱里只做不执行测试的静态检查');
  // RO-04: verify-container.sh only appears as what the orchestrator runs on the test machine,
  // never as an entry for the agent (no trusted path, no task id to call it with).
  expect(handover.replace(ORCHESTRATOR_RUNS, '')).not.toContain('verify-container.sh');
  expect(handover).not.toContain('verify-container.sh X1-01');
  expect(
    handover
      .trimEnd()
      .endsWith(
        '规则测试已冻结，不改不删。只做静态检查，不运行测试，不跑 tsc / pnpm typecheck / pnpm lint 全量；不要运行需要网络、Docker、数据库或监听端口的命令。',
      ),
  ).toBe(true);

  const review = readFileSync(generateBrief('X1-01', opts({ phase: 'review' })), 'utf8');
  expect(review).toContain('- 本轮阶段：review（评审对照（只读）');
  expect(review).toContain('第 1 次尝试');
  expect(review.trimEnd().split('\n').at(-1)).toBe(
    '评审只读：不改任何文件，不提交，不安装依赖。不要运行需要网络、Docker、数据库或监听端口的命令。',
  );
});

it(
  'counts the attempt of the phase: Codex writing tests apart from the implementation',
  () => {
    writeFiles(root, {
      'ops/tasks/X1-04.yaml': taskYaml({ id: 'X1-04', test_paths: "\n  - 'test/spec/demo/**'" }),
    });
    bumpAttempt('X1-04', 'test');
    bumpAttempt('X1-04', 'test');
    expect(readFileSync(generateBrief('X1-04', opts({ phase: 'test' })), 'utf8')).toContain(
      '第 2 次尝试',
    );
    // Two test-writing rounds are no implementation attempt; a handover adds to the Opus ones.
    expect(readFileSync(generateBrief('X1-04', opts()), 'utf8')).toContain('第 1 次尝试');
    bumpAttempt('X1-04', 'impl');
    bumpAttempt('X1-04', 'handover');
    expect(readFileSync(generateBrief('X1-04', opts({ phase: 'impl' })), 'utf8')).toContain(
      '第 2 次尝试',
    );
    expect(runCli('brief.ts', ['X1-04', '--phase', 'deploy']).status).toBe(2);
  },
  CLI_TIMEOUT,
);

it('[legacy flow] a legacy impl: codex ledger gets the old implementation brief, no test_paths needed', () => {
  // B1-01s shape: Codex implements, Claude wrote the rule tests, no test_paths, on the list.
  writeFiles(root, {
    'ops/tasks/X1-06.yaml': taskYaml({ id: 'X1-06', impl: 'codex', tester: 'claude' }),
    'tools/guard/legacy-tasks.json': JSON.stringify({ baseline: 'fixture', tasks: ['X1-06'] }),
  });
  try {
    const impl = readFileSync(generateBrief('X1-06', opts({ attempt: 1 })), 'utf8');
    expect(impl).toContain('- 本轮阶段：impl（实现（旧分工，台账 impl: codex）');
    expect(impl).toContain('```\npnpm verify:fast\n');
    expect(impl).not.toContain('verify-container.sh');
    expect(impl.trimEnd().split('\n').at(-1)).toBe(
      'Do not commit. Do not install dependencies. Do not modify any file under `ops/` or `docs/`. 规则测试已冻结，不改不删。不要运行需要网络、Docker、数据库或监听端口的命令。',
    );
    // A test-phase brief of a legacy ledger keeps the old scope instead of refusing.
    const test = readFileSync(generateBrief('X1-06', opts({ phase: 'test', attempt: 1 })), 'utf8');
    expect(test).toContain('只新增文件，已有的不改不删）：`test/spec/**`');
  } finally {
    removeDir(join(root, 'tools', 'guard', 'legacy-tasks.json'));
  }
});

it('[D10-2406] every phase that writes code allows only prettier and eslint on the changed files locally; the orchestrator runs the rest on the test machine', () => {
  writeFiles(root, {
    'ops/tasks/X1-11.yaml': taskYaml({
      id: 'X1-11',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      accept: "\n  - 'pnpm verify'\n  - 'test/spec/demo/**'",
    }),
    'ops/tasks/X1-12.yaml': taskYaml({
      id: 'X1-12',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    'tools/guard/codex-impl-tasks.json': JSON.stringify({ approval: 23, tasks: ['X1-12'] }),
  });
  try {
    const section6 = (text: string): string =>
      text.slice(text.indexOf('## 6. 验收命令'), text.indexOf('## 7.'));
    const briefs = {
      test: readFileSync(generateBrief('X1-11', opts({ phase: 'test', attempt: 1 })), 'utf8'),
      handover: readFileSync(
        generateBrief('X1-11', opts({ phase: 'handover', attempt: 1 })),
        'utf8',
      ),
      codexFirst: readFileSync(generateBrief('X1-12', opts({ attempt: 1 })), 'utf8'),
      claudeImpl: readFileSync(generateBrief('X1-11', opts({ attempt: 1 })), 'utf8'),
    };
    expect(briefs.codexFirst).toContain('Codex 首发');
    for (const [name, text] of Object.entries(briefs)) {
      const six = section6(text);
      expect(six, name).toContain(LOCAL_ONLY);
      expect(six, name).toContain('由负责该任务的主会话在测试机上跑');
      expect(six, name).not.toContain('```\npnpm typecheck');
      expect(six, name).not.toContain('pnpm lint\n```');
      // RO-04: no container entry handed to the agent, only what the orchestrator runs.
      expect(six, name).not.toContain(
        '<couli-runs>/trusted/rebate-platform/tools/ops/verify-container.sh',
      );
      expect(six, name).not.toContain('verify-container.sh X1-11 --fast');
      expect(six, name).not.toContain('verify-container.sh X1-12 --fast');
    }
    // The Codex sandbox phases list exactly the two local checks; the Claude implementation
    // still lists the acceptance commands, run by the orchestrator.
    expect(section6(briefs.test)).toContain(LOCAL_BLOCK);
    expect(section6(briefs.handover)).toContain(LOCAL_BLOCK);
    expect(section6(briefs.codexFirst)).toContain(LOCAL_BLOCK);
    expect(section6(briefs.claudeImpl)).toContain('```\npnpm verify:fast\n');
    expect(section6(briefs.claudeImpl)).toContain('上面的验收命令由负责该任务的主会话在测试机上跑');
    expect(section6(briefs.claudeImpl)).not.toContain('Docker 不可用就停下报告');
    // Red first keeps its own explanation; only the static part changed.
    expect(section6(briefs.test)).toContain(
      '本轮要的是「先红」：改动文件的 prettier 与 eslint 通过；',
    );
    expect(section6(briefs.test)).not.toContain('类型检查与 lint 通过');
    // The implementation tail no longer names a container entry of its own.
    const implTail = briefs.claudeImpl.trimEnd().split('\n').at(-1) ?? '';
    expect(implTail).not.toContain('可信容器入口');
    expect(implTail).toContain(
      '不在本机跑 tsc / pnpm typecheck / pnpm lint / vitest / verify:fast',
    );
    expect(briefs.claudeImpl).toContain(
      '| `tests_passed` | 改动文件的 prettier 与 eslint 通过时填 true（类型检查与测试由负责该任务的主会话在测试机上跑） |',
    );
    for (const text of [briefs.test, briefs.handover, briefs.codexFirst]) {
      expect(text.trimEnd().split('\n').at(-1)).toContain(
        '只做静态检查，不运行测试，不跑 tsc / pnpm typecheck / pnpm lint 全量；',
      );
    }
  } finally {
    removeDir(join(root, 'tools', 'guard', 'codex-impl-tasks.json'));
  }
});

it('[D10-2406] the review brief carries no local-command rule; the three other phases do', () => {
  writeFiles(root, {
    'ops/tasks/X1-13.yaml': taskYaml({
      id: 'X1-13',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
  });
  for (const phase of ['test', 'impl', 'handover'] as const) {
    const text = readFileSync(generateBrief('X1-13', opts({ phase, attempt: 1 })), 'utf8');
    expect(text, phase).toContain('本机只许');
  }
  const review = readFileSync(
    generateBrief('X1-13', opts({ phase: 'review', attempt: 1 })),
    'utf8',
  );
  expect(review).not.toContain('本机只许');
});

it('[approvals 300] a brief over 24 KB is written in full; the notice names the size of each section', () => {
  const rules = `# huge\n\n${'规则'.repeat(5000)}`;
  writeFiles(root, { 'packages/huge/AGENTS.md': `${rules}\n` });
  const out = join(base, 'runs', 'X1-02', 'brief.md');
  expect(generateBrief('X1-02', opts())).toBe(out);
  const text = readFileSync(out, 'utf8');
  expect(Buffer.byteLength(text, 'utf8')).toBeGreaterThan(ADVISED_BRIEF_BYTES);
  expect(text).toContain(rules);
  expect(briefSizeNotice(text)).toMatch(
    /^notice: 任务书 \d+ 字节，超过建议的 24576 字节（24KB）；只是提示，[\s\S]*各节字节数：0\. 文件头 \d+；1\. 目标 \d+；[\s\S]*5\. 必须遵守的仓库规则 3\d{4}；[\s\S]*8\. 输出 \d+$/,
  );
  expect(ADVISED_BRIEF_BYTES).toBe(24576);
  expect(briefSizeNotice('x'.repeat(ADVISED_BRIEF_BYTES))).toBeNull();
  expect(briefSizeNotice('x'.repeat(ADVISED_BRIEF_BYTES + 1))).not.toBeNull();
  removeDir(join(root, 'packages', 'huge'));
});

it(
  '[approvals 300] the previous failure output keeps a fixed tail, however large the rest of the brief',
  () => {
    const log = join(base, 'big-log.txt');
    const lines = Array.from({ length: 300 }, (_, i) => `失败输出 ${i + 1} ${'x'.repeat(80)}`);
    writeFileSync(log, `${lines.join('\n')}\n`);
    bumpAttempt('X1-03', 'impl');
    bumpAttempt('X1-03', 'impl');
    updateState('X1-03', { state: 'doing', last_error: log });
    const sections: string[] = [];
    // About 1 KB, 19 KB and 40 KB of rules: under, near and far over the suggested size.
    for (const n of [60, 1250, 2700]) {
      const rules = `# big\n\n${'规则很长。'.repeat(n)}`;
      writeFiles(root, {
        'packages/big/AGENTS.md': `${rules}\n`,
        'ops/tasks/X1-03.yaml': taskYaml({ id: 'X1-03', paths: "\n  - 'packages/big/**'" }),
      });
      const text = readFileSync(generateBrief('X1-03', opts()), 'utf8');
      expect(text).toContain(rules);
      sections.push(text.slice(text.indexOf('## 7.'), text.indexOf('## 8.')));
    }
    const [section = ''] = sections;
    expect(new Set(sections).size).toBe(1);
    const tail = section.split('\n').filter((l) => l.startsWith('失败输出 '));
    const bytes = Buffer.byteLength(`${tail.join('\n')}\n`, 'utf8');
    expect(FAILURE_TAIL_BYTES).toBe(8 * 1024);
    expect(bytes).toBeLessThanOrEqual(FAILURE_TAIL_BYTES);
    // The room is used: no more than one log line is left unused.
    expect(bytes).toBeGreaterThan(FAILURE_TAIL_BYTES - 200);
    expect(section).toMatch(/（更早的 \d+ 行已截去）/);
    expect(section).toContain('失败输出 300 ');
    expect(section).not.toContain('失败输出 1 ');
    // Short lines: the number of lines is capped as well.
    writeFileSync(log, `${Array.from({ length: 900 }, (_, i) => `L${i + 1}`).join('\n')}\n`);
    const short = readFileSync(generateBrief('X1-03', opts()), 'utf8');
    expect(short).toContain(`\nL${900 - FAILURE_TAIL_LINES + 1}\n`);
    expect(short).not.toContain(`\nL${900 - FAILURE_TAIL_LINES}\n`);
    removeDir(join(root, 'packages', 'big'));
  },
  CLI_TIMEOUT,
);

it('measures the sections of a brief and ignores headings of embedded files', () => {
  const text = [
    '# 任务 X',
    '',
    '## 1. 目标',
    'a',
    '## 2. 规则原文',
    '## 5. 不是下一节',
    '```',
    '## 3. 围栏里的不算',
    '```',
    '<!-- AGENTS.md 全文开始 -->',
    '## 3. 内嵌文件里的不算',
    '<!-- AGENTS.md 全文结束 -->',
    '## 3. 可以改的路径',
    '',
  ].join('\n');
  const sizes = sectionSizes(text);
  expect(sizes.map((s) => s.title)).toEqual([
    '0. 文件头',
    '1. 目标',
    '2. 规则原文',
    '3. 可以改的路径',
  ]);
  expect(sizes.reduce((sum, s) => sum + s.bytes, 0)).toBe(Buffer.byteLength(text, 'utf8') + 1);
});

it('refuses a brief that hits a banned term and leaves no file behind', () => {
  const out = join(base, 'runs', 'banned.md');
  const seen: string[] = [];
  const hit = (file: string): { ok: boolean; detail: string } => {
    seen.push(readFileSync(file, 'utf8'));
    return { ok: false, detail: 'line 12: Prisma' };
  };
  expect(() => generateBrief('X1-01', opts({ out, bannedTerms: hit }))).toThrow(
    /命中禁用词[\s\S]*Prisma/,
  );
  expect(seen[0]).toContain('# 任务 X1-01');
  expect(existsSync(out)).toBe(false);
  expect(existsSync(`${out}.candidate`)).toBe(false);
});

// The cases below use the real ledger, the real guards and the planning repository at SPEC_REF.

it(
  'generates the brief of a real task, with the real rules embedded',
  () => {
    // The first open task of the ledger. Tasks leave the ledger when they are archived (规划/11
    // §2.1), so nothing here names one. Since approvals 300 the size of a brief refuses no task.
    const runs = join(base, 'real-runs');
    // A plain task gets the short brief (CT-06flow), tested below.
    const open = listTaskIds().filter((t) => {
      const task = loadTask(t);
      return task.status === 'todo' && taskDelivery(task) === 'strict';
    });
    const [id] = open.length > 0 ? open : listTaskIds();
    if (id === undefined) {
      expect(runCli('brief.ts', ['ZZ-99'], { COULI_RUNS: runs }).status).toBe(1);
      return;
    }
    const res = runCli('brief.ts', [id], { COULI_RUNS: runs });
    const task = loadTask(id);
    expect(res.stderr).toContain('任务书已生成');
    expect(res.status).toBe(0);
    const out = join(runs, id, 'brief.md');
    expect(res.stdout.trim()).toBe(out);
    const text = readFileSync(out, 'utf8');
    const large = Buffer.byteLength(text, 'utf8') > ADVISED_BRIEF_BYTES;
    expect(res.stderr.includes('notice: 任务书 ')).toBe(large);
    expect(text.startsWith(`# 任务 ${id}：${task.title}\n`)).toBe(true);
    expect(text).toContain(`；实现：${task.impl}；规则测试作者：${task.tester}\n`);
    expect(text).toMatch(/\n- 风险级：RV[012]；/);
    expect(sectionSizes(text).map((s) => s.title.slice(0, 2))).toEqual([
      '0.',
      '1.',
      '2.',
      '3.',
      '4.',
      '5.',
      '6.',
      '7.',
      '8.',
    ]);
    // Every rule is quoted from the planning repository, without the 影响面 column.
    const section2 = text.slice(text.indexOf('\n## 2. '), text.indexOf('\n## 3. '));
    for (const ref of task.refs) {
      const rule = findRule(ref);
      expect(section2).toContain(`### ${ref}`);
      expect(section2).toContain(rule.rowText.trim());
      if (rule.detailText !== '') expect(section2).toContain(rule.detailText);
    }
    expect(section2).not.toContain('| 影响面 |');
    for (const path of task.paths) expect(text).toContain(`\n- \`${path}\`\n`);
    // The root AGENTS.md is not embedded: Codex reads it by itself at the repository root.
    expect(text).toContain(
      '## 5. 必须遵守的仓库规则\n\n根 AGENTS.md 由 Codex 与 Claude Code 自动读取',
    );
    expect(text).not.toContain('<!-- AGENTS.md 全文开始 -->');
    expect(text.endsWith('监听端口的命令。\n')).toBe(true);

    // Expectations below are computed from the ledger entry, so they hold for whichever
    // task is first in the ledger (no task id or ledger content is written here).
    const ruleTests = task.accept.filter((a) => !/^(pnpm|node|npx|bash|sh)\s/.test(a));
    // A ledger moved to a Codex implementation (codex-impl-tasks.json) gets the first-implementation
    // wording, where the list is followed by the verification note in brackets instead of a full stop.
    expect(text).toContain(
      `必须变绿的规则测试：${ruleTests.length === 0 ? '无' : ruleTests.map((t) => `\`${t}\``).join('、')}${
        isCodexFirst(task, loadCodexImplTasks(repoRoot())) ? '（' : '。'
      }`,
    );
    // Every AGENTS.md on the static prefix of an allowed path is embedded in full.
    for (const path of task.paths) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i += 1) {
        const dir = parts.slice(0, i);
        if (dir.some((p) => /[*?{[]/.test(p))) break;
        const file = [...dir, 'AGENTS.md'].join('/');
        if (!existsSync(join(repoRoot(), file))) continue;
        const body = readFileSync(join(repoRoot(), file), 'utf8').trim();
        expect(text).toContain(`<!-- ${file} 全文开始 -->\n\n${body}\n\n<!-- ${file} 全文结束 -->`);
      }
    }
  },
  CLI_TIMEOUT,
);

it(
  'rejects bad usage with exit code 2 and an unknown task with exit code 1',
  () => {
    const env = { COULI_RUNS: join(base, 'real-runs') };
    expect(runCli('brief.ts', [], env).status).toBe(2);
    expect(runCli('brief.ts', ['X1-01', '--attempt', '0'], env).status).toBe(2);
    expect(runCli('brief.ts', ['ZZ-99'], env).status).toBe(1);
  },
  CLI_TIMEOUT,
);

it('a contract task quotes only the named 04 sections and lists BR refs by id and title', () => {
  const contracts = [
    '# 04 数据模型与契约',
    '',
    '## 1. 术语表',
    '',
    '不该出现的术语表。',
    '',
    '## 2. 枚举',
    '',
    '### 2.1 平台',
    '',
    '平台枚举正文。',
    '',
    '```text',
    '## 3. 代码块里的标题不算',
    '```',
    '',
    '## 3. 核心数据模型',
    '',
    '### 3.1 关系图',
    '',
    '关系图正文。',
    '',
    '### 3.2 主要表字段',
    '',
    '不该出现的表字段。',
    '',
  ].join('\n');
  const contractSpec = memorySpec({
    '规划/08_业务规则/01_DEMO.md': RULES,
    '规划/10_首个完整流程验收用例.md': CASES,
    '规划/04_数据模型与契约.md': contracts,
  });
  writeFiles(root, {
    'ops/tasks/X1-03.yaml': taskYaml({
      id: 'X1-03',
      type: 'contract',
      title: '演示契约',
      contract_sections: "['2', '3.1']",
      paths: "\n  - 'contracts/**'",
    }),
  });
  const text = readFileSync(generateBrief('X1-03', opts({ spec: contractSpec })), 'utf8');
  const marks = [
    '## 2. 契约依据（04 相关节原文；BR 只列编号与标题，版本同 SPEC_REF）',
    '- BR-DEMO-01：演示规则',
    '<!-- 04 §2 全文开始 -->',
    '## 2. 枚举',
    '平台枚举正文。',
    '## 3. 代码块里的标题不算',
    '<!-- 04 §2 全文结束 -->',
    '<!-- 04 §3.1 全文开始 -->',
    '### 3.1 关系图',
    '关系图正文。',
    '<!-- 04 §3.1 全文结束 -->',
    '## 3. 可以改的路径',
  ];
  const positions = marks.map((m) => text.indexOf(m));
  expect(positions.filter((p) => p < 0)).toEqual([]);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  // No BR text, no detail, no one-hop references, no other 04 sections.
  expect(text).not.toContain('金额用整数分');
  expect(text).not.toContain('一跳引用');
  expect(text).not.toContain('不该出现');
  expect(sectionSizes(text).map((s) => s.title)).toEqual([
    '0. 文件头',
    '1. 目标',
    '2. 契约依据（04 相关节原文；BR 只列编号与标题，版本同 SPEC_REF）',
    '3. 可以改的路径',
    '4. 不能改的',
    '5. 必须遵守的仓库规则',
    '6. 验收命令',
    '7. 上一轮失败输出（第 2 次起才有）',
    '8. 输出',
  ]);
  writeFiles(root, {
    'ops/tasks/X1-03.yaml': taskYaml({
      id: 'X1-03',
      type: 'contract',
      contract_sections: "['9']",
      paths: "\n  - 'contracts/**'",
    }),
  });
  expect(() => generateBrief('X1-03', opts({ spec: contractSpec }))).toThrow(/04 §9: not found/);
});

it('[approvals 23] a listed impl: codex, tester: claude ledger gets the Codex-first implementation brief and a Claude test brief', () => {
  writeFiles(root, {
    'ops/tasks/X1-07.yaml': taskYaml({
      id: 'X1-07',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    'tools/guard/codex-impl-tasks.json': JSON.stringify({ approval: 23, tasks: ['X1-07'] }),
  });
  try {
    const impl = readFileSync(generateBrief('X1-07', opts({ attempt: 1 })), 'utf8');
    expect(impl).toContain(
      '- 本轮阶段：impl（实现（Codex 首发，规划/11 §1.1 例外，台账 impl: codex）',
    );
    // Like a handover: static checks only in the sandbox, tests in the container or CI.
    expect(impl).toContain('Codex 沙箱里只做不执行测试的静态检查');
    // The command block holds the static checks only, no test command (GT-23a S1).
    expect(impl).toContain(
      '## 6. 验收命令\n\n```\npnpm exec prettier --check <改动文件>\npnpm exec eslint <改动的 .ts / .tsx 文件>\n```\n',
    );
    expect(impl).not.toContain('pnpm verify:fast\n');
    expect(impl).toContain(
      '| `tests_passed` | 改动文件的 prettier 与 eslint 通过时填 true（类型检查与测试由负责该任务的主会话在测试机上跑） |',
    );
    expect(impl.trimEnd().split('\n').at(-1)).toBe(
      'Do not commit. Do not install dependencies. Do not modify any file under `ops/` or `docs/`. 规则测试已冻结，不改不删。只做静态检查，不运行测试，不跑 tsc / pnpm typecheck / pnpm lint 全量；不要运行需要网络、Docker、数据库或监听端口的命令。',
    );
    const test = readFileSync(generateBrief('X1-07', opts({ phase: 'test', attempt: 1 })), 'utf8');
    expect(test).toContain('写规则 / 验收测试（Claude 子代理）');
    expect(test).toContain('只新增文件，已有的不改不删）：`test/spec/demo/**`');
    // Not listed: the default implementation brief.
    writeFiles(root, {
      'tools/guard/codex-impl-tasks.json': JSON.stringify({ approval: 23, tasks: ['X1-08'] }),
    });
    const plain = readFileSync(generateBrief('X1-07', opts({ attempt: 1 })), 'utf8');
    expect(plain).not.toContain('Codex 首发');
  } finally {
    removeDir(join(root, 'tools', 'guard', 'codex-impl-tasks.json'));
  }
});

it('[CT-06n] a task that may change contracts/openapi.yaml is told which generators to rerun', () => {
  writeFiles(root, {
    'ops/tasks/X1-09.yaml': taskYaml({
      id: 'X1-09',
      paths: "\n  - 'contracts/openapi.yaml'\n  - 'packages/contracts-ts/**'",
    }),
  });
  try {
    const text = readFileSync(generateBrief('X1-09', opts({ attempt: 1 })), 'utf8');
    const section3 = text.slice(text.indexOf('## 3. 可以改的路径'), text.indexOf('## 4. 不能改的'));
    expect(section3).toContain('- `contracts/openapi.yaml`\n- `packages/contracts-ts/**`\n\n');
    expect(section3).toContain('新增或删除操作（含 planned）后要重跑 `pnpm codegen`');
    for (const name of [
      'generate-auth-routes',
      'generate-signing-routes',
      'generate-min-version-routes',
      'generate-route-schemas',
      '`packages/contracts-ts/src/openapi.gen.ts`',
      '`apps/api/src/modules/platform/http/auth-routes.gen.ts`',
      '`apps/api/src/modules/platform/validation/signing-routes.gen.ts`',
      '`apps/api/src/modules/risk/application/min-version-routes.gen.ts`',
    ]) {
      expect(section3).toContain(name);
    }
    // A task outside the contract gets no hint.
    const plain = readFileSync(generateBrief('X1-01', opts({ attempt: 1 })), 'utf8');
    expect(plain).not.toContain('generate-auth-routes');
  } finally {
    removeDir(join(root, 'ops', 'tasks', 'X1-09.yaml'));
  }
});

// approvals 300: the one-hop references of section 2 keep their full rows up to 96 KB and are listed
// by id, title and status over it (CT-06o did so over 24 KB); the refs themselves are always in full.

/** A rule that names `hops` long rules plus one without a bold lead. */
const bigSpec = (hops: number): ReturnType<typeof memorySpec> => {
  const ids = Array.from({ length: hops }, (_, i) => `BR-BIG-${String(i + 2).padStart(2, '0')}`);
  const rows = ids.map(
    (id, i) => `| ${id} | **被引用的长规则 ${i + 2}**<br>${'长文'.repeat(150)} | 已确认 | 影响面 |`,
  );
  return memorySpec({
    '规划/08_业务规则/01_BIG.md': [
      '| 编号 | 规则 | 状态 | 影响面 |',
      '| --- | --- | --- | --- |',
      `| BR-BIG-01 | **大规则**<br>见 ${ids.join('、')}、BR-BIG-99 | 已确认 | 影响面 |`,
      ...rows,
      `| BR-BIG-99 | 没有加粗标题的规则首句写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长。第二句也照写<br>${'尾巴'.repeat(150)} | 默认假设 | 影响面 |`,
      '',
      '#### BR-BIG-01 细则 · 大规则',
      '',
      '- 状态：已确认',
      '- 大规则的细则全文',
      '',
    ].join('\n'),
    '规划/10_首个完整流程验收用例.md': CASES,
  });
};

/** Writes task `id` on packages/pad/** with an AGENTS.md of `pad` ASCII bytes after its heading. */
const padTask = (id: string, pad: number): void => {
  writeFiles(root, {
    'packages/pad/AGENTS.md': `# pad\n\n${'x'.repeat(pad)}\n`,
    [`ops/tasks/${id}.yaml`]: taskYaml({
      id,
      refs: '[BR-BIG-01]',
      refs_hash: '\n  BR-BIG-01: aaaa00000000',
      paths: "\n  - 'packages/pad/**'",
    }),
  });
};

it('[approvals 300] a brief over 24 KB quotes the refs and the one-hop references in full, on the first attempt and on a retry', () => {
  const spec2 = bigSpec(10);
  const log = join(base, 'full-hops-log.txt');
  writeFileSync(log, '失败输出 末行\n');
  try {
    padTask('X2-01', ADVISED_BRIEF_BYTES);
    updateState('X2-01', { state: 'doing', last_error: log });
    for (const attempt of [1, 2]) {
      const text = readFileSync(generateBrief('X2-01', opts({ spec: spec2, attempt })), 'utf8');
      expect(Buffer.byteLength(text, 'utf8')).toBeGreaterThan(ADVISED_BRIEF_BYTES);
      const section2 = text.slice(text.indexOf('## 2. '), text.indexOf('## 3. '));
      expect(section2).toContain('### BR-BIG-01（状态：已确认）');
      expect(section2).toContain('| BR-BIG-01 | **大规则**<br>见 BR-BIG-02、');
      expect(section2).toContain(
        '#### BR-BIG-01 细则 · 大规则\n\n- 状态：已确认\n- 大规则的细则全文',
      );
      expect(section2).toContain(
        `### 一跳引用\n\n| 编号 | 规则 | 状态 |\n| --- | --- | --- |\n| BR-BIG-02 | **被引用的长规则 2**<br>${'长文'.repeat(150)} | 已确认 |\n`,
      );
      for (let i = 2; i <= 11; i += 1) {
        expect(section2).toContain(`**被引用的长规则 ${i}**<br>${'长文'.repeat(150)} | 已确认 |`);
      }
      expect(section2).toContain(`第二句也照写<br>${'尾巴'.repeat(150)} | 默认假设 |`);
      expect(section2).not.toContain('只列标题');
      expect(section2).not.toContain('影响面');
      expect(section2).toContain('列名、错误码、枚举值以 `contracts/` 与 `db/schema.sql` 为准');
      expect(text.includes('失败输出 末行')).toBe(attempt === 2);
    }
  } finally {
    removeDir(join(root, 'packages', 'pad'));
  }
});

it(
  '[CT-06flow] a plain task gets the short brief for impl and review; a sensitive change of it gets the full one',
  () => {
    const repo = join(base, 'plain');
    const page = 'apps/h5/src/entries/app/pages/help/page.tsx';
    writeFiles(repo, {
      'README.md': 'fixture\n',
      'apps/h5/AGENTS.md': '# h5\n\n嵌套规则正文。\n',
      'tools/guard/protected-paths.json': PROTECTED,
    });
    fixtureGit(repo, ['init', '-q', '-b', 'main']);
    fixtureGit(repo, ['add', '-A']);
    fixtureGit(repo, ['commit', '-q', '-m', 'fixture']);
    fixtureGit(repo, ['checkout', '-q', '-b', 'task/X1-20']);
    // The ledger is on the task branch only.
    writeFiles(repo, {
      'ops/tasks/X1-20.yaml': taskYaml({
        id: 'X1-20',
        title: '帮助页加一条说明',
        impl: 'codex',
        tester: 'none',
        paths: "\n  - 'apps/h5/src/entries/app/pages/help/**'",
      }),
      [page]: 'export const page = 1;\n',
    });
    const brief = (phase: 'impl' | 'review'): string =>
      readFileSync(generateBrief('X1-20', opts({ root: repo, phase })), 'utf8');

    const impl = brief('impl');
    expect(impl).toContain('- 本轮阶段：impl（直接交付');
    expect(impl).toContain('| BR-DEMO-01 | **演示规则**<br>金额用整数分，见 BR-DEMO-02 | 已确认 |');
    expect(impl).toContain('一跳引用（只列标题）：BR-DEMO-02 被引用的规则。');
    expect(impl).toContain('动手前先读：`apps/h5/AGENTS.md`。');
    expect(impl).not.toContain('嵌套规则正文');
    expect(impl).toContain('交一次独立评审');
    expect(impl).toContain(`pnpm exec eslint ${page}`);
    // The new task is checked in its own work tree, by the trusted scripts.
    expect(impl).toContain(` X1-20 --worktree '${repo}' --related`);
    expect(impl).not.toContain('NotImplemented');
    expect(impl).not.toContain('blocked_reason');

    const review = brief('review');
    expect(review).toContain('- 本轮阶段：review（评审对照（只读）');
    expect(review).toContain(`- \`${page}\``);
    expect(review).not.toContain('## 4. 步骤');

    writeFiles(repo, { 'apps/h5/src/entries/app/pages/wallet/page.tsx': 'export {};\n' });
    expect(brief('impl')).toContain('## 8. 输出');
  },
  CLI_TIMEOUT,
);

it('[approvals 300] over 96 KB, the failure output not counted, the one-hop references are listed by title and the notice names them; still over, it is written all the same', () => {
  const spec2 = bigSpec(10);
  const log = join(base, 'compact-hops-log.txt');
  writeFileSync(log, `${'失败输出 '.padEnd(300, 'x')}\n`.repeat(100));
  const hopIds = [...Array.from({ length: 10 }, (_, i) => i + 2), 99].map(
    (n) => `BR-BIG-${String(n).padStart(2, '0')}`,
  );
  const make = (pad: number, attempt = 1): { text: string; notices: string[]; bytes: number } => {
    padTask('X2-02', pad);
    const notices: string[] = [];
    const notify = (n: string): void => void notices.push(n);
    const text = readFileSync(
      generateBrief('X2-02', opts({ spec: spec2, attempt, notify })),
      'utf8',
    );
    return { text, notices, bytes: Buffer.byteLength(text, 'utf8') };
  };
  const refsInFull = (text: string): void => {
    expect(text).toContain('| BR-BIG-01 | **大规则**<br>见 BR-BIG-02、');
    expect(text).toContain('#### BR-BIG-01 细则 · 大规则\n\n- 状态：已确认\n- 大规则的细则全文');
  };
  const compactTable = `### 一跳引用\n\n${COMPACT_HOPS_NOTE}\n\n| 编号 | 标题 | 状态 |\n| --- | --- | --- |\n| BR-BIG-02 | 被引用的长规则 2 | 已确认 |\n`;
  try {
    updateState('X2-02', { state: 'doing', last_error: log });
    expect(COMPACT_HOPS_BYTES).toBe(98304);
    const frame = make(1).bytes - 1;
    // Exactly 96 KB: everything in full.
    const fits = make(COMPACT_HOPS_BYTES - frame);
    expect(fits.bytes).toBe(COMPACT_HOPS_BYTES);
    refsInFull(fits.text);
    for (let i = 2; i <= 11; i += 1) {
      expect(fits.text).toContain(`**被引用的长规则 ${i}**<br>${'长文'.repeat(150)} | 已确认 |`);
    }
    expect(fits.text).not.toContain(COMPACT_HOPS_NOTE);
    expect(fits.notices).toHaveLength(1);
    expect(fits.notices[0]).not.toContain('一跳引用只列了标题');
    // A retry with 8 KB of failure output on top: still in full.
    const retry = make(COMPACT_HOPS_BYTES - frame - 100, 2);
    expect(retry.bytes).toBeGreaterThan(COMPACT_HOPS_BYTES + 7000);
    expect(retry.text).not.toContain(COMPACT_HOPS_NOTE);
    // One byte over: titles only; the notice, one line, says why and names every one of them.
    const over = make(COMPACT_HOPS_BYTES - frame + 1);
    expect(over.bytes).toBeLessThan(COMPACT_HOPS_BYTES);
    refsInFull(over.text);
    expect(over.text).toContain(compactTable);
    expect(over.text).toMatch(/\| BR-BIG-99 \| 没有加粗标题的规则首句[^|]{29}… \| 默认假设 \|/);
    expect(over.text).not.toContain('长文');
    expect(over.notices).toHaveLength(1);
    expect(over.notices[0]).toMatch(/^notice: [^\n]*$/);
    expect(over.notices[0]).toContain(
      `因为超过 98304 字节（96KB，不含上一轮失败输出），一跳引用只列了标题：${hopIds.join('、')}；`,
    );
    // Over 96 KB even so: written, with the same notice.
    const huge = make(2 * COMPACT_HOPS_BYTES);
    expect(huge.bytes).toBeGreaterThan(2 * COMPACT_HOPS_BYTES);
    refsInFull(huge.text);
    expect(huge.text).toContain(compactTable);
    expect(huge.notices[0]).toContain(`一跳引用只列了标题：${hopIds.join('、')}；`);
  } finally {
    removeDir(join(root, 'packages', 'pad'));
  }
});
