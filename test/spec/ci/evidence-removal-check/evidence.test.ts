import { afterAll, beforeAll, expect, it } from 'vitest';
import { ENGINE_MODELS, evidenceProblems } from '../../../../tools/ci/evidence-check.ts';
import { loadProtected } from '../../../../tools/guard/lib/protected.ts';
import { repoRoot } from '../../../../tools/lib/paths.ts';
import type { ModifyExistingBlockDeclaration } from '../../../../tools/lib/task-file.ts';
import {
  CLI_TIMEOUT,
  fixtureGit as git,
  removeDir,
  scratchDir,
  writeFiles,
} from '../../../../tools/ops/test-helpers.ts';

const task = 'CT-06zzzzzzzr';
const specRef = 'c'.repeat(40);
const file = 'test/spec/identity/step-up/fixture.test.ts';
const title = '[AC-B1-02#1] checks step-up outcomes';
const detailsByReason = {
  rule_change: { br: ['BR-ID-08'] },
  ruling_correction: { overturned: 'D10-3770', basis: '规划/02 §12.3' },
  tighten_only: {},
  flake_fix: {},
};
const removalCheck = {
  control: 'Restore this block from the merge base and keep the head implementation.',
  run: 'tests/39',
  tree: 'a'.repeat(40),
  result: 'red',
};
const mutation = [{ mutant: 'restore the previous rule in the implementation', result: 'killed' }];
const recordPath = 'modify_existing[0]';
const removalPath = `${recordPath}.removal_check`;

const start = `it('${title}', async () => {`;
const setup = '  const id = "user";';
const action = '  const response = await h.op(id, { stepUp: "valid" });';
const assertion = '  expect(response.code).toBe(10003);';
const before = [
  start,
  setup,
  '  await stepUpRequired(await h.op(id, { stepUp: null }));',
  '  await stepUpRequired(await h.op(id, { stepUp: "expired" }));',
  action,
  assertion,
  '});',
].join('\n');
const withoutInvalidTokenChecks = [
  start,
  setup,
  '  void stepUpRequired; // The helper is still in scope.',
  '  /* The old refusal checks were removed. */',
  action,
  assertion,
  '});',
].join('\n');
const blocks = {
  deleted: withoutInvalidTokenChecks.replace(assertion, '  void response;'),
  added: withoutInvalidTokenChecks.replace(
    assertion,
    `${assertion}\n  expect(response.code).toBeGreaterThan(0);`,
  ),
  rewritten: withoutInvalidTokenChecks.replace(assertion, '  expect(response.code).toBe(200);'),
  truncatedLiteral: withoutInvalidTokenChecks.replace(
    assertion,
    '  expect(response.code).toBe(1003);',
  ),
};
type Change = keyof typeof blocks;
type Reason = ModifyExistingBlockDeclaration['reason'];

let prDir: string;
let base: string;
let heads: Record<Change, string>;

function source(block: string): string {
  return [
    "import { expect, it } from 'vitest';",
    '',
    'const h = {',
    '  op: async (_id: string, _input: { stepUp: string | null }) => ({ code: 10003 }),',
    '};',
    'async function stepUpRequired(response: { code: number }) {',
    '  expect(response.code).toBe(10003);',
    '}',
    '',
    block,
    '',
  ].join('\n');
}

function commit(message: string): string {
  git(prDir, ['add', '-A']);
  git(prDir, ['-c', 'commit.gpgSign=false', 'commit', '-qm', message]);
  return git(prDir, ['rev-parse', 'HEAD']);
}

function commitChange(change: Change): string {
  git(prDir, ['checkout', '--detach', '-q', base]);
  writeFiles(prDir, { [file]: source(blocks[change]) });
  return commit(change);
}

beforeAll(() => {
  prDir = scratchDir('evidence-removal-check');
  git(prDir, ['init', '-q', '-b', 'fixture', '--object-format=sha1']);
  writeFiles(prDir, { SPEC_REF: `${specRef}\n`, [file]: source(before) });
  base = commit('frozen test at the merge base');
  heads = {
    deleted: commitChange('deleted'),
    added: commitChange('added'),
    rewritten: commitChange('rewritten'),
    truncatedLiteral: commitChange('truncatedLiteral'),
  };
}, CLI_TIMEOUT);

afterAll(() => {
  if (prDir !== undefined) removeDir(prDir);
});

function modifyProblems(
  change: Change,
  fields: Record<string, unknown>,
  reason: Reason = 'rule_change',
  includeNote = true,
): string[] {
  const head = heads[change];
  const reasonFields = detailsByReason[reason];
  const entry = {
    file,
    test: title,
    reason,
    ruling: 'D10-3781',
    note: 'Update the frozen step-up test for this fixture.',
    ...reasonFields,
  };
  const tree = git(prDir, ['rev-parse', `${head}:test`]);
  const label = `owner-approved-${head.slice(0, 12)}`;
  const problems = evidenceProblems(
    {
      task,
      spec_ref: specRef,
      spec_commit: base,
      runs: [],
      reviews: [
        {
          reviewer: 'codex',
          engine: 'codex',
          model: ENGINE_MODELS['codex'],
          verdict: 'pass',
          open_s0_s1: 0,
          checklist_complete: true,
        },
      ],
      trees: { test: tree },
      longrun: { passed: true, tree },
      modify_existing: [
        {
          file,
          test: title,
          reason,
          before,
          after: blocks[change],
          ...(includeNote && 'removal_check' in fields ? { note: entry.note } : {}),
          ...reasonFields,
          ...fields,
        },
      ],
    },
    {
      prDir,
      head,
      task,
      cfg: loadProtected(repoRoot()),
      red: { required: false, expected: [] },
      modify: {
        entries: [entry],
        base,
        approval: { approved: true, actor: 'fixture-owner', label, reason: 'valid head label' },
      },
    },
  );
  return problems.filter((problem) => problem.startsWith('modify_existing'));
}

function expectRemovalProblem(problems: string[], fragment: RegExp): void {
  const diagnostic = problems.filter((problem) => problem.startsWith(removalPath)).join('\n');
  expect(diagnostic).toMatch(fragment);
}

function expectInvalidRemoval(check: unknown, field: RegExp): void {
  expectRemovalProblem(modifyProblems('deleted', { removal_check: check }), field);
}

it('[AC-CT-06zzzzzzzr#1] 删断言并补 void 标识符和注释时接受 removal_check', () => {
  expect(modifyProblems('deleted', { removal_check: removalCheck })).toEqual([]);
});

it('[AC-CT-06zzzzzzzr#2] 新增或改写断言时拒绝并指出语句', () => {
  expectRemovalProblem(
    modifyProblems('added', { removal_check: removalCheck }),
    /expect\b[^\n]*\btoBeGreaterThan\b/u,
  );
  expectRemovalProblem(
    modifyProblems('rewritten', { removal_check: removalCheck }),
    /expect\b[^\n]*\btoBe\b[^\n]*\b200\b/u,
  );
});

it('[AC-CT-06zzzzzzzr#3] rule_change 缺少两种对照记录时拒绝', () => {
  const neither = modifyProblems('deleted', {}).join('\n');
  expect(neither).toContain(recordPath);
  expect(neither).toMatch(/\bmutation\b/u);
  expect(neither).toMatch(/\bremoval_check\b/u);
});

it('[AC-CT-06zzzzzzzr#4] removal_check 的 result 必须明确写 red', () => {
  const { control, run, tree } = removalCheck;
  expectInvalidRemoval({ control, run, tree }, /\bresult\b/u);
  for (const result of ['killed', 'green']) {
    expectInvalidRemoval({ ...removalCheck, result }, /\bresult\b/u);
  }
});

it('[AC-CT-06zzzzzzzr#5] 检查运行号与 40 位十六进制树哈希', () => {
  const { control, result, run, tree } = removalCheck;
  expectInvalidRemoval({ control, tree, result }, /\brun\b/u);
  expectInvalidRemoval({ ...removalCheck, run: 'tests/missing' }, /\brun\b/u);
  expectInvalidRemoval({ control, run, result }, /\btree\b/u);
  for (const tree of ['a'.repeat(39), 'a'.repeat(64), 'z'.repeat(40)]) {
    expectInvalidRemoval({ ...removalCheck, tree }, /\btree\b/u);
  }
});

it('[AC-CT-06zzzzzzzr#6] 其余三种原因均拒绝 removal_check 字段', () => {
  const loops = { runs: 20, all_green: true, where: 'container' };
  const records = [
    { reason: 'tighten_only', evidence: { mutation } },
    { reason: 'ruling_correction', evidence: { mutation } },
    { reason: 'flake_fix', evidence: { loops } },
  ] as const;
  for (const { reason, evidence } of records) {
    expectRemovalProblem(
      modifyProblems('deleted', { ...evidence, removal_check: removalCheck }, reason),
      /unknown|unexpected|not allowed|only.*rule_change/u,
    );
  }
  expect(modifyProblems('deleted', { removal_check: removalCheck }, 'rule_change')).toEqual([]);
});

it('[AC-CT-06zzzzzzzr#8] 改写断言仍须用 mutation killed', () => {
  expect(modifyProblems('rewritten', { mutation })).toEqual([]);
  expectRemovalProblem(
    modifyProblems('rewritten', { removal_check: removalCheck }),
    /expect\b[^\n]*\btoBe\b[^\n]*\b200\b/u,
  );
});

it('[AC-CT-06zzzzzzzr#9] removal_check 要有对照说明且拒绝多余字段', () => {
  const { run, tree, result } = removalCheck;
  expectInvalidRemoval({ run, tree, result }, /\bcontrol\b/u);
  expectInvalidRemoval({ ...removalCheck, control: '  ' }, /\bcontrol\b/u);
  expectInvalidRemoval({ ...removalCheck, extra_note: 'unexpected' }, /\bextra_note\b/u);
});

it('[AC-CT-06zzzzzzzr#15] rule_change 同时提供两种对照记录时拒绝', () => {
  const both = modifyProblems('deleted', { mutation, removal_check: removalCheck }).join('\n');
  expect(both).toContain(recordPath);
  expect(both).toMatch(/\bmutation\b/u);
  expect(both).toMatch(/\bremoval_check\b/u);
});

it('[AC-CT-06zzzzzzzr#24] 缩短断言实参的数字字面量时拒绝 removal_check', () => {
  expectRemovalProblem(
    modifyProblems('truncatedLiteral', { removal_check: removalCheck }),
    /expect\b[^\n]*\btoBe\b[^\n]*\b1003\b/u,
  );
});

it('[AC-CT-06zzzzzzzt#43] 带 removal_check 的证据记录缺 note 或 note 为空时拒绝', () => {
  const fields = { removal_check: removalCheck };
  const problems = [
    modifyProblems('deleted', fields, 'rule_change', false),
    modifyProblems('deleted', { ...fields, note: '' }),
    modifyProblems('deleted', { ...fields, note: '  ' }),
  ];
  for (const recordProblems of problems) {
    expect(recordProblems.some((problem) => problem.startsWith(`${recordPath}.note:`))).toBe(true);
  }
});
