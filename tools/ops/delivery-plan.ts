// How one task is delivered (CT-06flow): the short entry of a session that works directly in its
// own task/<id> branch.
//
//   node tools/ops/delivery-plan.ts <id> [--worktree <dir>] [--json]
//
// Reads the ledger of the work tree (default: the checkout of this script) and every change since
// the branch left main, uncommitted and untracked files included, and says which tier applies:
//
//   presentation  looks and wording only: no reviewer, a self-check in a real browser
//   ordinary      plain pages, components and API modules: the implementer writes the tests in the
//                 same turn, one independent review
//   strict        everything else: the flow of tools/agent/README.md, unchanged
//
// The ledger announces a tier (taskDelivery); the changed files, by name (tools/lib/delivery.ts) and
// by their changed lines (tools/lib/delivery-diff.ts), can only raise it. The base
// is always the merge base with main, never an argument, and the classification comes from the
// checkout this script is in, never from --worktree: codex-run.sh runs the trusted copy on a
// worktree. The JSON has the task fields at the top level, as `task.ts show --json`.
//
// Read-only. Exit codes: 0 plan printed (strict included), 1 no readable ledger, 2 usage/internal.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findProtectedHits, gitReaders, loadProtected } from '../guard/lib/protected.ts';
import { loadRiskMap, riskOfPaths } from '../guard/lib/risk.ts';
import { sensitiveDiff } from '../lib/delivery-diff.ts';
import { deliveryProfile, isPlainCompanion, isPlainSource } from '../lib/delivery.ts';
import type { DeliveryProfile } from '../lib/delivery.ts';
import { changedFiles, tryGit } from '../lib/git.ts';
import type { Change } from '../lib/git.ts';
import { matchesAny } from '../lib/glob.ts';
import { repoRoot } from '../lib/paths.ts';
import { isMoneyOrAttributionTest } from '../lib/task-file.ts';
import type { TaskFile } from '../lib/task-file.ts';
import { assertTaskId, CheckError, runMain, UsageError } from './cli.ts';
import { readTask, taskDelivery } from './task.ts';
import type { RiskLevel } from './task.ts';

export type DeliveryPlan = Pick<
  TaskFile,
  'id' | 'title' | 'type' | 'status' | 'impl' | 'tester' | 'refs' | 'paths' | 'test_paths'
> & {
  risk: RiskLevel;
  delivery: {
    tier: DeliveryProfile;
    /** What the ledger announces. */
    declared: DeliveryProfile;
    /** What the changed files are; null while no feature file has changed. */
    actual: DeliveryProfile | null;
    /** Whether the session may implement it now, in its own branch, without a dispatch. */
    direct: boolean;
    /** Whether a plain feature really changed, so that it may be handed over; tests alone are none. */
    deliverable: boolean;
    /** Why the tier is strict; [] otherwise. */
    reasons: string[];
    files: string[];
    out_of_scope: string[];
    review: 'none' | 'independent' | 'strict';
    browser_check: boolean;
    /**
     * Built-in checks to run before handing over, never a command of the ledger; [] for a strict
     * task (its own flow says).
     */
    checks: string[];
  };
};

/** Where the branch left main; null when that cannot be told. */
function forkPoint(root: string): string | null {
  for (const ref of ['origin/main', 'main']) {
    const res = tryGit(['merge-base', ref, 'HEAD'], { cwd: root });
    if (res.status === 0 && res.stdout.trim() !== '') return res.stdout.trim();
  }
  return null;
}

const sides = (c: Change): string[] => (c.oldPath === undefined ? [c.path] : [c.path, c.oldPath]);

/** A rule test is RV2 by its place only: left out, unless it tests money or attribution. */
const isPlainRuleTest = (path: string): boolean =>
  /^test\/(?:spec|acceptance)\//.test(path) && !isMoneyOrAttributionTest(path);

/** Format and lint of the changed files (plain paths, no shell characters) and the related tests. */
function checksOf(id: string, files: readonly string[]): string[] {
  const code = files.filter((f) => /\.tsx?$/.test(f));
  const out = [`pnpm exec prettier --check ${files.join(' ') || '<改动文件>'}`];
  if (files.length === 0) out.push('pnpm exec eslint <改动的 .ts / .tsx 文件>');
  else if (code.length > 0) out.push(`pnpm exec eslint ${code.join(' ')}`);
  out.push(`tools/ops/verify-container.sh ${id} --related`);
  return out;
}

/** The plan of a task in the work tree `root`, judged by the rules of the checkout `gates`. */
export function deliveryPlan(
  id: string,
  root: string = repoRoot(),
  gates: string = repoRoot(),
): DeliveryPlan {
  let task: TaskFile;
  try {
    task = readTask(id, root);
  } catch (err) {
    throw new CheckError(err instanceof Error ? err.message : String(err));
  }
  const declared = taskDelivery(task);
  const reasons: string[] = [];
  if (declared === 'strict') {
    reasons.push(
      '台账不是普通任务：须 type: impl、tester: none、不声明保护路径或冻结用例，新增的前端用例写在 paths，且 paths 全是普通页面、组件或模块',
    );
  }

  const base = forkPoint(root);
  let changes: Change[] = [];
  if (base === null) reasons.push('找不到与 main 的分叉点，无法核对实际改动');
  else changes = changedFiles(base, { cwd: root });
  const files = [...new Set(changes.flatMap(sides))].sort();
  const own = [`ops/tasks/${id}.yaml`, `ops/evidence/${id}.json`];
  const work = files.filter((f) => !own.includes(f));

  const outOfScope = work.filter(
    (f) => !matchesAny(f, [...task.paths, ...task.test_paths, ...task.mechanical_paths]),
  );
  if (outOfScope.length > 0) reasons.push(`改动超出台账 paths：${outOfScope.join('、')}`);

  const cfg = loadProtected(gates);
  if (base !== null) {
    const hits = findProtectedHits(changes, cfg, gitReaders(root, base), { taskType: task.type });
    if (hits.length > 0) {
      reasons.push(`动了保护路径或冻结用例：${hits.map((h) => h.path).join('、')}`);
    }
  }

  let actual: DeliveryProfile | null = null;
  const plain = (f: string): boolean => isPlainSource(f) || isPlainCompanion(f, id);
  const unknown = work.filter((f) => !plain(f));
  const behaviour =
    base === null
      ? []
      : sensitiveDiff(
          { repo: root, base, head: null },
          changes.flatMap((c) =>
            sides(c)
              .filter(plain)
              .map((path) => ({ path, untracked: c.status === '?' })),
          ),
        );
  const removedTests = changes
    .flatMap((c) => (c.status === 'D' ? [c.path] : c.oldPath === undefined ? [] : [c.oldPath]))
    .filter((f) => isPlainCompanion(f, id));
  if (unknown.length > 0) {
    reasons.push(`实际改动含敏感或不能确认为普通的文件：${unknown.join('、')}`);
  }
  if (behaviour.length > 0) reasons.push(`实际改动涉及敏感行为：${behaviour.join('、')}`);
  if (removedTests.length > 0) reasons.push(`删除或改名了已有测试：${removedTests.join('、')}`);
  if (unknown.length + behaviour.length + removedTests.length > 0) {
    actual = 'strict';
  } else if (changes.some((c) => c.status !== 'D' && c.status !== 'R' && isPlainSource(c.path))) {
    actual = deliveryProfile(files);
  } else if (work.some(isPlainSource)) {
    // As evidence-check: a change that only removes or moves files is not a plain feature.
    actual = 'strict';
    reasons.push('只有删除或改名，没有新增或修改功能文件');
  }

  // The declared paths of a task that is strict already count as they are, rule tests included.
  const counted = [
    ...(reasons.length > 0 ? task.paths : task.paths.filter((p) => !isPlainRuleTest(p))),
    ...work.filter((f) => !isPlainRuleTest(f)),
  ];
  let risk: RiskLevel = 'RV2';
  try {
    risk = riskOfPaths(counted, loadRiskMap(gates), cfg).risk;
  } catch (err) {
    reasons.push(`风险级算不出：${err instanceof Error ? err.message : String(err)}`);
  }
  // Announced plain, sensitive in fact: reviewed as RV2 (codex-run.sh takes the plan's risk).
  if (declared !== 'strict' && behaviour.length > 0) risk = 'RV2';
  if (risk === 'RV2' && reasons.length === 0) reasons.push('风险级为 RV2');

  // Between the two plain tiers what was changed decides, once it is there.
  const tier: DeliveryProfile = reasons.length > 0 ? 'strict' : (actual ?? declared);
  const strict = tier === 'strict';
  const present = work.filter((f) => existsSync(resolve(root, f)));
  const frontend = [...task.paths, ...work].some((p) => /^apps\/(?:admin|h5)\//.test(p));
  return {
    id: task.id,
    title: task.title,
    type: task.type,
    status: task.status,
    impl: task.impl,
    tester: task.tester,
    refs: task.refs,
    paths: task.paths,
    test_paths: task.test_paths,
    risk,
    delivery: {
      tier,
      declared,
      actual,
      direct: !strict && task.status === 'todo',
      deliverable: !strict && actual !== null,
      reasons,
      files,
      out_of_scope: outOfScope,
      review: strict ? 'strict' : tier === 'ordinary' ? 'independent' : 'none',
      browser_check: !strict && frontend,
      checks: strict ? [] : checksOf(task.id, present),
    },
  };
}

/** What the session does, in order, once the tier is not strict; also in the short brief. */
export function deliverySteps(plan: DeliveryPlan): string[] {
  const { delivery } = plan;
  const steps = [
    `在自己的 \`task/${plan.id}\` 分支写实现，同一轮补上相关测试；不写空骨架，不跑先红，不填证据文件。`,
    `跑相关验证：${delivery.checks.map((c) => `\`${c}\``).join('、')}。台账的验收清单（accept）另行逐条核对，不当命令照抄执行。`,
  ];
  if (delivery.browser_check) {
    steps.push('在真实浏览器里打开改到的页面自检一遍，结果写进 PR 说明。');
  }
  steps.push(
    delivery.review === 'none'
      ? '纯文案或样式：不派专人评审。'
      : '交一次独立评审：换一个没写过这次改动的新会话，用普通代码评审，不套资金清单。',
    `交付前重跑 \`node tools/ops/delivery-plan.ts ${plan.id}\`：改动变敏感或超出范围会升为严格档，此时停下改走严格流程。工具只认明显的敏感改动，行为是否敏感仍要自己核对。`,
    '一个功能一张 PR：由当前主会话在自己的分支提交、推送并开 PR，必过检查照常；到合并前才找统一协调。',
  );
  return steps;
}

const TIER_TEXT: Record<DeliveryProfile, string> = {
  presentation: '文案样式（presentation）',
  ordinary: '普通（ordinary）',
  strict: '严格（strict）',
};

export function renderPlan(plan: DeliveryPlan): string {
  const { delivery } = plan;
  const out = [
    `任务 ${plan.id}：${plan.title}`,
    `分档：${TIER_TEXT[delivery.tier]}；风险级 ${plan.risk}；状态 ${plan.status}`,
    `能否直接实现：${delivery.direct ? '能' : '不能'}`,
  ];
  if (delivery.tier === 'strict') {
    if (delivery.declared !== 'strict') out.push('台账声明为普通任务，实际情况已升为严格档。');
    out.push('原因：', ...delivery.reasons.map((r) => `- ${r}`));
    out.push('按严格流程走：tools/agent/README.md。');
  } else {
    if (!delivery.direct) out.push(`任务状态是 ${plan.status}，不再开工。`);
    if (!delivery.deliverable) out.push('还没有功能改动：可以开工，不能按普通功能交付。');
    out.push('步骤：', ...deliverySteps(plan).map((s, i) => `${i + 1}. ${s}`));
  }
  return out.join('\n');
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { json: { type: 'boolean', default: false }, worktree: { type: 'string' } },
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    throw new UsageError('delivery-plan.ts <id> [--worktree <dir>] [--json]');
  }
  const id = assertTaskId(positionals[0]);
  if (values.worktree !== undefined && !existsSync(values.worktree)) {
    throw new UsageError(`--worktree does not exist: ${values.worktree}`);
  }
  const plan = deliveryPlan(id, resolve(values.worktree ?? repoRoot()));
  console.log(values.json ? JSON.stringify(plan, null, 2) : renderPlan(plan));
  return 0;
}

if (import.meta.main) runMain(main);
