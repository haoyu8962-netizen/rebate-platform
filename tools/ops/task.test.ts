import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadProtected } from '../guard/lib/protected.ts';
import { loadRiskMap, riskOfPaths } from '../guard/lib/risk.ts';
import { MAPPING, MAPPING_TEST, UNION } from '../lib/mixed.test-kit.ts';
import { repoRoot } from '../lib/paths.ts';
import { listTaskIds, loadTask } from '../lib/task-file.ts';
import { ruleHash, findRuleInText } from './spec.ts';
import {
  ADVISED_TASK_LINES,
  batchRisk,
  checkTask,
  checkTasks,
  completedRefsProblems,
  computeRefsHash,
  CONTRACT_GENERATED,
  CONTRACT_GENERATED_EXEMPT,
  PLANNED_OPERATIONS_GEN_EXEMPT,
  PLANNED_OPERATIONS_GENERATED,
  countedLines,
  missingContractGenerated,
  readTaskText,
  showTask,
  taskDelivery,
  taskNotices,
} from './task.ts';
import type { CheckOptions, RiskReport } from './task.ts';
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
  '| BR-DEMO-01 | **演示规则**<br>金额用整数分 | 已确认 | packages/demo |',
  '',
  '#### BR-DEMO-01 细则 · 演示规则',
  '',
  '- 状态：已确认',
  '- 例：1 分',
  '',
].join('\n');
const PLAN = [
  '| 任务 | 内容 |',
  '| --- | --- |',
  '| X1-01 | 演示任务 |',
  '| X1-02 | 第二个 |',
  '',
].join('\n');
const spec = memorySpec({
  '规划/08_业务规则/01_DEMO.md': RULES,
  '规划/05_里程碑与任务拆分.md': PLAN,
});
const demoRule = findRuleInText(RULES, 'BR-DEMO-01', 'demo.md');
const HASH = demoRule ? ruleHash(demoRule) : '';
const good = (fields: Record<string, string> = {}): string =>
  taskYaml({ refs_hash: `\n  BR-DEMO-01: ${HASH}`, ...fields });

let root = '';
const opts = (risk: 'RV0' | 'RV1' | 'RV2' = 'RV2'): CheckOptions => ({
  root,
  spec,
  risk: fixedRisk(risk),
});

beforeAll(() => {
  root = scratchDir('task');
  writeFiles(root, {
    'ops/tasks/X1-01.yaml': good(),
    'ops/tasks/X1-01a.yaml': good({ id: 'X1-01a', deps: '[X1-01, X1-02]' }),
    'ops/tasks/archive/202609/X1-02.yaml': good({ id: 'X1-02', status: 'done' }),
    'ops/tasks/X1-01b.yaml': good({ id: 'X1-01b', refs_hash: '\n  BR-DEMO-01: aaaaaaaaaaaa' }),
    'ops/tasks/X1-01c.yaml': good({ id: 'X1-01c', refs: '[BR-DEMO-01, BR-DEMO-07]' }),
    'ops/tasks/X9-01.yaml': good({ id: 'X9-01' }),
    'ops/tasks/X1-01d.yaml': good({ id: 'X1-01d', deps: '[X1-77]' }),
    'ops/tasks/X1-01e.yaml': good({ id: 'X1-01e', tester: 'codex' }),
    'ops/tasks/X1-01f.yaml': good({ id: 'X1-01f', tester: 'none' }),
    'ops/tasks/X1-01g.yaml': `${good({ id: 'X1-01g' })}${'# padding\n'.repeat(ADVISED_TASK_LINES)}`,
    'ops/tasks/X1-01h.yaml': good({ id: 'X1-01zz' }),
    'ops/tasks/X1-01i.yaml': good({ id: 'X1-01i', type: 'feature', paths: '[]' }),
    'ops/tasks/X1-01j.yaml': good({ id: 'X1-01j', refs_hash: '{}' }),
    // The fixture's switch-baseline ledgers: these may omit test_paths (CR2-02).
    'tools/guard/legacy-tasks.json': JSON.stringify({
      baseline: 'fixture',
      tasks: [
        'X1-01',
        'X1-01a',
        'X1-01b',
        'X1-01c',
        'X1-01d',
        'X1-01e',
        'X1-01f',
        'X1-01g',
        'X1-01h',
        'X1-01i',
        'X1-01j',
        'X1-02',
        'X9-01',
      ],
    }),
  });
});

afterAll(() => removeDir(root));

it('accepts a valid task and a split task whose dependency is archived', () => {
  expect(checkTask('X1-01', opts())).toEqual([]);
  expect(checkTask('X1-01a', opts())).toEqual([]);
  expect(computeRefsHash(['BR-DEMO-01'], spec)).toEqual({ 'BR-DEMO-01': HASH });
});

it('flags a stale hash, an unknown reference and a missing hash entry', () => {
  expect(checkTask('X1-01b', opts()).join('\n')).toMatch(
    new RegExp(`BR-DEMO-01 is aaaaaaaaaaaa but the text at SPEC_REF hashes to ${HASH}`),
  );
  expect(checkTask('X1-01c', opts()).join('\n')).toMatch(/BR-DEMO-07: not found/);
  expect(checkTask('X1-01j', opts()).join('\n')).toMatch(/refs_hash: missing entry for BR-DEMO-01/);
});

it('flags an id that 规划/05 does not know and a missing dependency', () => {
  expect(checkTask('X9-01', opts())).toEqual([
    'task id prefix X9-01 is not a task row of 规划/05 at SPEC_REF',
  ]);
  expect(checkTask('X1-01d', opts())).toEqual(['deps: X1-77 is not in ops/tasks']);
});

it('requires another model as rule-test author for RV2 implementation work', () => {
  expect(checkTask('X1-01e', opts('RV2')).join('\n')).toMatch(/tester: must differ from impl/);
  expect(checkTask('X1-01f', opts('RV2')).join('\n')).toMatch(/RV2 tasks need a rule-test author/);
  expect(checkTask('X1-01e', opts('RV1'))).toEqual([]);
  expect(checkTask('X1-01f', opts('RV0'))).toEqual([]);
});

it('[approvals 300] a task file over 40 lines passes the check with a notice', () => {
  const lines = countedLines(readTaskText('X1-01g', root));
  expect(lines).toBeGreaterThan(ADVISED_TASK_LINES);
  expect(checkTask('X1-01g', opts())).toEqual([]);
  expect(taskNotices('X1-01g', root).join('\n')).toContain(
    `${lines} lines, the suggested length is 40 (not a limit`,
  );
  expect(taskNotices('X1-01', root)).toEqual([]);
  const [long, short] = checkTasks(['X1-01g', 'X1-01'], opts());
  expect(long).toMatchObject({ id: 'X1-01g', problems: [], notices: [expect.any(String)] });
  expect(short).toEqual({ id: 'X1-01', problems: [] });
});

it('flags a wrong file name and shape errors', () => {
  expect(checkTask('X1-01h', opts()).join('\n')).toMatch(/does not match the file name/);
  const shape = checkTask('X1-01i', opts()).join('\n');
  expect(shape).toMatch(/type: must be one of/);
  expect(shape).toMatch(/paths: must not be empty/);
});

it('checks every file of the ledger and reports the failing ones', () => {
  const results = checkTasks([], opts());
  const failed = results.filter((r) => r.problems.length > 0).map((r) => r.id);
  expect(results).toHaveLength(12);
  expect(failed).toEqual([
    'X1-01b',
    'X1-01c',
    'X1-01d',
    'X1-01e',
    'X1-01f',
    'X1-01h',
    'X1-01i',
    'X1-01j',
    'X9-01',
  ]);
  expect(checkTasks(['X1-99'], opts())[0]?.problems).toEqual([
    'ops/tasks/X1-99.yaml does not exist',
  ]);
});

it('[CT-06t] the red_exempt section is not counted in the line limit; it has its own limit of 50 entries', () => {
  const entries = (n: number): string =>
    Array.from(
      { length: n },
      (_, i) =>
        `\n  - file: 'test/spec/demo/rules.test.ts'\n    test: '[AC-${i + 1}] structural case ${i + 1}'\n    reason: structural, holds for the old data too`,
    ).join('');
  // A body of exactly ADVISED_TASK_LINES - 5 = 35 lines (the B2-01l shape) plus 13 declarations.
  const body = (fields: Record<string, string>): string => {
    const base = good({
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      ...fields,
    });
    const have = countedLines(base);
    return `${'# padding\n'.repeat(ADVISED_TASK_LINES - 5 - have)}${base}`;
  };
  const thirteen = body({ id: 'X1-02d', red_exempt: entries(13) });
  expect(thirteen.split('\n').length - 1).toBe(ADVISED_TASK_LINES - 5 + 13 * 3 + 1);
  expect(countedLines(thirteen)).toBe(ADVISED_TASK_LINES - 5);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'ops/tasks/X1-02d.yaml': thirteen,
    // 301 declarations: over the section's own limit (300 since CT-06zzzc, D10-624).
    'ops/tasks/X1-02e.yaml': body({ id: 'X1-02e', red_exempt: entries(301) }),
    // 41 body lines without red_exempt: one over the suggested length.
    'ops/tasks/X1-02f.yaml': `${'# padding\n'.repeat(6)}${body({ id: 'X1-02f' })}`,
    // An entry that is not file / test / reason hides nothing in the section.
    'ops/tasks/X1-02g.yaml': body({
      id: 'X1-02g',
      red_exempt: `${entries(1)}\n  - note: a stray mapping\n  - 'test/spec/demo/rules.test.ts'`,
    }),
  });
  try {
    expect(checkTask('X1-02d', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02d', root).red_exempt).toHaveLength(13);
    expect(checkTask('X1-02e', opts('RV1')).join('\n')).toContain(
      'red_exempt: 301 entries, the limit is 300',
    );
    expect(taskNotices('X1-02d', root)).toEqual([]);
    expect(checkTask('X1-02f', opts('RV1'))).toEqual([]);
    const long = taskNotices('X1-02f', root).join('\n');
    expect(long).toMatch(/^41 lines, the suggested length is 40 \(not a limit/);
    expect(long).toContain('the red_exempt section is not counted');
    const mixed = checkTask('X1-02g', opts('RV1')).join('\n');
    expect(mixed).toContain('red_exempt[1].note: unknown field');
    expect(mixed).toContain('red_exempt[1].file: must be a non-empty repository path');
    expect(mixed).toContain('red_exempt[2]: must be a mapping (file / test / reason)');
  } finally {
    for (const id of ['X1-02d', 'X1-02e', 'X1-02f', 'X1-02g'])
      removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
  // countedLines: the section ends at the next top-level line; a comment line counts.
  expect(
    countedLines(
      'id: X\nred_exempt:\n  - file: a\n    test: b\n    reason: cccccccccc\n# c\nstatus: todo\n',
    ),
  ).toBe(3);
  expect(countedLines('id: X\nstatus: todo')).toBe(2);
});

it('[CT-06zxh] an indented comment line inside the red_exempt / renames / expected_values sections still counts', () => {
  for (const key of ['red_exempt', 'red_exempt_outside', 'renames', 'expected_values']) {
    const text = `id: X\n${key}:\n  # a note\n  - file: a\n    # another\n    test: b\n\t# a tab\nstatus: todo\n`;
    expect(countedLines(text), key).toBe(5);
    expect(countedLines(text.replace(/^[ \t]+#.*\n/gm, '')), key).toBe(2);
  }
  // A reason that merely contains `#` is part of a declaration.
  expect(countedLines("id: X\nred_exempt:\n  - reason: 'a # b'\nstatus: todo\n")).toBe(2);
});

it('[CT-06zxc] the renames section is not counted in the line limit either; it has its own limit of 20 entries', () => {
  const pairs = (n: number): string =>
    Array.from(
      { length: n },
      (_, i) => `\n  - from: "'job-${i + 1}'"\n    to: "'job_${i + 1}'"`,
    ).join('');
  const body = (fields: Record<string, string>): string => {
    const base = good({
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      ...fields,
    });
    return `${'# padding\n'.repeat(ADVISED_TASK_LINES - countedLines(base))}${base}`;
  };
  // A body of exactly ADVISED_TASK_LINES lines (the B1-03w shape) plus 20 renames (40 more lines).
  const full = body({ id: 'X1-02za', renames: pairs(20) });
  expect(countedLines(full)).toBe(ADVISED_TASK_LINES);
  expect(full.split('\n').length - 1).toBe(ADVISED_TASK_LINES + 20 * 2 + 1);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'ops/tasks/X1-02za.yaml': full,
    // Both sections next to each other, neither counted.
    'ops/tasks/X1-02zb.yaml': body({
      id: 'X1-02zb',
      renames: pairs(3),
      red_exempt:
        "\n  - file: 'test/spec/demo/rules.test.ts'\n    test: '[AC-1] a'\n    reason: structural, holds for the old data too",
    }),
    // 21 renames: over the section's own limit.
    'ops/tasks/X1-02zc.yaml': body({ id: 'X1-02zc', renames: pairs(21) }),
    // Something other than a rename hides nothing in the section.
    'ops/tasks/X1-02zd.yaml': body({
      id: 'X1-02zd',
      renames: `${pairs(1)}\n  - note: a stray mapping\n  - 'toBe(100)'`,
    }),
  });
  try {
    expect(checkTask('X1-02za', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02za', root).renames).toHaveLength(20);
    expect(checkTask('X1-02zb', opts('RV1'))).toEqual([]);
    expect(checkTask('X1-02zc', opts('RV1')).join('\n')).toContain(
      'renames: 21 entries, the limit is 20',
    );
    const stray = checkTask('X1-02zd', opts('RV1')).join('\n');
    expect(stray).toContain('renames[1].note: unknown field');
    expect(stray).toContain('renames[2]: must be a mapping (from / to)');
  } finally {
    for (const id of ['X1-02za', 'X1-02zb', 'X1-02zc', 'X1-02zd'])
      removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
  // countedLines: the section ends at the next top-level line.
  expect(
    countedLines(`id: X\nrenames:\n  - from: "'aaa'"\n    to: "'bbb'"\n# c\nstatus: todo\n`),
  ).toBe(3);
});

it('[CT-06r] red_exempt names rule-test files inside test_paths of a task with a rule-test author', () => {
  const entry = (file: string): string =>
    `\n  - file: '${file}'\n    test: '[AC-1] a'\n    reason: structural, holds for the old data too`;
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'ops/tasks/X1-02a.yaml': good({
      id: 'X1-02a',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      red_exempt: entry('test/spec/demo/rules.test.ts'),
    }),
    // Outside test_paths; not a rule-test file; no rule-test author.
    'ops/tasks/X1-02b.yaml': good({
      id: 'X1-02b',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      red_exempt: entry('test/spec/other/rules.test.ts') + entry('test/spec/demo/expected.csv'),
    }),
    'ops/tasks/X1-02c.yaml': good({
      id: 'X1-02c',
      impl: 'claude',
      tester: 'none',
      red_exempt: entry('test/spec/demo/rules.test.ts'),
    }),
  });
  try {
    expect(checkTask('X1-02a', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02a', root).red_exempt).toEqual([
      {
        file: 'test/spec/demo/rules.test.ts',
        test: '[AC-1] a',
        reason: 'structural, holds for the old data too',
      },
    ]);
    expect(checkTask('X1-02b', opts('RV1'))).toEqual([
      `red_exempt: "test/spec/other/rules.test.ts" is not inside the task's test_paths`,
      'red_exempt: "test/spec/demo/expected.csv" is not a rule-test file (*.test.ts)',
    ]);
    expect(checkTask('X1-02c', opts('RV1'))).toContain(
      'red_exempt: a task without a rule-test author (tester: none) has no red run to exempt from',
    );
  } finally {
    for (const id of ['X1-02a', 'X1-02b', 'X1-02c']) removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
});

it('[CT-06zxe] expected_values name rule-test files inside test_paths of a task with a rule-test author; the section is not counted in the line limit', () => {
  const entry = (file: string, i = 0): string =>
    `\n  - file: '${file}'\n    helper: onlyAnomaly\n    from: '    diff_fen: AMOUNT${i},'\n    to: '    diff_fen: -AMOUNT${i},'`;
  const entries = (n: number): string =>
    Array.from({ length: n }, (_, i) => entry('test/spec/demo/rules.test.ts', i)).join('');
  const body = (fields: Record<string, string>): string => {
    const base = good({
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      ...fields,
    });
    return `${'# padding\n'.repeat(ADVISED_TASK_LINES - countedLines(base))}${base}`;
  };
  // A body of exactly ADVISED_TASK_LINES lines plus 20 entries (80 more lines).
  const full = body({ id: 'X1-02ea', expected_values: entries(20) });
  expect(countedLines(full)).toBe(ADVISED_TASK_LINES);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'ops/tasks/X1-02ea.yaml': full,
    // 21 entries: over the section's own limit.
    'ops/tasks/X1-02eb.yaml': body({ id: 'X1-02eb', expected_values: entries(21) }),
    // Outside test_paths; not a rule-test file.
    'ops/tasks/X1-02ec.yaml': good({
      id: 'X1-02ec',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      expected_values: entry('test/spec/other/rules.test.ts') + entry('test/spec/demo/kit.ts'),
    }),
    // No rule-test author.
    'ops/tasks/X1-02ed.yaml': good({
      id: 'X1-02ed',
      impl: 'claude',
      tester: 'none',
      expected_values: entry('test/spec/demo/rules.test.ts'),
    }),
  });
  try {
    expect(checkTask('X1-02ea', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02ea', root).expected_values[0]).toEqual({
      file: 'test/spec/demo/rules.test.ts',
      helper: 'onlyAnomaly',
      from: '    diff_fen: AMOUNT0,',
      to: '    diff_fen: -AMOUNT0,',
    });
    expect(checkTask('X1-02eb', opts('RV1')).join('\n')).toContain(
      'expected_values: 21 entries, the limit is 20',
    );
    expect(checkTask('X1-02ec', opts('RV1'))).toEqual([
      `expected_values: "test/spec/other/rules.test.ts" is not inside the task's test_paths`,
      'expected_values: "test/spec/demo/kit.ts" is not a rule-test file (*.test.ts)',
    ]);
    expect(checkTask('X1-02ed', opts('RV1'))).toContain(
      'expected_values: a task without a rule-test author (tester: none) has no red run to register them for',
    );
  } finally {
    for (const id of ['X1-02ea', 'X1-02eb', 'X1-02ec', 'X1-02ed'])
      removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
  expect(
    countedLines(
      "id: X\nexpected_values:\n  - file: a\n    helper: h\n    from: 'a: 1'\n    to: 'a: 2'\n# c\nstatus: todo\n",
    ),
  ).toBe(3);
});

it('[CT-06zzzc] red_exempt_outside names rule-test files of test_paths that exist at the base, with declarations, of a task with a rule-test author; not counted in the line limit', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const outside = (file: string): string =>
    `\n  - file: '${file}'\n    reason: import added, a row group taken out of the table`;
  const exempt = (file: string): string =>
    `\n  - file: '${file}'\n    test: '[AC-1] a'\n    reason: structural, holds for the old data too`;
  const body = (fields: Record<string, string>): string => {
    const base = good({
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      ...fields,
    });
    return `${'# padding\n'.repeat(ADVISED_TASK_LINES - countedLines(base))}${base}`;
  };
  // A body of exactly ADVISED_TASK_LINES lines plus both sections (not counted).
  const many = Array.from({ length: 20 }, (_, i) => outside(`test/spec/demo/r${i}.test.ts`)).join(
    '',
  );
  const full = body({
    id: 'X1-02fa',
    red_exempt: exempt(RULES),
    red_exempt_outside: outside(RULES),
  });
  expect(countedLines(full)).toBe(ADVISED_TASK_LINES);
  expect(countedLines(`id: X\nred_exempt_outside:${many}\nstatus: todo\n`)).toBe(2);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    // The base (the trusted root this check reads) has the rule-test file and a directory.
    [RULES]: "import { it } from 'vitest';\n",
    'test/spec/demo/dir.test.ts/x.txt': 'x',
    'ops/tasks/X1-02fa.yaml': full,
    // Not at the base (a new file); a directory; outside test_paths; not a rule-test file.
    'ops/tasks/X1-02fb.yaml': good({
      id: 'X1-02fb',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      red_exempt:
        exempt('test/spec/demo/new.test.ts') +
        exempt('test/spec/demo/dir.test.ts') +
        exempt('test/spec/demo/kit.ts'),
      red_exempt_outside:
        outside('test/spec/demo/new.test.ts') +
        outside('test/spec/demo/dir.test.ts') +
        outside('test/spec/other/rules.test.ts') +
        outside('test/spec/demo/kit.ts'),
    }),
    // No red_exempt declaration for the file; no rule-test author.
    'ops/tasks/X1-02fc.yaml': good({
      id: 'X1-02fc',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      red_exempt_outside: outside(RULES),
    }),
    'ops/tasks/X1-02fd.yaml': good({
      id: 'X1-02fd',
      impl: 'claude',
      tester: 'none',
      red_exempt_outside: outside(RULES),
    }),
  });
  try {
    expect(checkTask('X1-02fa', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02fa', root).red_exempt_outside).toEqual([
      { file: RULES, reason: 'import added, a row group taken out of the table' },
    ]);
    const fb = checkTask('X1-02fb', opts('RV1'));
    expect(fb).toContain(
      'red_exempt_outside: "test/spec/demo/new.test.ts" does not exist at the base (the trusted root): only a rule-test file that existed before the task can keep its declared exemptions',
    );
    expect(fb).toContain(
      'red_exempt_outside: "test/spec/demo/dir.test.ts" does not exist at the base (the trusted root): only a rule-test file that existed before the task can keep its declared exemptions',
    );
    expect(fb).toContain(
      `red_exempt_outside: "test/spec/other/rules.test.ts" is not inside the task's test_paths`,
    );
    expect(fb).toContain(
      'red_exempt_outside: "test/spec/demo/kit.ts" is not a rule-test file (*.test.ts)',
    );
    expect(checkTask('X1-02fc', opts('RV1'))).toEqual([
      `red_exempt_outside: "${RULES}" has no red_exempt or red_exempt_rows declaration: there is nothing for the entry to apply`,
    ]);
    expect(checkTask('X1-02fd', opts('RV1'))).toContain(
      'red_exempt_outside: a task without a rule-test author (tester: none) has no red run to exempt from',
    );
  } finally {
    for (const id of ['X1-02fa', 'X1-02fb', 'X1-02fc', 'X1-02fd'])
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    removeDir(`${root}/test`);
  }
});

it('[CT-06zzze] red_exempt_rows name rule-test files of test_paths that exist at the base, of a task with a rule-test author; not counted in the line limit', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const row = (file: string, test = '[AC-1] source %s'): string =>
    `\n  - file: '${file}'\n    test: '${test}'\n    reason: the kept rows are the base cases`;
  const base = good({
    id: 'X1-02ga',
    impl: 'claude',
    tester: 'codex',
    test_paths: "\n  - 'test/spec/demo/**'",
    red_exempt_rows: row(RULES, '[AC-1] a') + row(RULES, '[AC-1] b'),
    red_exempt_outside: `\n  - file: '${RULES}'\n    reason: an import follows the new helper`,
  });
  // A body of exactly ADVISED_TASK_LINES lines plus both sections (not counted).
  const full = `${'# padding\n'.repeat(ADVISED_TASK_LINES - countedLines(base))}${base}`;
  expect(countedLines(full)).toBe(ADVISED_TASK_LINES);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [RULES]: "import { it } from 'vitest';\n",
    'test/spec/demo/dir.test.ts/x.txt': 'x',
    // Rows only, with red_exempt_outside on the same file (no red_exempt needed there).
    'ops/tasks/X1-02ga.yaml': full,
    // Not at the base (a new file); a directory; outside test_paths; not a rule-test file.
    'ops/tasks/X1-02gb.yaml': good({
      id: 'X1-02gb',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      red_exempt_rows:
        row('test/spec/demo/new.test.ts') +
        row('test/spec/demo/dir.test.ts') +
        row('test/spec/other/rules.test.ts') +
        row('test/spec/demo/kit.ts'),
    }),
    'ops/tasks/X1-02gc.yaml': good({
      id: 'X1-02gc',
      impl: 'claude',
      tester: 'none',
      red_exempt_rows: row(RULES),
    }),
  });
  try {
    expect(checkTask('X1-02ga', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02ga', root).red_exempt_rows).toEqual([
      { file: RULES, test: '[AC-1] a', reason: 'the kept rows are the base cases' },
      { file: RULES, test: '[AC-1] b', reason: 'the kept rows are the base cases' },
    ]);
    expect(checkTask('X1-02gb', opts('RV1'))).toEqual([
      'red_exempt_rows: "test/spec/demo/new.test.ts" does not exist at the base (the trusted root): only a table of a rule-test file that existed before the task can keep rows',
      'red_exempt_rows: "test/spec/demo/dir.test.ts" does not exist at the base (the trusted root): only a table of a rule-test file that existed before the task can keep rows',
      `red_exempt_rows: "test/spec/other/rules.test.ts" is not inside the task's test_paths`,
      'red_exempt_rows: "test/spec/demo/kit.ts" is not a rule-test file (*.test.ts)',
    ]);
    expect(checkTask('X1-02gc', opts('RV1'))).toContain(
      'red_exempt_rows: a task without a rule-test author (tester: none) has no red run to exempt from',
    );
  } finally {
    for (const id of ['X1-02ga', 'X1-02gb', 'X1-02gc']) removeDir(`${root}/ops/tasks/${id}.yaml`);
    removeDir(`${root}/test`);
  }
  expect(
    countedLines(`id: X\nred_exempt_rows:${row(RULES)}${row(RULES, 'b')}\nstatus: todo\n`),
  ).toBe(2);
});

it('[CT-06zzzg] modify_existing names rule-test files of the task that exist at the base; tester none allowed (files in paths); not counted in the line limit', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const entry = (file: string, test = '[AC-1] a', reason = 'tighten_only'): string =>
    `\n  - file: '${file}'\n    test: '${test}'\n    reason: ${reason}\n    ruling: D10-701\n    note: the expectation is unchanged, it now fails by assertion`;
  // tester none (FU-B209R-FLAKE, B2-09v): no test_paths, the file inside paths.
  const none = good({
    id: 'X1-02ha',
    type: 'test-change',
    impl: 'claude',
    tester: 'none',
    paths: `\n  - '${RULES}'`,
    modify_existing: entry(RULES, '[AC-1] a') + entry(RULES, '[AC-1] b', 'flake_fix'),
  });
  // A body of exactly ADVISED_TASK_LINES lines plus the section (not counted).
  const full = `${'# padding\n'.repeat(ADVISED_TASK_LINES - countedLines(none))}${none}`;
  expect(countedLines(full)).toBe(ADVISED_TASK_LINES);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [RULES]: "import { it } from 'vitest';\n",
    'test/spec/demo/dir.test.ts/x.txt': 'x',
    'apps/api/src/demo.test.ts': 'x',
    'ops/tasks/X1-02ha.yaml': full,
    // A task with a rule-test author: inside test_paths.
    'ops/tasks/X1-02hb.yaml': good({
      id: 'X1-02hb',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      modify_existing: entry(RULES),
    }),
    // Not at the base (a new file); a directory; outside test_paths; not a rule-test file.
    'ops/tasks/X1-02hc.yaml': good({
      id: 'X1-02hc',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      modify_existing:
        entry('test/spec/demo/new.test.ts') +
        entry('test/spec/demo/dir.test.ts') +
        entry('test/spec/other/rules.test.ts') +
        entry('test/spec/demo/kit.ts'),
    }),
    // tester none: a file outside paths; a file of paths outside the rule-test assets.
    'ops/tasks/X1-02hd.yaml': good({
      id: 'X1-02hd',
      type: 'test-change',
      impl: 'claude',
      tester: 'none',
      paths: "\n  - 'apps/api/src/**'",
      modify_existing: entry(RULES) + entry('apps/api/src/demo.test.ts'),
    }),
    // A task with a rule-test author: a file inside paths but not test_paths is refused.
    'ops/tasks/X1-02he.yaml': good({
      id: 'X1-02he',
      impl: 'claude',
      tester: 'codex',
      paths: `\n  - '${RULES}'`,
      test_paths: "\n  - 'test/spec/other/**'",
      modify_existing: entry(RULES),
    }),
    // The same test twice; over the cap shared with red_exempt (parseTaskFile).
    'ops/tasks/X1-02hf.yaml': good({
      id: 'X1-02hf',
      type: 'test-change',
      impl: 'claude',
      tester: 'none',
      paths: `\n  - '${RULES}'`,
      modify_existing: entry(RULES) + entry(RULES),
    }),
    'ops/tasks/X1-02hg.yaml': good({
      id: 'X1-02hg',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      modify_existing: Array.from({ length: 151 }, (_, i) => entry(RULES, `[AC-${i}] m`)).join(''),
      red_exempt: Array.from(
        { length: 150 },
        (_, i) =>
          `\n  - file: '${RULES}'\n    test: '[AC-${i}] e'\n    reason: unchanged structural test`,
      ).join(''),
    }),
  });
  try {
    expect(checkTask('X1-02hf', opts('RV1')).join('\n')).toContain(
      `modify_existing[1]: "${RULES} > [AC-1] a" is declared twice`,
    );
    expect(checkTask('X1-02hg', opts('RV1')).join('\n')).toContain(
      'modify_existing: 301 entries together with red_exempt, the limit is 300',
    );
    expect(checkTask('X1-02ha', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02ha', root).modify_existing).toEqual([
      {
        file: RULES,
        test: '[AC-1] a',
        reason: 'tighten_only',
        ruling: 'D10-701',
        note: 'the expectation is unchanged, it now fails by assertion',
      },
      {
        file: RULES,
        test: '[AC-1] b',
        reason: 'flake_fix',
        ruling: 'D10-701',
        note: 'the expectation is unchanged, it now fails by assertion',
      },
    ]);
    expect(checkTask('X1-02hb', opts('RV1'))).toEqual([]);
    expect(checkTask('X1-02hc', opts('RV1'))).toEqual([
      'modify_existing: "test/spec/demo/new.test.ts" does not exist at the base (the trusted root): only a frozen test of a rule-test file that existed before the task can be changed',
      'modify_existing: "test/spec/demo/dir.test.ts" does not exist at the base (the trusted root): only a frozen test of a rule-test file that existed before the task can be changed',
      `modify_existing: "test/spec/other/rules.test.ts" is not inside the task's test_paths`,
      'modify_existing: "test/spec/demo/kit.ts" is not a rule-test file (*.test.ts)',
    ]);
    expect(checkTask('X1-02hd', opts('RV1'))).toEqual([
      `modify_existing: "${RULES}" is not inside the task's paths (tester: none)`,
      'modify_existing: "apps/api/src/demo.test.ts" is not a rule-test asset (class 1 of tools/guard/protected-paths.json)',
    ]);
    expect(checkTask('X1-02he', opts('RV1'))).toEqual([
      `modify_existing: "${RULES}" is not inside the task's test_paths`,
    ]);
  } finally {
    for (const id of [
      'X1-02ha',
      'X1-02hb',
      'X1-02hc',
      'X1-02hd',
      'X1-02he',
      'X1-02hf',
      'X1-02hg',
    ]) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
    removeDir(`${root}/test`);
    removeDir(`${root}/apps`);
  }
  expect(
    countedLines(`id: X\nmodify_existing:${entry(RULES)}${entry(RULES, 'b')}\nstatus: todo\n`),
  ).toBe(2);
});

it('[CT-06zzzzw] modify_existing rule_change: every br id must be in the task refs; check names the entry and the BR id', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const entry = (test: string, reason: string, br: string | null): string =>
    `\n  - file: '${RULES}'\n    test: '${test}'\n    reason: ${reason}\n    ruling: D10-1297\n    note: the rule changed, the test follows the new rule${br === null ? '' : `\n    br: ${br}`}`;
  const ledger = (id: string, entries: string): string =>
    good({
      id,
      type: 'test-change',
      impl: 'claude',
      tester: 'none',
      paths: `\n  - '${RULES}'`,
      modify_existing: entries,
    });
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [RULES]: "import { it } from 'vitest';\n",
    // Every br id in refs (refs: [BR-DEMO-01]), next to a tighten_only entry without br.
    'ops/tasks/X1-02hw.yaml': ledger(
      'X1-02hw',
      entry('[AC-1] a', 'rule_change', '[BR-DEMO-01]') + entry('[AC-1] b', 'tighten_only', null),
    ),
    // One id in refs, one not.
    'ops/tasks/X1-02hx.yaml': ledger(
      'X1-02hx',
      entry('[AC-1] a', 'rule_change', '[BR-DEMO-01, BR-DEMO-02]'),
    ),
    // The second entry's only id is not in refs.
    'ops/tasks/X1-02hy.yaml': ledger(
      'X1-02hy',
      entry('[AC-1] a', 'rule_change', '[BR-DEMO-01]') +
        entry('[AC-1] b', 'rule_change', '[BR-DEMO-03]'),
    ),
    // A task without refs at all.
    'ops/tasks/X1-02hz.yaml': ledger('X1-02hz', entry('[AC-1] a', 'rule_change', '[BR-DEMO-01]'))
      .replace('refs: [BR-DEMO-01]', 'refs: []')
      .replace(`refs_hash:\n  BR-DEMO-01: ${HASH}`, 'refs_hash: {}'),
  });
  try {
    expect(checkTask('X1-02hw', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02hw', root).modify_existing).toMatchObject([
      { test: '[AC-1] a', reason: 'rule_change', br: ['BR-DEMO-01'] },
      { test: '[AC-1] b', reason: 'tighten_only' },
    ]);
    const one = checkTask('X1-02hx', opts('RV1'));
    expect(one).toHaveLength(1);
    expect(one[0]).toContain('modify_existing[0]');
    expect(one[0]).toContain('BR-DEMO-02');
    const second = checkTask('X1-02hy', opts('RV1'));
    expect(second).toHaveLength(1);
    expect(second[0]).toContain('modify_existing[1]');
    expect(second[0]).toContain('BR-DEMO-03');
    const noRefs = checkTask('X1-02hz', opts('RV1'));
    expect(noRefs).toHaveLength(1);
    expect(noRefs[0]).toContain('modify_existing[0]');
    expect(noRefs[0]).toContain('BR-DEMO-01');
  } finally {
    for (const id of ['X1-02hw', 'X1-02hx', 'X1-02hy', 'X1-02hz']) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
    removeDir(`${root}/test`);
  }
});

it('[CT-06zzzzzb] a rule_change br id not in refs is a parseTaskFile problem: check reports it once, as the invalid ledger, and loadTask refuses the ledger', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const entry = (test: string, br: string): string =>
    `\n  - file: '${RULES}'\n    test: '${test}'\n    reason: rule_change\n    ruling: D10-1297\n    note: the rule changed, the test follows the new rule\n    br: ${br}`;
  const ledger = (id: string, entries: string): string =>
    good({
      id,
      type: 'test-change',
      impl: 'claude',
      tester: 'none',
      paths: `\n  - '${RULES}'`,
      modify_existing: entries,
    });
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [RULES]: "import { it } from 'vitest';\n",
    // refs: [BR-DEMO-01]; the entry also follows BR-DEMO-02.
    'ops/tasks/X1-02ia.yaml': ledger('X1-02ia', entry('[AC-1] a', '[BR-DEMO-01, BR-DEMO-02]')),
    // The second entry's only id is not in refs.
    'ops/tasks/X1-02ib.yaml': ledger(
      'X1-02ib',
      entry('[AC-1] a', '[BR-DEMO-01]') + entry('[AC-1] b', '[BR-DEMO-03]'),
    ),
    // Every id in refs: a valid ledger.
    'ops/tasks/X1-02ic.yaml': ledger('X1-02ic', entry('[AC-1] a', '[BR-DEMO-01]')),
  });
  const count = (text: string, needle: string): number => text.split(needle).length - 1;
  try {
    const one = checkTask('X1-02ia', opts('RV1'));
    // One problem: the whole ledger is refused by parseTaskFile (check stops there).
    expect(one).toHaveLength(1);
    expect(one[0]).toContain('X1-02ia.yaml: invalid task file');
    expect(one[0]).toContain('BR-DEMO-02');
    // The br problem is said once, not once by parseTaskFile and again by check.
    expect(count(one.join('\n'), 'modify_existing[0].br:')).toBe(1);
    expect(one.join('\n')).not.toContain('modify_existing[1]');
    expect(() => loadTask('X1-02ia', root)).toThrow(/modify_existing\[0\]\.br: [^\n]*BR-DEMO-02/);

    const second = checkTask('X1-02ib', opts('RV1'));
    expect(second).toHaveLength(1);
    expect(second[0]).toContain('X1-02ib.yaml: invalid task file');
    expect(count(second.join('\n'), 'modify_existing[1].br:')).toBe(1);
    expect(second.join('\n')).not.toContain('modify_existing[0].br:');
    expect(second[0]).toContain('BR-DEMO-03');
    expect(() => loadTask('X1-02ib', root)).toThrow(/modify_existing\[1\]\.br: [^\n]*BR-DEMO-03/);

    // The same ledger with every id in refs passes check and loads.
    expect(checkTask('X1-02ic', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-02ic', root).modify_existing).toMatchObject([
      { test: '[AC-1] a', reason: 'rule_change', br: ['BR-DEMO-01'] },
    ]);
  } finally {
    for (const id of ['X1-02ia', 'X1-02ib', 'X1-02ic']) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
    removeDir(`${root}/test`);
  }
});

it('[ops/approvals.yaml id 19] test_paths stay inside the rule-test assets of a task with a tester', () => {
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**', 'specs/commission-examples.csv'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    // A new ledger (not on the switch-baseline list) with a rule-test author and no test_paths.
    'ops/tasks/X1-01n.yaml': good({ id: 'X1-01n', tester: 'codex', impl: 'claude' }),
    // A new ledger with the old roles (CR3-03).
    'ops/tasks/X1-01o.yaml': good({
      id: 'X1-01o',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    'ops/tasks/X1-01k.yaml': good({
      id: 'X1-01k',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'\n  - 'test/properties/demo/*.test.ts'",
    }),
    'ops/tasks/X1-01l.yaml': good({
      id: 'X1-01l',
      impl: 'claude',
      tester: 'codex',
      test_paths:
        "\n  - 'packages/demo/src/**'\n  - 'test/sp*'\n  - 'specs/commission-examples.csv'",
    }),
    'ops/tasks/X1-01m.yaml': good({
      id: 'X1-01m',
      impl: 'claude',
      tester: 'none',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
  });
  try {
    expect(checkTask('X1-01k', opts('RV1'))).toEqual([]);
    expect(loadTask('X1-01k', root).test_paths).toEqual([
      'test/spec/demo/**',
      'test/properties/demo/*.test.ts',
    ]);
    // An older ledger without the field still parses (test_paths: []).
    expect(loadTask('X1-01', root).test_paths).toEqual([]);
    expect(checkTask('X1-01l', opts('RV1'))).toEqual([
      'test_paths: "packages/demo/src/**" is not inside the rule-test assets (class 1 of tools/guard/protected-paths.json)',
      'test_paths: "test/sp*" is not inside the rule-test assets (class 1 of tools/guard/protected-paths.json)',
    ]);
    expect(checkTask('X1-01m', opts('RV1')).join('\n')).toContain(
      'a task without a rule-test author (tester: none) has no test_paths',
    );
    // CR2-02: a new task that omits test_paths is refused; a switch-baseline ledger is not.
    expect(checkTask('X1-01n', opts('RV1')).join('\n')).toContain(
      'test_paths: required for a task with a rule-test author (tester: codex)',
    );
    expect(checkTask('X1-01', opts('RV1'))).toEqual([]);
    // CR3-03: a new ledger cannot take the old roles; a legacy one keeps them.
    expect(checkTask('X1-01o', opts('RV1'))).toEqual([
      'impl: must be claude for a task written after the switch of 2026-10-05 (a Codex handover is recorded at run time, not in the ledger)',
      'tester: must be codex or none for a task written after the switch of 2026-10-05',
    ]);
    expect(checkTask('X1-01e', opts('RV1'))).toEqual([]);
  } finally {
    for (const id of ['X1-01k', 'X1-01l', 'X1-01m', 'X1-01n', 'X1-01o']) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
  }
});

// A stand-in for the trusted guard: one report per set, counting the calls.
function countingGuard(): {
  manyCalls: string[][][];
  oneCalls: string[][];
  many: (sets: readonly (readonly string[])[]) => RiskReport[];
  one: (paths: readonly string[]) => RiskReport;
} {
  const report = (paths: readonly string[]): RiskReport => ({
    risk: paths.some((p) => p.startsWith('apps/')) ? 'RV1' : 'RV0',
    ask: false,
    paths: paths.map((path) => ({ path, risk: 'RV0', rule: null, protected: null })),
  });
  const g = {
    manyCalls: [] as string[][][],
    oneCalls: [] as string[][],
    many: (sets: readonly (readonly string[])[]) => {
      g.manyCalls.push(sets.map((s) => [...s]));
      return sets.map(report);
    },
    one: (paths: readonly string[]) => {
      g.oneCalls.push([...paths]);
      return report(paths);
    },
  };
  return g;
}

it('batchRisk asks the guard once for all distinct sets and hands back its report per set', () => {
  const g = countingGuard();
  const lookup = batchRisk([['docs/a.md'], ['apps/x/**', 'docs/a.md'], ['docs/a.md']], g);
  expect(lookup(['apps/x/**', 'docs/a.md'])).toEqual(g.one(['apps/x/**', 'docs/a.md']));
  expect(lookup(['docs/a.md']).risk).toBe('RV0');
  expect(g.manyCalls).toEqual([[['docs/a.md'], ['apps/x/**', 'docs/a.md']]]);
  // A set the batch was not asked about goes to the guard on its own.
  g.oneCalls.length = 0;
  expect(lookup(['apps/y/**']).risk).toBe('RV1');
  expect(g.oneCalls).toEqual([['apps/y/**']]);
});

it('batchRisk asks every set on its own when the combined call fails or is not one report per set', () => {
  for (const broken of [
    () => {
      throw new Error('guard failed');
    },
    () => [] as RiskReport[],
  ]) {
    const g = countingGuard();
    const reasons: string[] = [];
    const lookup = batchRisk([['docs/a.md'], ['apps/x/**']], {
      many: broken,
      one: g.one,
      onFallback: (r) => reasons.push(r),
    });
    expect(lookup(['docs/a.md']).risk).toBe('RV0');
    expect(lookup(['apps/x/**']).risk).toBe('RV1');
    expect(g.oneCalls).toEqual([['docs/a.md'], ['apps/x/**']]);
    expect(reasons).toHaveLength(1);
  }
});

it('checkTasks asks the guard once, for the implementation tasks only', () => {
  const own = scratchDir('task-batch');
  writeFiles(own, {
    'ops/tasks/X1-01.yaml': good(),
    'ops/tasks/X1-01a.yaml': good({ id: 'X1-01a', paths: "\n  - 'apps/x/**'" }),
    'ops/tasks/X1-01b.yaml': good({ id: 'X1-01b', type: 'migration', paths: "\n  - 'db/m/**'" }),
    'ops/tasks/X1-01c.yaml': good({ id: 'X1-01c', type: 'contract', paths: "\n  - 'docs/x/**'" }),
  });
  try {
    const g = countingGuard();
    const ids = ['X1-01', 'X1-01a', 'X1-01b', 'X1-01c'];
    const results = checkTasks(ids, { root: own, spec, riskSets: g.many, risk: g.one });
    expect(results.map((r) => r.id)).toEqual(ids);
    expect(g.manyCalls).toEqual([[['packages/demo/src/**'], ['apps/x/**'], ['db/m/**']]]);
    expect(g.oneCalls).toEqual([]);
  } finally {
    removeDir(own);
  }
});

it('shows a task together with its computed risk', () => {
  const view = showTask('X1-01', opts('RV1'));
  expect(view.id).toBe('X1-01');
  expect(view.risk).toBe('RV1');
  expect(view.risk_paths).toEqual([
    { path: 'packages/demo/src/**', risk: 'RV1', rule: null, protected: null },
  ]);
});

// The cases below use the real ledger, the real guard and the planning repository at SPEC_REF.

// The whole ledger (over 1000 tasks) takes 24–30 s on a loaded test machine; D10-438 gives this
// one case 90 s.
const LEDGER_CHECK_TIMEOUT = 90_000;

it(
  'the real ledger passes `task.ts check`',
  () => {
    const res = runCli('task.ts', ['check', '--json']);
    expect(res.stderr).toContain('台账检查通过');
    expect(res.status).toBe(0);
    const doc = JSON.parse(res.stdout) as { ok: boolean; tasks: { id: string }[] };
    expect(doc.ok).toBe(true);
    expect(doc.tasks.map((t) => t.id)).toEqual(listTaskIds());
  },
  LEDGER_CHECK_TIMEOUT,
);

it(
  '`task.ts show <id> --json` prints a real task together with its computed risk',
  () => {
    // Whatever the ledger holds today; archived tasks leave it (规划/11 §2.1).
    const id = listTaskIds()[0];
    if (id === undefined) {
      expect(runCli('task.ts', ['show', 'ZZ-99', '--json']).status).toBe(1);
      return;
    }
    const task = loadTask(id);
    const res = runCli('task.ts', ['show', id, '--json']);
    expect(res.status).toBe(0);
    const doc = JSON.parse(res.stdout) as { risk: string; risk_paths: { path: string }[] };
    expect(doc).toMatchObject({ id, impl: task.impl, tester: task.tester, paths: task.paths });
    expect(doc.risk).toMatch(/^RV[012]$/);
    expect(doc.risk_paths.map((p) => p.path)).toEqual(task.paths);
    // The money package is funds code: never below RV2 (规划/11 §1.1).
    if (task.paths.some((p) => p.startsWith('packages/money/'))) expect(doc.risk).toBe('RV2');
  },
  CLI_TIMEOUT,
);

it(
  'rejects bad usage with exit code 2',
  () => {
    expect(runCli('task.ts', ['show', 'B2-01a']).status).toBe(2);
    expect(runCli('task.ts', ['check', '../etc']).status).toBe(2);
    expect(runCli('task.ts', ['frobnicate']).status).toBe(2);
  },
  CLI_TIMEOUT,
);

it('[ops/approvals.yaml id 23] a listed row and its split tasks may name impl: codex with tester: claude; nothing else changes', () => {
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'tools/guard/codex-impl-tasks.json': JSON.stringify({
      approval: 23,
      tasks: ['X1-02'],
      forbidden_paths: ['packages/money/**', 'db/**', 'apps/api/src/modules/commission/**'],
    }),
    'ops/tasks/X1-02i.yaml': good({
      id: 'X1-02i',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/**'",
    }),
    // Listed, Codex-first pair, but reaching a forbidden path or not an impl task (S2-1).
    'ops/tasks/X1-02g.yaml': good({
      id: 'X1-02g',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'packages/money/src/**'",
    }),
    'ops/tasks/X1-02h.yaml': good({
      id: 'X1-02h',
      type: 'migration',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'db/migrations/**'",
    }),
    // Listed row X1-02, split task with the Codex-first pair.
    'ops/tasks/X1-02c.yaml': good({
      id: 'X1-02c',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    // Listed row, but the pair is not the Codex-first one.
    'ops/tasks/X1-02d.yaml': good({
      id: 'X1-02d',
      impl: 'codex',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    // Listed row, Codex-first pair, but no test_paths: Claude's rule tests still need them.
    'ops/tasks/X1-02e.yaml': good({ id: 'X1-02e', impl: 'codex', tester: 'claude' }),
    // Listed row keeping the default split is still fine (a withdrawn exception, 规划/11 §2.5).
    'ops/tasks/X1-02f.yaml': good({
      id: 'X1-02f',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    // Row X1-01 is not listed: the Codex-first pair stays refused.
    'ops/tasks/X1-01p.yaml': good({
      id: 'X1-01p',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
  });
  try {
    expect(checkTask('X1-02c', opts('RV2'))).toEqual([]);
    expect(checkTask('X1-02c', opts('RV1'))).toEqual([]);
    expect(checkTask('X1-02d', opts('RV1'))).toEqual([
      'impl: must be claude for a task written after the switch of 2026-10-05 (a Codex handover is recorded at run time, not in the ledger)',
    ]);
    expect(checkTask('X1-02e', opts('RV1')).join('\n')).toContain(
      'test_paths: required for a task with a rule-test author (tester: claude)',
    );
    expect(checkTask('X1-02f', opts('RV2'))).toEqual([]);
    expect(checkTask('X1-01p', opts('RV1'))).toEqual([
      'impl: must be claude for a task written after the switch of 2026-10-05 (a Codex handover is recorded at run time, not in the ledger)',
      'tester: must be codex or none for a task written after the switch of 2026-10-05',
    ]);
    expect(checkTask('X1-02g', opts('RV2'))).toEqual([
      'paths: "packages/money/src/**" reaches "packages/money/**", which stays with the default split (ops/approvals.yaml id 19), not a Codex implementation',
    ]);
    // A glob that may reach a forbidden module is refused too.
    expect(checkTask('X1-02i', opts('RV2')).join('\n')).toContain(
      'reaches "apps/api/src/modules/commission/**"',
    );
    const migration = checkTask('X1-02h', opts('RV2')).join('\n');
    expect(migration).toContain(
      'a Codex implementation (tools/guard/codex-impl-tasks.json) is for type impl only, not migration',
    );
    expect(migration).toContain('paths: "db/migrations/**" reaches "db/**"');
    // Without forbidden_paths the list lets nothing through (fail-closed).
    writeFiles(root, {
      'tools/guard/codex-impl-tasks.json': JSON.stringify({ approval: 23, tasks: ['X1-02'] }),
    });
    expect(checkTask('X1-02c', opts('RV1')).join('\n')).toContain('has no forbidden_paths');
    // A broken list lists nothing (fail-closed).
    writeFiles(root, { 'tools/guard/codex-impl-tasks.json': '{ broken' });
    expect(checkTask('X1-02c', opts('RV1')).join('\n')).toContain('impl: must be claude');
  } finally {
    for (const id of [
      'X1-02c',
      'X1-02d',
      'X1-02e',
      'X1-02f',
      'X1-02g',
      'X1-02h',
      'X1-02i',
      'X1-01p',
    ]) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
    removeDir(`${root}/tools/guard/codex-impl-tasks.json`);
  }
});

it('[ops/approvals.yaml id 31] mechanical_paths: only on a Codex implementation ledger, only the listed files, outside forbidden_paths', () => {
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'tools/guard/codex-impl-tasks.json': JSON.stringify({
      approval: 23,
      tasks: ['X1-02'],
      forbidden_paths: ['contracts/**', 'packages/contracts-ts/**'],
      mechanical_paths: [
        'contracts/openapi.yaml',
        'packages/contracts-ts/src/openapi.gen.ts',
        'apps/api/src/modules/platform/validation/route-schemas.gen.ts',
      ],
    }),
    // Codex implementation with the contract and generated files as mechanical paths: the
    // whitelist accepts them; since CT-06zxd the missing planned-operations.gen.ts is reported.
    'ops/tasks/X1-02m.yaml': good({
      id: 'X1-02m',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/modules/content/**'",
      mechanical_paths:
        "\n  - 'contracts/openapi.yaml'\n  - 'packages/contracts-ts/src/openapi.gen.ts'\n  - 'apps/api/src/modules/platform/validation/route-schemas.gen.ts'",
    }),
    // A mechanical path not on the list, or a wider glob over the contracts.
    'ops/tasks/X1-02n.yaml': good({
      id: 'X1-02n',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/modules/content/**'",
      mechanical_paths: "\n  - 'contracts/**'\n  - 'apps/api/src/modules/content/a.ts'",
    }),
    // The contract in paths is still refused for a Codex implementation.
    'ops/tasks/X1-02o.yaml': good({
      id: 'X1-02o',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/modules/content/**'\n  - 'contracts/openapi.yaml'",
    }),
    // A Claude implementation names the files in paths, not mechanical_paths.
    'ops/tasks/X1-01q.yaml': good({
      id: 'X1-01q',
      impl: 'claude',
      tester: 'codex',
      test_paths: "\n  - 'test/spec/demo/**'",
      mechanical_paths: "\n  - 'contracts/openapi.yaml'",
    }),
  });
  try {
    expect(checkTask('X1-02m', opts('RV1'))).toEqual([
      'mechanical_paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: packages/contracts-ts/src/planned-operations.gen.ts',
    ]);
    expect(checkTask('X1-02n', opts('RV1'))).toEqual([
      'mechanical_paths: "contracts/**" is not one of the mechanical_paths of tools/guard/codex-impl-tasks.json (ops/approvals.yaml id 31)',
      'mechanical_paths: "apps/api/src/modules/content/a.ts" is not one of the mechanical_paths of tools/guard/codex-impl-tasks.json (ops/approvals.yaml id 31)',
      'mechanical_paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: packages/contracts-ts/src/planned-operations.gen.ts',
    ]);
    expect(checkTask('X1-02o', opts('RV1'))).toEqual([
      'paths: "contracts/openapi.yaml" reaches "contracts/**", which stays with the default split (ops/approvals.yaml id 19), not a Codex implementation',
      'paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: packages/contracts-ts/src/openapi.gen.ts, apps/api/src/modules/platform/http/auth-routes.gen.ts, apps/api/src/modules/platform/validation/signing-routes.gen.ts, apps/api/src/modules/risk/application/min-version-routes.gen.ts, packages/contracts-ts/src/planned-operations.gen.ts',
    ]);
    expect(checkTask('X1-01q', opts('RV1'))).toEqual([
      'mechanical_paths: only a Codex implementation ledger (tools/guard/codex-impl-tasks.json) names them; a Claude implementation lists those files in paths',
      'mechanical_paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: packages/contracts-ts/src/planned-operations.gen.ts',
    ]);
    // A list without mechanical_paths allows none (fail-closed).
    writeFiles(root, {
      'tools/guard/codex-impl-tasks.json': JSON.stringify({
        approval: 23,
        tasks: ['X1-02'],
        forbidden_paths: ['contracts/**'],
      }),
    });
    expect(checkTask('X1-02m', opts('RV1')).join('\n')).toContain(
      'tools/guard/codex-impl-tasks.json has no mechanical_paths; none is allowed (fail-closed)',
    );
  } finally {
    for (const id of ['X1-02m', 'X1-02n', 'X1-02o', 'X1-01q']) {
      removeDir(`${root}/ops/tasks/${id}.yaml`);
    }
    removeDir(`${root}/tools/guard/codex-impl-tasks.json`);
  }
});

it('[CT-06n] an open ledger whose paths reach contracts/openapi.yaml covers the files regenerated from it', () => {
  const ROUTES =
    "\n  - 'apps/api/src/modules/platform/http/auth-routes.gen.ts'\n  - 'apps/api/src/modules/platform/validation/signing-routes.gen.ts'\n  - 'apps/api/src/modules/risk/application/min-version-routes.gen.ts'";
  const PLANNED = "\n  - 'packages/contracts-ts/src/planned-operations.gen.ts'";
  const contractTask = (id: string, fields: Record<string, string>): string =>
    taskYaml({
      id,
      type: 'contract',
      impl: 'claude',
      tester: 'none',
      refs: '[]',
      refs_hash: '{}',
      ...fields,
    });
  const ids = ['X1-01s', 'X1-01t', 'X1-01u', 'X1-01v', 'X1-01w', 'B1-08l', 'B1-08z'];
  writeFiles(root, {
    // Literal paths: all five generated files listed.
    'ops/tasks/X1-01s.yaml': contractTask('X1-01s', {
      paths: `\n  - 'contracts/openapi.yaml'\n  - 'packages/contracts-ts/src/openapi.gen.ts'${ROUTES}${PLANNED}`,
    }),
    // Globs cover them as well; a glob over contracts/ triggers the rule like the literal path.
    'ops/tasks/X1-01t.yaml': contractTask('X1-01t', {
      paths:
        "\n  - 'contracts/**'\n  - 'packages/contracts-ts/**'\n  - 'apps/api/src/modules/{platform,risk}/**'",
    }),
    // The route tables missing: refused with the list of what to add.
    'ops/tasks/X1-01u.yaml': contractTask('X1-01u', {
      paths:
        "\n  - 'contracts/openapi.yaml'\n  - 'packages/contracts-ts/**'\n  - 'apps/api/src/modules/platform/validation/route-schemas.gen.ts'",
    }),
    // A done ledger is history: not checked.
    'ops/tasks/X1-01v.yaml': contractTask('X1-01v', {
      status: 'done',
      pr: '7',
      paths: "\n  - 'contracts/openapi.yaml'",
    }),
    // No contract in paths: nothing to cover.
    'ops/tasks/X1-01w.yaml': contractTask('X1-01w', { paths: "\n  - 'contracts/README.md'" }),
    // An open ledger of the frozen exemption list, and a sibling that is not on it.
    // (It lists planned-operations.gen.ts: CONTRACT_GENERATED_EXEMPT does not cover that file.)
    'ops/tasks/B1-08l.yaml': contractTask('B1-08l', {
      paths: `\n  - 'contracts/openapi.yaml'${PLANNED}`,
    }),
    'ops/tasks/B1-08z.yaml': contractTask('B1-08z', { paths: "\n  - 'contracts/openapi.yaml'" }),
  });
  const withB1 = memorySpec({
    '规划/08_业务规则/01_DEMO.md': RULES,
    '规划/05_里程碑与任务拆分.md': `${PLAN}| B1-08 | 第三个 |\n`,
  });
  const o: CheckOptions = { root, spec: withB1, risk: fixedRisk('RV1') };
  const message = (missing: readonly string[]): string =>
    `paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: ${missing.join(', ')}`;
  try {
    expect(checkTask('X1-01s', o)).toEqual([]);
    expect(checkTask('X1-01t', o)).toEqual([]);
    // planned-operations.gen.ts is covered by packages/contracts-ts/**; the route tables are not.
    expect(checkTask('X1-01u', o)).toEqual([message(CONTRACT_GENERATED.slice(1, 4))]);
    expect(checkTask('X1-01v', o)).toEqual([]);
    expect(checkTask('X1-01w', o)).toEqual([]);
    expect(checkTask('B1-08l', o)).toEqual([]);
    expect(checkTask('B1-08z', o)).toEqual([message(CONTRACT_GENERATED)]);
    // Only `paths` trigger the route tables and openapi.gen.ts (a mechanical commit only removes
    // planned markers, which leaves them unchanged; CT-06zxd keeps planned-operations.gen.ts, see
    // the next test); `mechanical_paths` still count as coverage.
    expect(
      missingContractGenerated({
        status: 'todo',
        paths: ['apps/api/src/modules/content/**'],
        mechanical_paths: ['contracts/openapi.yaml', PLANNED_OPERATIONS_GENERATED],
      }),
    ).toEqual([]);
    expect(
      missingContractGenerated({
        status: 'todo',
        paths: ['contracts/openapi.yaml', 'apps/api/src/modules/{platform,risk}/**'],
        mechanical_paths: [
          'packages/contracts-ts/src/openapi.gen.ts',
          'packages/contracts-ts/src/planned-operations.gen.ts',
        ],
      }),
    ).toEqual([]);
  } finally {
    for (const id of ids) removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
});

it('[CT-06n] the exemption list is frozen at the open ledgers written before the check', () => {
  // A new ledger never joins it: it lists the generated files instead.
  expect([...CONTRACT_GENERATED_EXEMPT]).toEqual([
    'B1-08l',
    'B1-08m',
    'B1-11e',
    'B1-11j',
    'B1-13d',
    'B1-13h',
    'CT-04b',
    'CT-07a',
    'F1-09d',
    'F1-09e',
    'F1-09f',
  ]);
});

it('[CT-06zxd] planned-operations.gen.ts: required when paths or mechanical_paths reach the contract', () => {
  const contractTask = (id: string, fields: Record<string, string>): string =>
    taskYaml({
      id,
      type: 'contract',
      impl: 'claude',
      tester: 'none',
      refs: '[]',
      refs_hash: '{}',
      ...fields,
    });
  const ALL_BUT_PLANNED =
    "\n  - 'contracts/openapi.yaml'\n  - 'packages/contracts-ts/src/openapi.gen.ts'\n  - 'apps/api/src/modules/{platform,risk}/**'";
  const ids = ['X1-01x', 'X1-01y', 'X1-01z', 'X1-01za', 'B1-08m'];
  writeFiles(root, {
    // A new todo ledger that misses only planned-operations.gen.ts: refused.
    'ops/tasks/X1-01x.yaml': contractTask('X1-01x', { paths: ALL_BUT_PLANNED }),
    // Listed literally: accepted.
    'ops/tasks/X1-01y.yaml': contractTask('X1-01y', {
      paths: `${ALL_BUT_PLANNED}\n  - 'packages/contracts-ts/src/planned-operations.gen.ts'`,
    }),
    // Covered by a glob: accepted.
    'ops/tasks/X1-01z.yaml': contractTask('X1-01z', {
      paths: `${ALL_BUT_PLANNED}\n  - 'packages/contracts-ts/src/*.gen.ts'`,
    }),
    // A done ledger is history: not checked.
    'ops/tasks/X1-01za.yaml': contractTask('X1-01za', {
      status: 'done',
      pr: '7',
      paths: ALL_BUT_PLANNED,
    }),
    // On CONTRACT_GENERATED_EXEMPT, which does not reach planned-operations.gen.ts.
    'ops/tasks/B1-08m.yaml': contractTask('B1-08m', { paths: "\n  - 'contracts/openapi.yaml'" }),
  });
  const withB1 = memorySpec({
    '规划/08_业务规则/01_DEMO.md': RULES,
    '规划/05_里程碑与任务拆分.md': `${PLAN}| B1-08 | 第三个 |\n`,
  });
  const o: CheckOptions = { root, spec: withB1, risk: fixedRisk('RV1') };
  try {
    expect(checkTask('X1-01x', o)).toEqual([
      `paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: ${PLANNED_OPERATIONS_GENERATED}`,
    ]);
    expect(checkTask('X1-01y', o)).toEqual([]);
    expect(checkTask('X1-01z', o)).toEqual([]);
    expect(checkTask('X1-01za', o)).toEqual([]);
    expect(checkTask('B1-08m', o)).toEqual([
      `paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: ${PLANNED_OPERATIONS_GENERATED}`,
    ]);
    // Removing planned markers changes it (codegen.ts renders the planned operationIds), so a
    // contract named in mechanical_paths only triggers it too; the route tables stay untouched.
    expect(
      missingContractGenerated({
        status: 'todo',
        paths: ['apps/api/src/modules/content/**'],
        mechanical_paths: ['contracts/openapi.yaml'],
      }),
    ).toEqual([PLANNED_OPERATIONS_GENERATED]);
    expect(
      missingContractGenerated({
        status: 'todo',
        paths: ['apps/api/src/modules/content/**'],
        mechanical_paths: ['contracts/openapi.yaml', 'packages/contracts-ts/**'],
      }),
    ).toEqual([]);
    expect(
      missingContractGenerated({
        status: 'done',
        paths: ['apps/api/src/modules/content/**'],
        mechanical_paths: ['contracts/openapi.yaml'],
      }),
    ).toEqual([]);
  } finally {
    for (const id of ids) removeDir(`${root}/ops/tasks/${id}.yaml`);
  }
});

it('[CT-06zxd] a Codex ledger naming the contract in mechanical_paths only is refused either way under the real whitelist', () => {
  // The trusted whitelist (tools/guard/codex-impl-tasks.json, frozen, class 3) lists three files and
  // not planned-operations.gen.ts. Such a ledger cannot pass: without the file this rule refuses it,
  // with it the whitelist does. Never silently accepted; the fix is a class-3 task on the whitelist
  // (owner approval label), not a ledger edit (tools/ops/README.md).
  const WHITELIST = [
    'contracts/openapi.yaml',
    'packages/contracts-ts/src/openapi.gen.ts',
    'apps/api/src/modules/platform/validation/route-schemas.gen.ts',
  ];
  const real = JSON.parse(
    readFileSync(new URL('../guard/codex-impl-tasks.json', import.meta.url), 'utf8'),
  ) as { mechanical_paths?: string[] };
  expect(real.mechanical_paths).toEqual(WHITELIST);
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'tools/guard/codex-impl-tasks.json': JSON.stringify({
      approval: 23,
      tasks: ['X1-02'],
      forbidden_paths: ['contracts/**', 'packages/contracts-ts/**'],
      mechanical_paths: WHITELIST,
    }),
    // The whole whitelist, without planned-operations.gen.ts: refused by this rule.
    'ops/tasks/X1-02p.yaml': good({
      id: 'X1-02p',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/modules/content/**'",
      mechanical_paths: WHITELIST.map((f) => `\n  - '${f}'`).join(''),
    }),
    // With planned-operations.gen.ts added: refused by the whitelist.
    'ops/tasks/X1-02q.yaml': good({
      id: 'X1-02q',
      impl: 'codex',
      tester: 'claude',
      test_paths: "\n  - 'test/spec/demo/**'",
      paths: "\n  - 'apps/api/src/modules/content/**'",
      mechanical_paths: [...WHITELIST, PLANNED_OPERATIONS_GENERATED]
        .map((f) => `\n  - '${f}'`)
        .join(''),
    }),
  });
  try {
    expect(checkTask('X1-02p', opts('RV1'))).toEqual([
      `mechanical_paths: reach "contracts/openapi.yaml", so the ledger must also cover the files regenerated from it (CT-06n, CT-06zxd); add: ${PLANNED_OPERATIONS_GENERATED}`,
    ]);
    expect(checkTask('X1-02q', opts('RV1'))).toEqual([
      `mechanical_paths: "${PLANNED_OPERATIONS_GENERATED}" is not one of the mechanical_paths of tools/guard/codex-impl-tasks.json (ops/approvals.yaml id 31)`,
    ]);
  } finally {
    for (const id of ['X1-02p', 'X1-02q']) removeDir(`${root}/ops/tasks/${id}.yaml`);
    removeDir(`${root}/tools/guard/codex-impl-tasks.json`);
  }
});

it('[CT-06zxd] the planned-operations.gen.ts exemption list is frozen (empty: no open ledger missed it)', () => {
  // A new ledger never joins it: it lists planned-operations.gen.ts instead.
  expect([...PLANNED_OPERATIONS_GEN_EXEMPT]).toEqual([]);
  expect(CONTRACT_GENERATED).toContain(PLANNED_OPERATIONS_GENERATED);
});

it('[approvals 36] tester: claude-independent passes check on a new ledger; RV2 still needs tester != impl', () => {
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    'ops/tasks/X1-01q.yaml': good({
      id: 'X1-01q',
      impl: 'claude',
      tester: 'claude-independent',
      test_paths: "\n  - 'test/spec/demo/**'",
    }),
    'ops/tasks/X1-01r.yaml': good({ id: 'X1-01r', impl: 'claude', tester: 'claude-independent' }),
  });
  expect(checkTask('X1-01q', opts('RV2'))).toEqual([]);
  expect(checkTask('X1-01q', opts('RV1'))).toEqual([]);
  // A rule-test author needs test_paths, whoever it is.
  expect(checkTask('X1-01r', opts('RV1')).join('\n')).toContain(
    'test_paths: required for a task with a rule-test author (tester: claude-independent)',
  );
});

it('[CT-06flow] a done or void task keeps the version it was accepted against; an open one is held to SPEC_REF; the shape is checked for all', () => {
  const own = scratchDir('task-accepted');
  const o: CheckOptions = { root: own, spec, risk: fixedRisk('RV1') };
  const stale = '\n  BR-DEMO-01: aaaaaaaaaaaa\n  BR-GONE-09: bbbbbbbbbbbb';
  const write = (status: string, refsHash: string): void =>
    writeFiles(own, {
      'ops/tasks/X1-01.yaml': good({
        type: 'sync',
        impl: 'claude',
        tester: 'none',
        refs: '[BR-DEMO-01, BR-GONE-09]',
        refs_hash: refsHash,
        status,
      }),
    });
  try {
    for (const status of ['done', 'void']) {
      write(status, stale);
      expect(checkTask('X1-01', o)).toEqual([]);
      expect(checkTasks([], o)).toEqual([{ id: 'X1-01', problems: [] }]);
      write(status, '\n  BR-DEMO-01: nothexdigits\n  BR-OTHER-01: bbbbbbbbbbbb');
      expect(checkTask('X1-01', o)).toEqual([
        'refs_hash: BR-DEMO-01 is nothexdigits, not 12 hex digits',
        'refs_hash: missing entry for BR-GONE-09',
        'refs_hash: BR-OTHER-01 is not listed in refs',
      ]);
    }
    write('todo', stale);
    const open = checkTask('X1-01', o).join('\n');
    expect(open).toContain('(task is stale)');
    expect(open).toContain('BR-GONE-09: not found');
  } finally {
    removeDir(own);
  }
});

it(
  '[CT-06flow] a task the branch turns into done is still held to SPEC_REF; done tasks it leaves alone are not',
  () => {
    const own = scratchDir('task-completed');
    const ledger = (id: string, status: string, hash: string): string =>
      good({
        id,
        impl: 'claude',
        tester: 'none',
        status,
        refs_hash: `\n  BR-DEMO-01: ${hash}`,
      });
    const OLD = 'aaaaaaaaaaaa';
    try {
      writeFiles(own, {
        'ops/tasks/X1-01.yaml': ledger('X1-01', 'todo', OLD),
        'ops/tasks/X1-01a.yaml': ledger('X1-01a', 'todo', HASH),
        'ops/tasks/X1-01b.yaml': ledger('X1-01b', 'done', OLD),
        'ops/tasks/X1-01c.yaml': ledger('X1-01c', 'done', HASH),
      });
      fixtureGit(own, ['init', '-q', '-b', 'main']);
      fixtureGit(own, ['add', '-A']);
      fixtureGit(own, ['commit', '-q', '-m', 'fixture']);
      fixtureGit(own, ['checkout', '-q', '-b', 'task/X1-01']);
      expect(completedRefsProblems(own, 'main', spec)).toEqual([]);

      writeFiles(own, {
        'ops/tasks/X1-01.yaml': ledger('X1-01', 'done', OLD),
        'ops/tasks/X1-01a.yaml': ledger('X1-01a', 'done', HASH),
        // Only its pull request number is filled in: the accepted version is the same.
        'ops/tasks/X1-01b.yaml': ledger('X1-01b', 'done', OLD).replace('pr: null', 'pr: 7'),
      });
      const only = [expect.stringMatching(/^ops\/tasks\/X1-01\.yaml: .*\(task is stale\)$/)];
      expect(completedRefsProblems(own, 'main', spec)).toEqual(only);
      // The same once committed; and a done task whose hash is rewritten is refused.
      fixtureGit(own, ['add', '-A']);
      fixtureGit(own, ['commit', '-q', '-m', 'done']);
      expect(completedRefsProblems(own, 'main', spec)).toEqual(only);
      writeFiles(own, {
        'ops/tasks/X1-01.yaml': ledger('X1-01', 'done', HASH),
        'ops/tasks/X1-01c.yaml': ledger('X1-01c', 'done', 'cccccccccccc'),
        // Added as done in one step.
        'ops/tasks/X1-01d.yaml': ledger('X1-01d', 'done', OLD),
      });
      expect(completedRefsProblems(own, 'main', spec)).toEqual([
        expect.stringMatching(/^ops\/tasks\/X1-01c\.yaml: .*already done at the base/),
        expect.stringMatching(/^ops\/tasks\/X1-01d\.yaml: .*stale/),
      ]);
      expect(() => completedRefsProblems(own, 'no-such-ref', spec)).toThrow(/no merge base/);
    } finally {
      removeDir(own);
    }
  },
  CLI_TIMEOUT,
);

it.each(['done', 'void'])(
  '[CT-06flow] a task another branch turned %s first keeps its refs_hash in the merged tree, even when the new hash is the one at SPEC_REF',
  (finished) => {
    const own = scratchDir('task-merged');
    const OLD = 'aaaaaaaaaaaa';
    const FILE = 'ops/tasks/X1-01.yaml';
    const OTHER = 'ops/tasks/X1-01a.yaml';
    const ledger = (
      status: string,
      hashes: [string, string][],
      fields: Record<string, string> = {},
    ): string =>
      good({
        impl: 'claude',
        tester: 'none',
        status,
        refs: `[${hashes.map(([ref]) => ref).join(', ')}]`,
        refs_hash: hashes.map(([ref, hash]) => `\n  ${ref}: ${hash}`).join(''),
        ...fields,
      });
    const A: [string, string] = ['BR-DEMO-01', OLD];
    const B: [string, string] = ['BR-DEMO-02', 'bbbbbbbbbbbb'];
    const other = (status: string, hash: string): string =>
      ledger(status, [['BR-DEMO-01', hash]], { id: 'X1-01a' });
    const commit = (files: Record<string, string>): void => {
      writeFiles(own, files);
      fixtureGit(own, ['add', '-A']);
      fixtureGit(own, ['commit', '-q', '-m', 'fixture']);
    };
    const refused = (status: string) => [
      expect.stringMatching(
        new RegExp(`^ops/tasks/X1-01\\.yaml: refs / refs_hash: .*already ${status} at the base`),
      ),
    ];
    const problems = (): string[] => completedRefsProblems(own, 'main', spec);
    try {
      fixtureGit(own, ['init', '-q', '-b', 'main']);
      commit({ [FILE]: ledger('todo', [A]), [OTHER]: other('todo', OLD) });
      fixtureGit(own, ['branch', 'sync']);
      // Branch A lands first: only the status moves (and another task is finished meanwhile).
      commit({ [FILE]: ledger(finished, [A]), [OTHER]: other(finished, HASH) });
      // Branch B, from the same fork point, moves the still open task to the new planning text.
      fixtureGit(own, ['checkout', '-q', 'sync']);
      expect(problems()).toEqual([]); // behind main: the ledgers it left alone are not its change
      commit({ [FILE]: ledger('todo', [['BR-DEMO-01', HASH]]) });
      expect(problems()).toEqual(refused(finished));

      // The merge commit CI tests: main first, B second; git joins the two lines by itself.
      fixtureGit(own, ['checkout', '-q', '-b', 'merged', 'main']);
      fixtureGit(own, ['merge', '-q', '--no-ff', '-m', 'merge', 'sync']);
      expect(readTaskText('X1-01', own)).toBe(ledger(finished, [['BR-DEMO-01', HASH]]));
      expect(problems()).toEqual(refused(finished));
      // Another status does not free the version.
      for (const status of ['todo', 'done', 'void']) {
        writeFiles(own, { [FILE]: ledger(status, [['BR-DEMO-01', HASH]]) });
        expect(problems()).toEqual(refused(finished));
      }

      // Restored, with the pull request number filled in or voided: the same accepted version.
      writeFiles(own, { [FILE]: ledger(finished, [A], { pr: '7' }) });
      expect(problems()).toEqual([]);
      writeFiles(own, { [FILE]: ledger('void', [A]) });
      expect(problems()).toEqual([]);

      // Another order of the same values is the same version; dropping one is not.
      fixtureGit(own, ['checkout', '-q', '-f', 'main']);
      commit({ [FILE]: ledger(finished, [A, B]) });
      writeFiles(own, { [FILE]: ledger(finished, [B, A]) });
      expect(problems()).toEqual([]);
      writeFiles(own, { [FILE]: ledger(finished, [A]) });
      expect(problems()).toEqual(refused(finished));
    } finally {
      removeDir(own);
    }
  },
  CLI_TIMEOUT,
);

it('[CT-06flow] a plain impl task may name either model and tester: none; sensitive paths, other types and declared protected paths stay strict', () => {
  const HELP = 'apps/h5/src/entries/app/pages/help/**';
  const TESTS = 'test/spec/frontend/h5-help/**';
  // The frontend tests are RV2 by their place, as in ops/risk-map.yaml.
  const risk = (paths: readonly string[]): RiskReport => {
    const of = (p: string): 'RV1' | 'RV2' => (/^(test|db)\/|ledger/.test(p) ? 'RV2' : 'RV1');
    return {
      risk: paths.some((p) => of(p) === 'RV2') ? 'RV2' : 'RV1',
      ask: false,
      paths: paths.map((path) => ({ path, risk: of(path), rule: null, protected: null })),
    };
  };
  const own = scratchDir('task-plain');
  const check = (fields: Record<string, string>): string => {
    writeFiles(own, {
      'ops/tasks/X1-01.yaml': good({
        impl: 'codex',
        tester: 'none',
        paths: `\n  - '${HELP}'\n  - '${TESTS}'`,
        ...fields,
      }),
    });
    return checkTask('X1-01', { root: own, spec, risk }).join('\n');
  };
  try {
    expect(check({})).toBe('');
    expect(taskDelivery(loadTask('X1-01', own))).toBe('ordinary');
    expect(check({ impl: 'claude' })).toBe('');

    expect(check({ paths: "\n  - 'apps/api/src/modules/ledger/**'" })).toContain(
      'impl: must be claude',
    );
    expect(check({ impl: 'claude', paths: `\n  - '${HELP}'\n  - 'db/migrations/**'` })).toContain(
      'RV2 tasks need a rule-test author',
    );
    expect(check({ type: 'sync' })).toContain('impl: must be claude');
    expect(check({ protected_paths: "\n  - 'turbo.json'" })).toContain('impl: must be claude');
    // A rule-test author keeps the split of the strict flow.
    expect(check({ tester: 'claude' })).toContain('impl: must be claude');
    expect(taskDelivery(loadTask('X1-01', own))).toBe('strict');
  } finally {
    removeDir(own);
  }
});

it('[CT-06flow] by the real risk map a mixed mapping and its new test need no rule-test author; anything wider does', () => {
  const map = loadRiskMap(repoRoot());
  const cfg = loadProtected(repoRoot());
  const own = scratchDir('task-mixed');
  /** The problems, the same from checkTask and checkTasks. */
  const check = (
    paths: readonly string[],
    fields: Record<string, string> = {},
    guard = cfg,
  ): string => {
    writeFiles(own, {
      'ops/tasks/X1-01.yaml': good({
        impl: 'claude',
        tester: 'none',
        paths: paths.map((p) => `\n  - '${p}'`).join(''),
        ...fields,
      }),
    });
    const o: CheckOptions = { root: own, spec, risk: (set) => riskOfPaths(set, map, guard) };
    const problems = checkTask('X1-01', o);
    expect(checkTasks(['X1-01'], o)).toEqual([{ id: 'X1-01', problems }]);
    return problems.join('\n');
  };
  const REFUSED = 'RV2 tasks need a rule-test author';
  try {
    // The map itself still counts the mapping as RV2.
    expect(riskOfPaths([MAPPING], map, cfg).risk).toBe('RV2');
    expect(check([MAPPING])).toBe('');
    expect(check([MAPPING, MAPPING_TEST])).toBe('');
    expect(check([MAPPING, MAPPING_TEST], { impl: 'codex' })).toBe('');

    for (const paths of [
      [`${UNION}/orders.ts`],
      [MAPPING, `${UNION}/orders.ts`],
      [MAPPING, 'apps/api/src/modules/ledger/**'],
      [MAPPING, 'test/spec/union/**'],
      [`${UNION}/**`],
      [`${UNION}/goods*.ts`],
      [MAPPING, `${UNION}/goods*.test.ts`],
      [MAPPING_TEST],
    ]) {
      expect(check(paths), paths.join()).toContain(REFUSED);
    }
    expect(check([MAPPING], { protected_paths: "\n  - 'turbo.json'" })).toContain(REFUSED);
    expect(check([MAPPING], {}, { ...cfg, class3_gates: [MAPPING] })).toContain(REFUSED);
    // A named rule-test author keeps the split of the strict flow.
    expect(check([MAPPING], { tester: 'codex' })).toContain('test_paths: required');
  } finally {
    removeDir(own);
  }
});

// CT-06zzzzzi (D10-1662): a file-level support entry (scope: support) may name a shared fixture
// that is no *.test.ts file; scope (paths or test_paths), class 1 and the base are checked as for
// a block entry, and a block entry of the same file still needs a rule-test file.
it('[CT-06zzzzzi] task check: a support entry of a fixture that exists at the base passes; a block entry of it, a missing file and a file outside the scope are refused', () => {
  const KIT = 'test/spec/supdemo/kit.ts';
  const support = (file: string): string =>
    `\n  - file: '${file}'\n    scope: support\n    reason: tighten_only\n    ruling: D10-1662\n    note: the fixture takes the summary, no assertion changes`;
  const block = (file: string): string =>
    `\n  - file: '${file}'\n    test: '[AC-1] a'\n    reason: tighten_only\n    ruling: D10-1662\n    note: the fixture takes the summary, no assertion changes`;
  const task = (id: string, entries: string): string =>
    good({
      id,
      type: 'test-change',
      impl: 'claude',
      tester: 'none',
      paths: "\n  - 'test/spec/supdemo/**'",
      modify_existing: entries,
    });
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**', 'test/properties/**', 'test/replay/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [KIT]: 'export const kit = 1;\n',
    'test/spec/other/kit.ts': 'export const kit = 1;\n',
    'ops/tasks/X1-02ia.yaml': task('X1-02ia', support(KIT)),
    'ops/tasks/X1-02ib.yaml': task('X1-02ib', support(KIT) + block(KIT)),
    'ops/tasks/X1-02ic.yaml': task('X1-02ic', support('test/spec/supdemo/missing.ts')),
    'ops/tasks/X1-02id.yaml': task('X1-02id', support('test/spec/other/kit.ts')),
  });
  expect(checkTask('X1-02ia', opts('RV1'))).toEqual([]);
  expect(checkTask('X1-02ib', opts('RV1'))).toEqual([
    `modify_existing: "${KIT}" is not a rule-test file (*.test.ts)`,
  ]);
  expect(checkTask('X1-02ic', opts('RV1')).join('\n')).toContain(
    'modify_existing: "test/spec/supdemo/missing.ts" does not exist at the base',
  );
  expect(checkTask('X1-02id', opts('RV1')).join('\n')).toContain(
    `modify_existing: "test/spec/other/kit.ts" is not inside the task's paths (tester: none)`,
  );
});

it('[CT-06zzzzzzzc] r2 S2-2: check rules a whole-block entry on the file of its own root (the base on main and ledger-only pull requests): an unexpandable table refuses a tighten_only entry by name; a table the root can expand is no whole block here (evidence-check, at the merge base, is authoritative on implementation pull requests)', () => {
  const RULES = 'test/spec/demo/rules.test.ts';
  const TPL = '[AC-1] keeps $label';
  const file = (rows: string): string =>
    `import { expect, it } from 'vitest';\nit.each(${rows})('${TPL}', ({ label }) => {\n  expect(label).toBeTruthy();\n});\n`;
  const ledger = good({
    id: 'X1-02wb',
    type: 'test-change',
    impl: 'claude',
    tester: 'none',
    paths: `\n  - '${RULES}'`,
    modify_existing: `\n  - file: '${RULES}'\n    test: '${TPL}'\n    reason: tighten_only\n    ruling: D10-2559\n    note: row a tightens, row b is unchanged by design`,
  });
  writeFiles(root, {
    'tools/guard/protected-paths.json': JSON.stringify({
      class1_add_only: ['test/spec/**'],
      class2_verify_config: [],
      class3_gates: [],
    }),
    [RULES]: file("[...(['a', 'b'] as const).map((label) => ({ label }))]"),
    'ops/tasks/X1-02wb.yaml': ledger,
  });
  try {
    expect(checkTask('X1-02wb', opts('RV1'))).toEqual([
      expect.stringMatching(
        /^modify_existing: "test\/spec\/demo\/rules\.test\.ts > \[AC-1\] keeps \$label" .*rule_change only, not tighten_only/u,
      ),
    ]);
    writeFiles(root, { [RULES]: file("[{ label: 'a' }, { label: 'b' }]") });
    expect(checkTask('X1-02wb', opts('RV1'))).toEqual([]);
  } finally {
    removeDir(`${root}/ops/tasks/X1-02wb.yaml`);
    removeDir(`${root}/test`);
  }
});
