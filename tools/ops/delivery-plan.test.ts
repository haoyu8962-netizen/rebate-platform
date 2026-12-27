import { symlinkSync } from 'node:fs';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { deliveryPlan, renderPlan } from './delivery-plan.ts';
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
const HELP_TEST = 'test/spec/frontend/h5-help/page.test.tsx';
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
beforeEach(() => {
  root = scratchDir('delivery-plan');
  dirs.push(root);
  writeFiles(root, {
    [`${HELP}/page.tsx`]: 'export const page = 1;\n',
    [`${HELP}/page.css`]: '.page { color: red; }\n',
    [`${HELP}/page.test.tsx`]: '// unit test\n',
    'test/spec/frontend/h5-help/frozen.test.tsx': '// frozen\n',
  });
  fixtureGit(root, ['init', '-q', '-b', 'main']);
  fixtureGit(root, ['add', '-A']);
  fixtureGit(root, ['commit', '-q', '-m', 'fixture']);
  fixtureGit(root, ['checkout', '-q', '-b', `task/${ID}`]);
  writeFiles(root, { [`ops/tasks/${ID}.yaml`]: ledger() });
});

afterAll(() => {
  for (const dir of dirs) removeDir(dir);
});

const plan = (): DeliveryPlan => deliveryPlan(ID, root);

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
    expect(now.delivery.checks).toContain(`tools/ops/verify-container.sh ${ID} --related`);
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
      `pnpm exec prettier --check ${HELP}/page.tsx`,
      `pnpm exec eslint ${HELP}/page.tsx`,
      `tools/ops/verify-container.sh ${ID} --related`,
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
    () => writeFiles(root, { 'test/spec/frontend/h5-help/frozen.test.tsx': '// weaker\n' }),
    '冻结用例',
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

it(
  '[CT-06flow] the command prints the task fields and the plan as JSON; no ledger is exit 1, bad usage exit 2',
  () => {
    const res = runCli('delivery-plan.ts', [ID, '--worktree', root, '--json']);
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual(plan());
    expect(runCli('delivery-plan.ts', [ID, '--worktree', root]).stdout).toContain(
      '能否直接实现：能',
    );
    expect(runCli('delivery-plan.ts', ['X1-99', '--worktree', root]).status).toBe(1);
    expect(runCli('delivery-plan.ts', []).status).toBe(2);
    expect(runCli('delivery-plan.ts', [ID, '--worktree', `${root}/none`]).status).toBe(2);
  },
  CLI_TIMEOUT,
);
