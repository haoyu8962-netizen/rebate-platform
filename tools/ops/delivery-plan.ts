// How one task is delivered (CT-06flow): the short entry of a session that works directly in its
// own task/<id> branch.
//
//   node tools/ops/delivery-plan.ts <id> [--worktree <dir>] [--json]
//
// Reads the ledger of the work tree (default: the checkout of this script) and every change since
// the branch left main, uncommitted and untracked files included, and says which tier applies:
//
//   presentation  looks and wording only (in a .ts file: literal values only, isLooksOnly): no
//                 reviewer, a self-check in a real browser; or plain documents alone
//                 (isPlainDocumentation): a self-check of format, links and content only
//   ordinary      plain pages, components and API modules: the implementer writes the tests in the
//                 same turn, one independent review
//   strict        everything else: the flow of tools/agent/README.md, unchanged
//
// The ledger announces a tier (taskDelivery); the changed files, by name (tools/lib/delivery.ts) and
// by their changed lines (tools/lib/delivery-diff.ts), can only raise it. The base
// is always the merge base with main, never an argument, and the classification comes from the
// trusted root (tools/lib/paths.ts trustedRoot), never from the work tree: started from any other
// checkout, this script hands over to the one of the trusted root, and without a trusted root (a
// task worktree on its own) it refuses. The JSON has the task fields at the top level, as
// `task.ts show --json`.
//
// The ledger of the work tree cannot lower what main already agreed: the task's ledger at the fork
// point and on main as it is now (archive included) count as well. When either is strict or cannot
// be read, the task is strict; another implementer than main's, or a task main has closed, is not
// implemented directly. A task main does not have yet is judged by its own ledger alone.
//
// A branch that only adds the ledger of a new task registers it (`registration`): that may be
// self-checked and handed in, but it is no feature, and the tier of the task stays what it is.
//
// The commands it prints check the work tree it looked at: format and lint run inside that one,
// verify-container.sh and the next plan from the trusted root, always with its --worktree.
//
// Read-only. Exit codes: 0 plan printed (strict included), 1 no readable ledger, 2 usage/internal.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findProtectedHits, gitReaders, loadProtected } from '../guard/lib/protected.ts';
import { loadRiskMap, riskOfPaths } from '../guard/lib/risk.ts';
import { isLooksOnly, sensitiveDiff } from '../lib/delivery-diff.ts';
import {
  deliveryProfile,
  isMixedPath,
  isPlainCompanion,
  isPlainDocumentation,
  isPlainSource,
  isUncollectedTest,
} from '../lib/delivery.ts';
import type { DeliveryProfile } from '../lib/delivery.ts';
import { changedFiles, listTree, showFile, tryGit } from '../lib/git.ts';
import type { Change } from '../lib/git.ts';
import { matchesAny } from '../lib/glob.ts';
import { repoRoot, trustedRoot } from '../lib/paths.ts';
import { isMoneyOrAttributionTest, parseTaskFile } from '../lib/task-file.ts';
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
    /**
     * Whether a plain feature or document really changed, so that it may be handed over; tests or a
     * ledger alone are none.
     */
    deliverable: boolean;
    /** Plain documents only: no container, browser or reviewer. */
    documents: boolean;
    /**
     * The branch only adds the ledger of this new task: the checks of that ledger; null otherwise.
     * Whatever the tier, which is the one of the task still to be implemented.
     */
    registration: { checks: string[] } | null;
    /** Why the tier is strict; [] otherwise. */
    reasons: string[];
    files: string[];
    out_of_scope: string[];
    review: 'none' | 'independent' | 'strict';
    browser_check: boolean;
    /**
     * Built-in checks to run before handing over, never a command of the ledger; [] for a strict
     * task (its own flow says) and for documents without a changed ledger (read by eye).
     */
    checks: string[];
    /** The status of the task on main, else at the fork point; null when neither has it readable. */
    main_status: TaskFile['status'] | null;
    /** The command that plans this same work tree again, whatever the tier. */
    recheck: string;
    /** The guide of the strict flow, in the checkout of the rules. */
    strict_guide: string;
  };
};

const SCRIPT = 'tools/ops/delivery-plan.ts';

/** Where the branch left main, and the main it left; null when that cannot be told. */
function forkPoint(root: string): { base: string; main: string } | null {
  for (const main of ['origin/main', 'main']) {
    const res = tryGit(['merge-base', main, 'HEAD'], { cwd: root });
    if (res.status === 0 && res.stdout.trim() !== '') return { base: res.stdout.trim(), main };
  }
  return null;
}

/**
 * What main agreed for the task, at the fork point first and as it is now last; an archived ledger
 * counts too. `errors` says why one that exists, or the tree it would be in, cannot be read.
 */
function agreedLedgers(
  id: string,
  root: string,
  revisions: readonly string[],
): { ledgers: TaskFile[]; errors: string[] } {
  const ledgers: TaskFile[] = [];
  const errors: string[] = [];
  for (const rev of revisions) {
    try {
      const paths = listTree(root, rev, 'ops/tasks').filter(
        (p) =>
          p === `ops/tasks/${id}.yaml` ||
          (p.startsWith('ops/tasks/archive/') && p.endsWith(`/${id}.yaml`)),
      );
      for (const path of paths) ledgers.push(parseTaskFile(showFile(root, rev, path), path));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { ledgers, errors: [...new Set(errors)] };
}

/** The strict declarations of an agreed ledger, to be restored. */
function strictTerms(agreed: TaskFile): string {
  const terms = [`type: ${agreed.type}`, `tester: ${agreed.tester}`];
  for (const key of ['paths', 'test_paths', 'mechanical_paths', 'protected_paths'] as const) {
    if (agreed[key].length > 0) terms.push(`${key}: ${agreed[key].join('、')}`);
  }
  if (agreed.modify_existing.length > 0) terms.push('modify_existing');
  if (agreed.owner_approval !== null) terms.push(`owner_approval: ${agreed.owner_approval}`);
  return terms.join('；');
}

/** One word for a POSIX shell, whatever the path holds. */
const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

const sides = (c: Change): string[] => (c.oldPath === undefined ? [c.path] : [c.path, c.oldPath]);

/** A rule test is RV2 by its place only: left out, unless it tests money or attribution. */
const isPlainRuleTest = (path: string): boolean =>
  /^test\/(?:spec|acceptance)\//.test(path) && !isMoneyOrAttributionTest(path);

/** A path as a shell word, quoted only when it needs to be. */
const shellPath = (path: string): string => (/^[\w./@-]+$/.test(path) ? path : shellQuote(path));

/** The work tree that is checked and the trusted root, absolute; the same one: relative commands. */
type Trees = { root: string; gates: string };

/** Commands run inside the work tree, each in a subshell: the next one starts where it did. */
const inTree = (commands: readonly string[], { root, gates }: Trees): string[] =>
  commands.map((c) => (samePath(root, gates) ? c : `(cd ${shellQuote(root)} && ${c})`));

/** A script of the trusted root on the work tree, which is always named. */
const trustedCommand = (script: string, id: string, { root, gates }: Trees): string =>
  `${samePath(root, gates) ? script : shellQuote(join(gates, script))} ${id} --worktree ${shellQuote(root)}`;

/** Files Prettier has a parser for (it fails on .png and .svg); Markdown is in .prettierignore. */
const FORMATTED = /\.(?:tsx?|css|json|ya?ml)$/;

/** Format and lint of the changed files and the related tests. */
export function checksOf(id: string, files: readonly string[], trees: Trees): string[] {
  const formatted = files.filter((f) => FORMATTED.test(f)).map(shellPath);
  const code = files.filter((f) => /\.tsx?$/.test(f)).map(shellPath);
  const local: string[] = [];
  if (files.length === 0) {
    local.push('pnpm exec prettier --check <改动文件>');
    local.push('pnpm exec eslint <改动的 .ts / .tsx 文件>');
  }
  if (formatted.length > 0) local.push(`pnpm exec prettier --check ${formatted.join(' ')}`);
  if (code.length > 0) local.push(`pnpm exec eslint ${code.join(' ')}`);
  const verify = `${trustedCommand('tools/ops/verify-container.sh', id, trees)} --related`;
  return [...inTree(local, trees), verify];
}

/** The checks of the task's own ledger; task.ts reads the ledgers of the checkout it is in. */
const ledgerChecks = (id: string, trees: Trees): string[] =>
  inTree(
    [`pnpm exec prettier --check ops/tasks/${id}.yaml`, `node tools/ops/task.ts check ${id}`],
    trees,
  );

/** The plan of a task in the work tree `root`, judged by the rules of the trusted root `gates`. */
export function deliveryPlan(
  id: string,
  root: string = repoRoot(),
  gates: string = trustedRoot(),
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

  const trunk = forkPoint(root);
  const base = trunk?.base ?? null;
  const agreed = agreedLedgers(id, root, trunk === null ? [] : [trunk.base, trunk.main]);
  const agreedStrict = agreed.ledgers.filter((l) => taskDelivery(l) === 'strict');
  /** What main says now, or said at the fork point when it no longer has the ledger. */
  const onMain = agreed.ledgers.at(-1) ?? null;
  if (agreed.errors.length > 0) {
    reasons.push(`主干上的台账读不出，无法确认原有约定：${agreed.errors.join('；')}`);
  }
  const lowered = agreedStrict.filter(
    (l) => declared !== 'strict' || (l.tester !== 'none' && task.tester === 'none'),
  );
  for (const terms of new Set(lowered.map(strictTerms))) {
    reasons.push(`主干已约定按严格档做，本分支的台账不能自行降低，请恢复原声明（${terms}）`);
  }
  if (onMain !== null && onMain.impl !== task.impl) {
    reasons.push(
      `主干约定的实现人是 ${onMain.impl}，本分支改成了 ${task.impl}：改派须先经批准并写进主干台账`,
    );
  }
  const closedOnMain = onMain !== null && onMain.status !== 'todo';
  if (closedOnMain && task.status === 'todo') {
    reasons.push(`任务在主干已是 ${onMain.status}，本分支仍写 todo：不能接着实现，请另登记新任务`);
  }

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
  // Documents are plain only by themselves, with the ledger and evidence of this task.
  const documentsOnly = work.length > 0 && work.every(isPlainDocumentation);
  const isContent = (f: string): boolean => documentsOnly || isPlainSource(f);
  const plain = (f: string): boolean =>
    isPlainSource(f) || isPlainCompanion(f, id) || (documentsOnly && isPlainDocumentation(f));
  const unknown = work.filter((f) => !plain(f));
  const plainFiles = changes.flatMap((c) =>
    sides(c)
      .filter(plain)
      .map((path) => ({ path, untracked: c.status === '?' })),
  );
  const behaviour =
    base === null ? [] : sensitiveDiff({ repo: root, base, head: null }, plainFiles);
  const removedTests = changes
    .flatMap((c) => (c.status === 'D' ? [c.path] : c.oldPath === undefined ? [] : [c.oldPath]))
    .filter((f) => isPlainCompanion(f, id));
  if (unknown.length > 0) {
    reasons.push(`实际改动含敏感或不能确认为普通的文件：${unknown.join('、')}`);
  }
  const uncollected = work.filter((f) => isUncollectedTest(f) && existsSync(resolve(root, f)));
  const besideSource = uncollected.filter((f) => f.startsWith('apps/'));
  const ruleTests = uncollected.filter((f) => !f.startsWith('apps/'));
  if (ruleTests.length > 0) {
    reasons.push(
      `前端规则测试文件名不会被运行，请改名为 *.test.ts 或 *.browser.test.tsx：${ruleTests.join('、')}`,
    );
  }
  if (besideSource.length > 0) {
    reasons.push(
      `前端源码旁的 *.int.test.ts、*.spec.ts、*.spec.tsx 不会被运行，请改名为普通的 *.test.ts 或 *.test.tsx：${besideSource.join('、')}`,
    );
  }
  if (behaviour.length > 0) reasons.push(`实际改动涉及敏感行为：${behaviour.join('、')}`);
  if (removedTests.length > 0) reasons.push(`删除或改名了已有测试：${removedTests.join('、')}`);
  if (unknown.length + behaviour.length + removedTests.length > 0) {
    actual = 'strict';
  } else if (
    changes.some(
      (c) => c.status !== 'D' && c.status !== 'R' && !own.includes(c.path) && isContent(c.path),
    )
  ) {
    actual = deliveryProfile(files);
    // Code changed in a theme or a dictionary is reviewed like any other code.
    if (
      actual === 'presentation' &&
      (base === null || !isLooksOnly({ repo: root, base, head: null }, plainFiles))
    ) {
      actual = 'ordinary';
    }
  } else if (work.some(isContent)) {
    // As evidence-check: a change that only removes or moves files is not a plain feature.
    actual = 'strict';
    reasons.push(`只有删除或改名，没有新增或修改${documentsOnly ? '说明' : '功能'}文件`);
  }

  // The declared paths of a task that is strict already count as they are, rule tests included.
  const counted = [
    ...(reasons.length > 0 ? task.paths : task.paths.filter((p) => !isPlainRuleTest(p))),
    ...work.filter((f) => !isPlainRuleTest(f)),
    // Narrower paths on the branch do not lower the risk main agreed.
    ...agreedStrict.flatMap((l) => l.paths),
  ];
  // A mixed file is RV1 while nothing is against the task: its change, once there, was proven to be
  // display only (sensitiveDiff). With any reason it counts by its path.
  const byPath = reasons.length > 0 ? counted : counted.filter((p) => !isMixedPath(p));
  let risk: RiskLevel = 'RV2';
  try {
    // Read even when only mixed files are left: an unreadable map makes any task strict.
    const riskMap = loadRiskMap(gates);
    risk =
      byPath.length === 0 && counted.length > 0 ? 'RV1' : riskOfPaths(byPath, riskMap, cfg).risk;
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
  const trees: Trees = { root: resolve(root), gates: resolve(gates) };
  const documents =
    !strict && (work.length > 0 ? documentsOnly : task.paths.some((p) => p.startsWith('docs/')));
  const ledger = `ops/tasks/${id}.yaml`;
  const ledgerChanged = files.includes(ledger);
  // New means that main has none, not even one that cannot be read.
  const registers =
    ledgerChanged &&
    files.length === 1 &&
    task.status === 'todo' &&
    behaviour.length === 0 &&
    agreed.ledgers.length === 0 &&
    agreed.errors.length === 0;
  const plainChecks = (): string[] => {
    if (!documents) return checksOf(task.id, present, trees);
    return ledgerChanged ? ledgerChecks(task.id, trees) : [];
  };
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
      direct: !strict && task.status === 'todo' && !closedOnMain,
      deliverable: !strict && actual !== null && !closedOnMain,
      documents,
      registration: registers ? { checks: ledgerChecks(task.id, trees) } : null,
      reasons,
      files,
      out_of_scope: outOfScope,
      review: strict ? 'strict' : tier === 'ordinary' ? 'independent' : 'none',
      browser_check: !strict && frontend,
      checks: strict ? [] : plainChecks(),
      main_status: onMain?.status ?? null,
      recheck: `node ${trustedCommand(SCRIPT, task.id, trees)}`,
      strict_guide: samePath(root, gates)
        ? 'tools/agent/README.md'
        : join(trees.gates, 'tools/agent/README.md'),
    },
  };
}

const commandList = (commands: readonly string[]): string =>
  commands.map((c) => `\`${c}\``).join('、');

/** The steps of a change of plain documents: read by eye, nothing to run but the ledger's checks. */
function documentSteps({ id, delivery }: DeliveryPlan): string[] {
  const changed = delivery.files.filter((f) => f.startsWith('docs/')).map(shellPath);
  const names = changed.length === 0 ? '' : `（${changed.map((f) => `\`${f}\``).join('、')}）`;
  const steps = [
    `在自己的 \`task/${id}\` 分支改说明文件；不写测试，不填证据文件。`,
    `自检改到的说明${names}：格式（标题、列表、表格、代码块）正常，链接能打开，内容与现行规则一致、没有写进敏感信息。台账的验收清单（accept）另行逐条核对，不当命令照抄执行。`,
  ];
  if (delivery.checks.length > 0) {
    steps.push(`台账有改动，另跑：${commandList(delivery.checks)}。`);
  }
  steps.push(
    '不跑容器，不用浏览器自检，不派专人评审。',
    `交付前重跑 \`${delivery.recheck}\`：混入代码、别的任务或敏感说明会升为严格档，此时停下改走严格流程。`,
    '由当前主会话在自己的分支提交、推送并开 PR；能否合并由实际检查决定。',
  );
  return steps;
}

/** What the session does, in order, once the tier is not strict; also in the short brief. */
export function deliverySteps(plan: DeliveryPlan): string[] {
  const { delivery } = plan;
  if (delivery.documents) return documentSteps(plan);
  const steps = [
    `在自己的 \`task/${plan.id}\` 分支写实现，同一轮补上相关测试；不写空骨架，不跑先红，不填证据文件。`,
    `跑相关验证：${commandList(delivery.checks)}。台账的验收清单（accept）另行逐条核对，不当命令照抄执行。`,
  ];
  if (delivery.browser_check) {
    steps.push('在真实浏览器里打开改到的页面自检一遍，结果写进 PR 说明。');
  }
  steps.push(
    delivery.review === 'none'
      ? '纯文案或样式：不派专人评审。'
      : '交一次独立评审：换一个没写过这次改动的新会话，用普通代码评审，不套资金清单。',
    `交付前重跑 \`${delivery.recheck}\`：改动变敏感或超出范围会升为严格档，此时停下改走严格流程。工具只认明显的敏感改动，行为是否敏感仍要自己核对。`,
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
  const closed = delivery.main_status === 'done' || delivery.main_status === 'void';
  if (delivery.registration !== null) {
    out.push(
      '本次只新增了任务台账（登记）：',
      `- 登记可自检：${commandList(delivery.registration.checks)}。`,
      '- 登记可以直接送检，也可以与实现放在同一张 PR；能否合并由实际检查决定。',
      '- 功能未完成，不可交付：登记不算实现，台账保持 todo。',
      '- 以下是实施本任务的流程，不因登记而改变，业务确认与批准要求照旧。',
    );
  }
  if (delivery.tier === 'strict') {
    if (delivery.declared !== 'strict') out.push('台账声明为普通任务，实际情况已升为严格档。');
    out.push('原因：', ...delivery.reasons.map((r) => `- ${r}`));
    if (closed) {
      out.push(`任务在主干已是 ${delivery.main_status}，不再开工。`);
    } else {
      out.push(`按严格流程走：${delivery.strict_guide}。`);
      out.push(`台账或改动调整后重新判断：\`${delivery.recheck}\``);
    }
  } else if (closed) {
    out.push(`任务在主干已是 ${delivery.main_status}，不再开工，也不能再按本任务交付。`);
  } else {
    if (!delivery.direct) out.push(`任务状态是 ${plan.status}，不再开工。`);
    if (!delivery.deliverable) {
      out.push(
        delivery.documents
          ? '还没有说明文件的改动：可以开工，不能交付。'
          : '还没有功能改动：可以开工，不能按普通功能交付。',
      );
    }
    out.push('步骤：', ...deliverySteps(plan).map((s, i) => `${i + 1}. ${s}`));
  }
  return out.join('\n');
}

/** The trusted root; without one, how to run the script of the main checkout instead. */
function gatesFor(id: string, root: string): string {
  try {
    return trustedRoot();
  } catch (err) {
    throw new UsageError(
      `${err instanceof Error ? err.message : String(err)}\n` +
        `任务工作树不能自己判断分档，请改用主干检出里的脚本：node <主干检出>/${SCRIPT} ${id} --worktree ${shellQuote(root)}`,
    );
  }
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
  const root = resolve(values.worktree ?? repoRoot());
  const gates = gatesFor(id, root);
  const trusted = join(gates, SCRIPT);
  if (!samePath(trusted, fileURLToPath(import.meta.url))) {
    if (!existsSync(trusted)) {
      throw new UsageError(`可信副本里没有 ${SCRIPT}，请先把它同步到最新主干：${gates}`);
    }
    const args = [trusted, id, '--worktree', root, ...(values.json ? ['--json'] : [])];
    return spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 2;
  }
  const plan = deliveryPlan(id, root, gates);
  console.log(values.json ? JSON.stringify(plan, null, 2) : renderPlan(plan));
  return 0;
}

if (import.meta.main) runMain(main);
