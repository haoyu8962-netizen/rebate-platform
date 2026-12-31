import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it } from 'vitest';
import {
  MAPPING,
  MAPPING_MONEY,
  MAPPING_NEXT,
  MAPPING_TEST,
  MAPPING_TEXT,
  ORDERS,
  ORDERS_MONEY,
  ORDERS_NEXT,
  ORDERS_TEXT,
  UNION,
} from '../lib/mixed.test-kit.ts';
import { repoRoot } from '../lib/paths.ts';
import { checksOf, deliveryPlan, renderPlan } from './delivery-plan.ts';
import type { DeliveryPlan } from './delivery-plan.ts';
import {
  CLI_TIMEOUT,
  fixtureGit,
  removeDir,
  runCli,
  scratchDir,
  taskYaml,
  writeFiles,
} from './test-helpers.ts';

const ID = 'X1-01';
const HELP = 'apps/h5/src/entries/app/pages/help';
const HELP_TEST = 'test/spec/frontend/h5-help/page.test.ts';
const THEME = 'apps/admin/src/theme.ts';
const dirs: string[] = [];
let root = '';

const ledger = (fields: Record<string, string> = {}): string =>
  taskYaml({
    impl: 'codex',
    tester: 'none',
    paths: `\n  - '${HELP}/**'\n  - 'test/spec/frontend/h5-help/**'`,
    ...fields,
  });

/** A repository with a plain page and a frozen test on main; the ledger is on the branch only. */
function fixture(name: string): void {
  root = scratchDir(name);
  dirs.push(root);
  writeFiles(root, {
    [`${HELP}/page.tsx`]: 'export const page = 1;\n',
    [`${HELP}/page.css`]: '.page { color: red; }\n',
    [`${HELP}/page.test.tsx`]: '// unit test\n',
    'test/spec/frontend/h5-help/frozen.test.ts': '// frozen\n',
    [THEME]: "export const theme = { colorPrimary: '#f00' };\n",
  });
  fixtureGit(root, ['init', '-q', '-b', 'main']);
  fixtureGit(root, ['add', '-A']);
  fixtureGit(root, ['commit', '-q', '-m', 'fixture']);
  fixtureGit(root, ['checkout', '-q', '-b', `task/${ID}`]);
  writeFiles(root, { [`ops/tasks/${ID}.yaml`]: ledger() });
}

beforeEach(() => fixture('delivery-plan'));

afterAll(() => {
  for (const dir of dirs) removeDir(dir);
});

/** Judged by this checkout, whatever trusted copy the machine has. */
const plan = (): DeliveryPlan => deliveryPlan(ID, root, repoRoot());

/**
 * Commits files to main; the task branch, which has no commit of its own, follows with `forked` and
 * otherwise stays behind. The ledger of the work tree is dropped: write it afterwards.
 */
function onMain(files: Record<string, string>, forked: boolean): void {
  removeDir(`${root}/ops/tasks/${ID}.yaml`);
  fixtureGit(root, ['checkout', '-q', 'main']);
  writeFiles(root, files);
  fixtureGit(root, ['add', '-A']);
  fixtureGit(root, ['commit', '-q', '-m', 'main moves']);
  fixtureGit(root, ['checkout', '-q', `task/${ID}`]);
  if (forked) fixtureGit(root, ['merge', '-q', '--ff-only', 'main']);
}

const LEDGER = `ops/tasks/${ID}.yaml`;
const branchLedger = (fields: Record<string, string> = {}): void =>
  writeFiles(root, { [LEDGER]: ledger(fields) });
const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
const inTree = (command: string): string => `(cd ${quoted(root)} && ${command})`;
const verifyCommand = (): string =>
  `${quoted(join(repoRoot(), 'tools/ops/verify-container.sh'))} ${ID} --worktree ${quoted(root)} --related`;
const recheckCommand = (): string =>
  `node ${quoted(join(repoRoot(), 'tools/ops/delivery-plan.ts'))} ${ID} --worktree ${quoted(root)}`;

it(
  '[CT-06flow] a plain task is implemented directly from the ledger of its own branch, whichever model implements it',
  () => {
    expect(plan()).toMatchObject({
      id: ID,
      risk: 'RV1',
      delivery: { tier: 'ordinary', declared: 'ordinary', actual: null, direct: true, reasons: [] },
    });
    // The feature, a new rule test beside it and the evidence stay plain.
    writeFiles(root, {
      [`${HELP}/page.tsx`]: 'export const page = 2;\n',
      [HELP_TEST]: '// new\n',
      [`ops/evidence/${ID}.json`]: '{}\n',
    });
    const now = plan();
    expect(now.risk).toBe('RV1');
    expect(now.delivery).toMatchObject({
      tier: 'ordinary',
      actual: 'ordinary',
      direct: true,
      review: 'independent',
      browser_check: true,
      out_of_scope: [],
    });
    expect(now.delivery.checks).toContain(verifyCommand());
    writeFiles(root, { [`ops/tasks/${ID}.yaml`]: ledger({ impl: 'claude' }) });
    expect(plan().delivery.direct).toBe(true);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] writing only the test first does not raise the tier',
  () => {
    writeFiles(root, { [HELP_TEST]: '// new\n' });
    const now = plan();
    expect(now.delivery).toMatchObject({ tier: 'ordinary', actual: null, direct: true });
    // It may start, but tests alone are no feature to hand over.
    expect(now.delivery.deliverable).toBe(false);
    expect(renderPlan(now)).toContain('不能按普通功能交付');
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    expect(plan().delivery.deliverable).toBe(true);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] commands of the ledger are never handed out; the session commits, pushes and opens the PR itself',
  () => {
    writeFiles(root, {
      [`ops/tasks/${ID}.yaml`]: ledger({ accept: "\n  - 'node evil.js'\n  - 'pnpm verify'" }),
      [`${HELP}/page.tsx`]: 'export const page = 2;\n',
    });
    const now = plan();
    expect(now.delivery.checks).toEqual([
      inTree(`pnpm exec prettier --check ${HELP}/page.tsx`),
      inTree(`pnpm exec eslint ${HELP}/page.tsx`),
      verifyCommand(),
    ]);
    const text = renderPlan(now);
    expect(text).not.toContain('evil.js');
    expect(text).toContain('由当前主会话在自己的分支提交、推送并开 PR');
    expect(text).not.toContain('由编排提交');
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] sensitive behaviour in an announced plain task is RV2, also without a rule test',
  () => {
    writeFiles(root, {
      [`ops/tasks/${ID}.yaml`]: ledger({ paths: `\n  - '${HELP}/**'` }),
      [`${HELP}/page.tsx`]: 'export const page = canWithdraw;\n',
    });
    expect(plan()).toMatchObject({
      risk: 'RV2',
      delivery: { tier: 'strict', declared: 'ordinary', actual: 'strict', deliverable: false },
    });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a comment that names orders and amounts stays plain',
  () => {
    writeFiles(root, {
      [`${HELP}/page.tsx`]: '// 订单金额由服务端给出\nexport const page = 2;\n',
    });
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', reasons: [] });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a change of looks only needs no reviewer but a browser self-check',
  () => {
    writeFiles(root, { [`${HELP}/page.css`]: '.page { color: blue; }\n' });
    const now = plan();
    expect(now.delivery).toMatchObject({
      tier: 'presentation',
      review: 'none',
      browser_check: true,
    });
    expect(renderPlan(now)).toContain('不派专人评审');
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] another colour in the theme needs no reviewer; code beside it does',
  () => {
    const theme = (text: string): DeliveryPlan => {
      writeFiles(root, {
        [`ops/tasks/${ID}.yaml`]: ledger({ paths: `\n  - '${THEME}'` }),
        [THEME]: text,
      });
      return plan();
    };
    expect(theme("export const theme = { colorPrimary: '#00f' };\n").delivery).toMatchObject({
      tier: 'presentation',
      review: 'none',
    });
    expect(
      theme("void fetch('/x');\nexport const theme = { colorPrimary: '#00f' };\n").delivery,
    ).toMatchObject({ tier: 'ordinary', review: 'independent', direct: true });
  },
  CLI_TIMEOUT,
);

it.each<[string, () => void, string]>([
  [
    'a file outside its paths',
    () => writeFiles(root, { 'apps/h5/src/components/base/button.tsx': 'export {};\n' }),
    '改动超出台账 paths',
  ],
  [
    'a sensitive file, committed',
    () => {
      writeFiles(root, { [`${HELP}/withdraw-form.tsx`]: 'export {};\n' });
      fixtureGit(root, ['add', '-A']);
      fixtureGit(root, ['commit', '-q', '-m', 'sensitive']);
    },
    '敏感',
  ],
  [
    'a frozen test',
    () => writeFiles(root, { 'test/spec/frontend/h5-help/frozen.test.ts': '// weaker\n' }),
    '冻结用例',
  ],
  [
    'a rule test under a name that never runs',
    () =>
      writeFiles(root, {
        [`${HELP}/page.tsx`]: 'export const page = 2;\n',
        'test/spec/frontend/h5-help/page.test.tsx': '// new\n',
      }),
    '请改名为 *.test.ts 或 *.browser.test.tsx：test/spec/frontend/h5-help/page.test.tsx',
  ],
  ['a removal only', () => removeDir(`${root}/${HELP}/page.tsx`), '只有删除或改名'],
  [
    'a permission check in a plain page',
    () => writeFiles(root, { [`${HELP}/page.tsx`]: "export const page = checkPermission('a');\n" }),
    '权限判断',
  ],
  [
    'a consent in a new untracked file',
    () =>
      writeFiles(root, { [`${HELP}/new.tsx`]: 'export const next = () => setConsent(true);\n' }),
    '隐私与授权',
  ],
  [
    'an untracked symbolic link',
    () => symlinkSync('page.tsx', `${root}/${HELP}/link.tsx`),
    '不是普通文件',
  ],
  [
    'the ledger of another task',
    () => writeFiles(root, { 'ops/tasks/X1-02.yaml': ledger({ id: 'X1-02' }) }),
    'ops/tasks/X1-02.yaml',
  ],
  [
    'a unit test removed beside a changed page',
    () => {
      writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
      removeDir(`${root}/${HELP}/page.test.tsx`);
    },
    '删除或改名了已有测试',
  ],
])(
  '[CT-06flow] %s makes an announced plain task strict',
  (_name, change, reason) => {
    change();
    const now = plan();
    expect(now.delivery).toMatchObject({
      tier: 'strict',
      declared: 'ordinary',
      direct: false,
      review: 'strict',
      checks: [],
    });
    expect(now.delivery.reasons.join('\n')).toContain(reason);
  },
  CLI_TIMEOUT,
);

it.each<[string, Record<string, string>]>([
  ['a rule-test author', { tester: 'codex' }],
  ['another type', { type: 'guard-change' }],
  ['a sensitive path', { paths: "\n  - 'apps/api/src/modules/ledger/**'" }],
  ['a glob over all pages', { paths: "\n  - 'apps/h5/src/entries/app/pages/**'" }],
])(
  '[CT-06flow] a ledger with %s is strict from the start',
  (_name, fields) => {
    writeFiles(root, { [`ops/tasks/${ID}.yaml`]: ledger(fields) });
    expect(plan().delivery).toMatchObject({ tier: 'strict', declared: 'strict', direct: false });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] no fork point with main is strict; a done task is not started again',
  () => {
    writeFiles(root, { [`ops/tasks/${ID}.yaml`]: ledger({ status: 'done', pr: '7' }) });
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', direct: false });
    fixtureGit(root, ['branch', '-D', 'main']);
    expect(plan().delivery.tier).toBe('strict');
    expect(plan().delivery.reasons.join('\n')).toContain('分叉点');
  },
  CLI_TIMEOUT,
);

const TEST_SCOPE = "\n  - 'test/spec/frontend/h5-help/**'";

it.each<[string, Record<string, string>, string]>([
  [
    'its rule-test author and test_paths',
    { tester: 'claude', test_paths: TEST_SCOPE },
    'tester: claude',
  ],
  [
    'its strict paths',
    { paths: `\n  - '${HELP}/**'\n  - 'apps/api/src/modules/ledger/**'` },
    'apps/api/src/modules/ledger/**',
  ],
  [
    'its protected paths',
    { protected_paths: "\n  - 'tools/ops/task.ts'" },
    'protected_paths: tools/ops/task.ts',
  ],
  ['its type', { type: 'guard-change' }, 'type: guard-change'],
])(
  '[CT-06flow] a branch ledger that drops %s stays strict, agreed at the fork point or on main since',
  (_name, agreed, reason) => {
    for (const forked of [false, true]) {
      if (forked) fixture('delivery-plan');
      onMain({ [LEDGER]: ledger(agreed) }, forked);
      branchLedger();
      writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
      const now = plan();
      expect(now.delivery).toMatchObject({
        tier: 'strict',
        declared: 'ordinary',
        direct: false,
        deliverable: false,
        checks: [],
      });
      expect(now.delivery.reasons.join('\n')).toContain(reason);
    }
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] narrowing strict paths does not lower the risk main agreed',
  () => {
    onMain({ [LEDGER]: ledger({ paths: "\n  - 'apps/api/src/modules/ledger/**'" }) }, true);
    branchLedger({ paths: `\n  - '${HELP}/**'` });
    expect(plan()).toMatchObject({ risk: 'RV2', delivery: { tier: 'strict' } });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] strict terms that main dropped after the fork still hold until the branch catches up',
  () => {
    onMain({ [LEDGER]: ledger({ tester: 'claude', test_paths: TEST_SCOPE }) }, true);
    onMain({ [LEDGER]: ledger() }, false);
    branchLedger();
    expect(plan().delivery.tier).toBe('strict');
    removeDir(`${root}/${LEDGER}`);
    fixtureGit(root, ['checkout', '-q', '--', LEDGER]);
    fixtureGit(root, ['merge', '-q', '--ff-only', 'main']);
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', direct: true });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] origin/main decides, not a local main left behind',
  () => {
    onMain({ [LEDGER]: ledger({ tester: 'claude', test_paths: TEST_SCOPE }) }, false);
    fixtureGit(root, ['update-ref', 'refs/remotes/origin/main', 'main']);
    fixtureGit(root, ['branch', '-f', 'main', 'HEAD']);
    branchLedger();
    expect(plan().delivery).toMatchObject({ tier: 'strict', direct: false });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a plain task that is on main already is continued directly, with narrower paths too',
  () => {
    onMain({ [LEDGER]: ledger() }, true);
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', direct: true, main_status: 'todo' });
    branchLedger({ paths: `\n  - '${HELP}/**'`, status: 'done', pr: '7' });
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    // Marked done in its own pull request: nothing to start, but still to be handed over.
    expect(plan().delivery).toMatchObject({
      tier: 'ordinary',
      direct: false,
      deliverable: true,
      reasons: [],
    });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] the implementer main agreed is not changed on the branch, only on main',
  () => {
    onMain({ [LEDGER]: ledger({ impl: 'codex' }) }, true);
    branchLedger({ impl: 'claude' });
    const now = plan();
    expect(now.delivery).toMatchObject({ tier: 'strict', direct: false });
    expect(now.delivery.reasons.join('\n')).toContain('主干约定的实现人是 codex');
    fixtureGit(root, ['checkout', '-q', '--', LEDGER]);
    onMain({ [LEDGER]: ledger({ impl: 'claude' }) }, false);
    branchLedger({ impl: 'claude' });
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', direct: true });
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a ledger on main that cannot be read makes the task strict',
  () => {
    onMain({ [LEDGER]: `id: ${ID}\n` }, false);
    branchLedger();
    const now = plan();
    expect(now.delivery).toMatchObject({ tier: 'strict', direct: false, main_status: null });
    expect(now.delivery.reasons.join('\n')).toContain('主干上的台账读不出');
  },
  CLI_TIMEOUT,
);

it.each<[string, string, Record<string, string>]>([
  ['done', LEDGER, { status: 'done', pr: '7' }],
  ['void', LEDGER, { status: 'void' }],
  ['done', `ops/tasks/archive/202612/${ID}.yaml`, { status: 'done', pr: '7' }],
])(
  '[CT-06flow] a task main has since marked %s (%s) is not implemented again',
  (status, path, fields) => {
    onMain({ [path]: ledger(fields) }, false);
    branchLedger();
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    const open = plan();
    expect(open.delivery).toMatchObject({
      tier: 'strict',
      direct: false,
      deliverable: false,
      main_status: status,
    });
    expect(renderPlan(open)).toContain(`任务在主干已是 ${status}，不再开工`);
    branchLedger(fields);
    const closed = plan();
    expect(closed.delivery).toMatchObject({ tier: 'ordinary', direct: false, deliverable: false });
    expect(renderPlan(closed)).not.toContain('步骤：');
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] the commands check the work tree that was planned, whatever its path holds',
  () => {
    fixture("delivery plan 工作树's");
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    /** The words a shell makes of a command. */
    const words = (command: string): string[] => {
      const res = spawnSync('sh', ['-c', `set -- ${command}; printf '%s\\n' "$@"`], {
        encoding: 'utf8',
      });
      expect(res.status, res.stderr).toBe(0);
      return res.stdout.trimEnd().split('\n');
    };
    const now = plan();
    const { checks, recheck } = now.delivery;
    expect(checks).toEqual([
      inTree(`pnpm exec prettier --check ${HELP}/page.tsx`),
      inTree(`pnpm exec eslint ${HELP}/page.tsx`),
      verifyCommand(),
    ]);
    expect(words(checks.at(-1) ?? '')).toEqual([
      join(repoRoot(), 'tools/ops/verify-container.sh'),
      ID,
      '--worktree',
      root,
      '--related',
    ]);
    expect(words(recheck)).toEqual([
      'node',
      join(repoRoot(), 'tools/ops/delivery-plan.ts'),
      ID,
      '--worktree',
      root,
    ]);
    const text = renderPlan(now);
    for (const command of [...checks, recheckCommand()]) expect(text).toContain(command);

    // Strict: no checks of its own, but the same way back and the guide of the trusted checkout.
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = canWithdraw;\n' });
    const strict = renderPlan(plan());
    expect(strict).toContain(recheckCommand());
    expect(strict).toContain(join(repoRoot(), 'tools/agent/README.md'));
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] planned from the trusted root itself, the commands are relative and still name the work tree',
  () => {
    const rules = ['tools/guard/protected-paths.json', 'ops/risk-map.yaml'];
    onMain(
      Object.fromEntries(rules.map((f) => [f, readFileSync(join(repoRoot(), f), 'utf8')])),
      true,
    );
    branchLedger();
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    const now = deliveryPlan(ID, root, root);
    expect(now.delivery.checks).toEqual([
      `pnpm exec prettier --check ${HELP}/page.tsx`,
      `pnpm exec eslint ${HELP}/page.tsx`,
      `tools/ops/verify-container.sh ${ID} --worktree ${quoted(root)} --related`,
    ]);
    expect(now.delivery.recheck).toBe(
      `node tools/ops/delivery-plan.ts ${ID} --worktree ${quoted(root)}`,
    );
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] started outside the trusted root, the script hands over to the trusted one with the work tree named',
  () => {
    const trusted = scratchDir("trusted copy's");
    dirs.push(trusted);
    const env = { COULI_TRUSTED_ROOT: trusted };
    const missing = runCli('delivery-plan.ts', [ID, '--worktree', root], env);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('可信副本里没有 tools/ops/delivery-plan.ts');

    writeFiles(trusted, {
      'tools/ops/delivery-plan.ts':
        'console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 1;\n',
    });
    // Without --worktree the checkout of the script that was started is the work tree.
    for (const [args, seen] of [
      [[ID], [ID, '--worktree', repoRoot()]],
      [
        [ID, '--worktree', root, '--json'],
        [ID, '--worktree', root, '--json'],
      ],
    ] as const) {
      const res = runCli('delivery-plan.ts', [...args], env);
      expect(res.status, res.stderr).toBe(1);
      expect(JSON.parse(res.stdout)).toEqual(seen);
    }
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a task worktree is never its own trusted root: refused, with the command of the main checkout',
  () => {
    const res = runCli('delivery-plan.ts', [ID, '--worktree', root], {
      COULI_TRUSTED_ROOT: join(root, 'couli-runs/worktrees', ID),
    });
    expect(res.status).toBe(2);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain(
      `node <主干检出>/tools/ops/delivery-plan.ts ${ID} --worktree ${quoted(root)}`,
    );
  },
  CLI_TIMEOUT,
);

const DOCS_SCOPE = "\n  - 'docs/*.md'";
const ledgerCommands = (): string[] => [
  inTree(`pnpm exec prettier --check ${LEDGER}`),
  inTree(`node tools/ops/task.ts check ${ID}`),
];

it(
  '[CT-06flow] plain documents, with or without the ledger of their task, need a self-check only',
  () => {
    onMain({ 'docs/guide.md': '# old\n', [LEDGER]: ledger({ paths: DOCS_SCOPE }) }, true);
    expect(plan().delivery).toMatchObject({ documents: true, deliverable: false, checks: [] });
    writeFiles(root, { 'docs/guide.md': '# new\n', 'docs/使用说明.md': '# new\n' });
    const now = plan();
    expect(now.risk).toBe('RV0');
    expect(now.delivery).toMatchObject({
      tier: 'presentation',
      actual: 'presentation',
      direct: true,
      deliverable: true,
      documents: true,
      registration: null,
      review: 'none',
      browser_check: false,
      checks: [],
      reasons: [],
    });
    const text = renderPlan(now);
    expect(text).toContain("`docs/guide.md`、`'docs/使用说明.md'`");
    expect(text).toContain('能否合并由实际检查决定');
    expect(text).not.toContain('verify-container.sh');
    expect(text).not.toContain('真实浏览器');

    branchLedger({ paths: DOCS_SCOPE, status: 'done', pr: '7' });
    expect(plan().delivery).toMatchObject({
      tier: 'presentation',
      deliverable: true,
      checks: ledgerCommands(),
    });
  },
  CLI_TIMEOUT,
);

it.each<[string, () => void, string]>([
  [
    'an application file',
    () => writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' }),
    `改动超出台账 paths：${HELP}/page.tsx`,
  ],
  [
    'the ledger of another task',
    () => writeFiles(root, { 'ops/tasks/X1-02.yaml': ledger({ id: 'X1-02' }) }),
    'ops/tasks/X1-02.yaml',
  ],
  [
    'a script',
    () => writeFiles(root, { 'docs/setup.sh': 'echo 1\n' }),
    '不能确认为普通的文件：docs/guide.md、docs/setup.sh',
  ],
  [
    'untrusted research',
    () => writeFiles(root, { 'docs/research/a.md': '# a\n' }),
    'docs/research/a.md',
  ],
  [
    'a document on a sensitive subject',
    () => writeFiles(root, { 'docs/privacy.md': '# a\n' }),
    'docs/privacy.md',
  ],
  [
    'a symbolic link',
    () => symlinkSync('guide.md', `${root}/docs/link.md`),
    'docs/link.md（无法核对：不是普通文件）',
  ],
  [
    'an executable document',
    () => chmodSync(`${root}/docs/guide.md`, 0o755),
    'docs/guide.md（无法核对：不是普通文件）',
  ],
])(
  '[CT-06flow] %s beside or among plain documents makes the change strict',
  (_name, change, reason) => {
    branchLedger({ paths: DOCS_SCOPE });
    writeFiles(root, { 'docs/guide.md': '# new\n' });
    expect(plan().delivery.tier).toBe('presentation');
    change();
    const now = plan();
    expect(now.delivery).toMatchObject({
      tier: 'strict',
      deliverable: false,
      documents: false,
      checks: [],
    });
    expect(now.delivery.reasons.join('\n')).toContain(reason);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a document does not lower a strict ledger, and removing one alone stays strict',
  () => {
    onMain({ 'docs/guide.md': '# old\n' }, true);
    branchLedger({ paths: DOCS_SCOPE, tester: 'claude' });
    writeFiles(root, { 'docs/guide.md': '# new\n' });
    expect(plan().delivery).toMatchObject({ tier: 'strict', deliverable: false });
    branchLedger({ paths: DOCS_SCOPE });
    removeDir(`${root}/docs/guide.md`);
    const now = plan();
    expect(now.delivery).toMatchObject({ tier: 'strict', deliverable: false });
    expect(now.delivery.reasons.join('\n')).toContain('只有删除或改名');
  },
  CLI_TIMEOUT,
);

it.each<[string, Record<string, string>, string]>([
  ['plain', {}, '不能按普通功能交付'],
  ['strict', { paths: "\n  - 'apps/api/src/modules/ledger/**'", tester: 'claude' }, '按严格流程走'],
])(
  '[CT-06flow] a new ledger alone of a %s task may be handed in as a registration, not as the feature',
  (tier, fields, flow) => {
    branchLedger(fields);
    const now = plan();
    expect(now.delivery).toMatchObject({
      tier: tier === 'strict' ? 'strict' : 'ordinary',
      direct: tier !== 'strict',
      deliverable: false,
      registration: { checks: ledgerCommands() },
    });
    const text = renderPlan(now);
    expect(text).toContain('登记可以直接送检，也可以与实现放在同一张 PR');
    expect(text).toContain('功能未完成，不可交付');
    expect(text).toContain('业务确认与批准要求照旧');
    // The task itself is still implemented in its own flow.
    expect(text).toContain(flow);
    for (const command of ledgerCommands()) expect(text).toContain(command);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] only the new, open ledger of the task alone is a registration',
  () => {
    branchLedger({ status: 'done', pr: '7' });
    expect(plan().delivery).toMatchObject({ registration: null, deliverable: false });
    branchLedger();
    writeFiles(root, { 'ops/tasks/X1-02.yaml': ledger({ id: 'X1-02' }) });
    expect(plan().delivery).toMatchObject({ registration: null, tier: 'strict' });
    removeDir(`${root}/ops/tasks/X1-02.yaml`);
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    expect(plan().delivery).toMatchObject({ registration: null, deliverable: true });
    fixture('delivery-plan');
    onMain({ [LEDGER]: ledger() }, true);
    branchLedger({ title: 'another title' });
    const changed = plan();
    expect(changed.delivery).toMatchObject({ registration: null, deliverable: false });
    expect(renderPlan(changed)).not.toContain('登记');
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] an integration test beside front-end sources is to be renamed to a plain unit test',
  () => {
    writeFiles(root, { [`${HELP}/a.int.test.ts`]: '// new\n' });
    const reasons = plan().delivery.reasons.join('\n');
    expect(reasons).toContain(`请改名为普通的 *.test.ts 或 *.test.tsx：${HELP}/a.int.test.ts`);
    expect(reasons).not.toContain('*.browser.test.tsx');
    writeFiles(root, { [`${HELP}/b.spec.tsx`]: '// new\n' });
    expect(plan().delivery.reasons.join('\n')).toContain(
      `请改名为普通的 *.test.ts 或 *.test.tsx：${HELP}/a.int.test.ts、${HELP}/b.spec.tsx`,
    );
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] an image is not given to Prettier',
  () => {
    writeFiles(root, { [`${HELP}/a.png`]: 'png' });
    expect(plan().delivery).toMatchObject({ tier: 'ordinary', checks: [verifyCommand()] });
    writeFiles(root, { [`${HELP}/page.tsx`]: 'export const page = 2;\n' });
    expect(plan().delivery.checks).toEqual([
      inTree(`pnpm exec prettier --check ${HELP}/page.tsx`),
      inTree(`pnpm exec eslint ${HELP}/page.tsx`),
      verifyCommand(),
    ]);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] a union mapping that only reads another display field is ordinary, in the work tree and committed',
  () => {
    onMain({ [MAPPING]: MAPPING_TEXT }, true);
    const scope = { paths: `\n  - '${MAPPING}'\n  - '${MAPPING_TEST}'` };
    branchLedger(scope);
    // The narrow ledger is a first answer only.
    expect(plan()).toMatchObject({ risk: 'RV1', delivery: { tier: 'ordinary', actual: null } });
    writeFiles(root, { [MAPPING]: MAPPING_NEXT, [MAPPING_TEST]: "it('reads', () => {});\n" });
    const expected = {
      risk: 'RV1',
      delivery: {
        tier: 'ordinary',
        actual: 'ordinary',
        review: 'independent',
        browser_check: false,
        reasons: [],
      },
    };
    expect(plan()).toMatchObject(expected);
    fixtureGit(root, ['add', '-A']);
    fixtureGit(root, ['commit', '-q', '-m', 'mapping']);
    expect(plan()).toMatchObject(expected);

    // Money beside it, a rule-test author or a strict file: strict and RV2 again.
    const strict = { risk: 'RV2', delivery: { tier: 'strict', deliverable: false } };
    writeFiles(root, { [MAPPING]: MAPPING_MONEY });
    expect(plan()).toMatchObject(strict);
    writeFiles(root, { [MAPPING]: MAPPING_NEXT });
    branchLedger({ ...scope, tester: 'codex' });
    expect(plan()).toMatchObject(strict);
    branchLedger(scope);
    writeFiles(root, { [`${UNION}/orders.ts`]: 'export {};\n' });
    expect(plan()).toMatchObject(strict);
  },
  CLI_TIMEOUT,
);

it(
  '[CT-06flow] plain wording of the order dictionary needs no reviewer; a funds text is strict',
  () => {
    onMain({ [ORDERS]: ORDERS_TEXT }, true);
    branchLedger({ paths: `\n  - '${ORDERS}'` });
    writeFiles(root, { [ORDERS]: ORDERS_NEXT });
    expect(plan()).toMatchObject({
      risk: 'RV1',
      delivery: { tier: 'presentation', review: 'none', browser_check: true, reasons: [] },
    });
    writeFiles(root, { [ORDERS]: ORDERS_MONEY });
    expect(plan()).toMatchObject({ risk: 'RV2', delivery: { tier: 'strict' } });
  },
  CLI_TIMEOUT,
);

it('[CT-06flow] a path with spaces or quotes is one word of the command', () => {
  const files = ['a b.css', '“说明”.yaml', "it's.ts", 'icon.svg', 'guide.md'];
  expect(checksOf(ID, files, { root: "/it's here", gates: "/it's here" })).toEqual([
    `pnpm exec prettier --check 'a b.css' '“说明”.yaml' 'it'\\''s.ts'`,
    `pnpm exec eslint 'it'\\''s.ts'`,
    `tools/ops/verify-container.sh ${ID} --worktree '/it'\\''s here' --related`,
  ]);
});

it(
  '[CT-06flow] the command prints the task fields and the plan as JSON; no ledger is exit 1, bad usage exit 2',
  () => {
    const run = (...args: string[]): ReturnType<typeof runCli> =>
      runCli('delivery-plan.ts', args, { COULI_TRUSTED_ROOT: repoRoot() });
    const res = run(ID, '--worktree', root, '--json');
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual(plan());
    expect(run(ID, '--worktree', root).stdout).toContain('能否直接实现：能');
    expect(run('X1-99', '--worktree', root).status).toBe(1);
    expect(run().status).toBe(2);
    expect(run(ID, '--worktree', `${root}/none`).status).toBe(2);
  },
  CLI_TIMEOUT,
);
