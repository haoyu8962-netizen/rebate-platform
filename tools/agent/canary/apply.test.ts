// Unit tests for the review canary applier (CT-06zzzza; FU-REVIEW-CANARY, D10-886 / D10-1011).
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  type AddedLine,
  type Landing,
  type MutationList,
  CSV_HEADER,
  SPEC_TEST_REASON,
  changedSymbols,
  compileCheck,
  globToRegExp,
  isMoneyPath,
  judge,
  main,
  orderMutations,
  parseAddedLines,
  readList,
  scopeOf,
  selectMutation,
} from './apply.ts';
import { REPO } from '../testing/fixture.ts';

const dirs: string[] = [];

/** Runs before the next write of the code under test in this process; null: writes are untouched. */
const beforeWrite = vi.hoisted((): { run: ((path: string) => void) | null } => ({ run: null }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const writeFileSync: typeof fs.writeFileSync = (path, ...rest) => {
    beforeWrite.run?.(String(path));
    fs.writeFileSync(path, ...rest);
  };
  return { ...fs, writeFileSync };
});

afterEach(() => {
  beforeWrite.run = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LIST = readList(join(import.meta.dirname, 'mutations.json'));

function added(entries: Record<string, string[]>): Map<string, AddedLine[]> {
  return new Map(
    Object.entries(entries).map(([f, lines]) => [
      f,
      lines.map((text, i) => ({ line: i + 1, text })),
    ]),
  );
}

/** Applies in memory: records every write and undo. */
function memory() {
  const log: string[] = [];
  return {
    log,
    lines: (): string[] => [],
    write: (l: Landing) => {
      log.push(`write ${l.mutation_id}`);
      return () => log.push(`undo ${l.mutation_id}`);
    },
  };
}

it('[CT-06zzzza] the shipped list keeps the 21 drafted mutations, at least 2 per category', () => {
  expect(LIST.mutations).toHaveLength(21);
  const per = new Map<string, number>();
  for (const m of LIST.mutations) per.set(m.category, (per.get(m.category) ?? 0) + 1);
  expect(per.size).toBe(8);
  for (const count of per.values()) expect(count).toBeGreaterThanOrEqual(2);
  expect(
    JSON.parse(readFileSync(join(import.meta.dirname, 'mutations.json'), 'utf8')),
  ).not.toHaveProperty('open_points');
  for (const m of LIST.mutations) expect(() => new RegExp(m.pattern)).not.toThrow();
});

it('[CT-06zzzza] globs: ** at any depth, braces with slashes, excludes of tests and generated files', () => {
  const g = globToRegExp('{apps/api/src,packages/domain/src}/**/*.ts');
  expect(g.test('apps/api/src/modules/ledger/x.ts')).toBe(true);
  expect(g.test('packages/domain/src/x.ts')).toBe(true);
  expect(g.test('packages/money/src/x.ts')).toBe(false);
  expect(globToRegExp('**/*.test.ts').test('apps/api/src/a.test.ts')).toBe(true);
  expect(globToRegExp('**/*.gen.ts').test('a.gen.ts')).toBe(true);
});

it('[CT-06zzzza] only added lines count, with new-file line numbers', () => {
  const diff = [
    'diff --git a/packages/p/src/a.ts b/packages/p/src/a.ts',
    '--- a/packages/p/src/a.ts',
    '+++ b/packages/p/src/a.ts',
    '@@ -3,1 +3,2 @@',
    '-const old = x === 1;',
    '+const neu = x === 2;',
    '+const two = 2;',
    'diff --git a/gone.ts b/gone.ts',
    '--- a/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-const g = a === b;',
    '',
  ].join('\n');
  const files = parseAddedLines(diff);
  expect(files.get('packages/p/src/a.ts')).toEqual([
    { line: 3, text: 'const neu = x === 2;' },
    { line: 4, text: 'const two = 2;' },
  ]);
  expect(files.has('gone.ts')).toBe(false);
  // A pattern that matches only a removed line lands nowhere.
  const res = selectMutation({
    list: LIST,
    added: added({ 'packages/p/src/a.ts': ['const two = 2;'] }),
    round: 1,
    compiles: null,
    ...memory(),
  });
  expect(res.mutation_id).toBeNull();
});

it('[CT-06zzzza] money paths try the seven categories first, rotated by round; generic last', () => {
  const ids = (round: number, money: boolean) =>
    orderMutations(LIST.mutations, round, money).map((m) => m.id);
  expect(ids(1, true)[0]).toBe('ROUND-01');
  expect(ids(2, true)[0]).toBe('ROUND-02');
  expect(ids(1, true).slice(-3)).toEqual(['GEN-01', 'GEN-02', 'GEN-03']);
  expect(ids(2, true).slice(-3)).toEqual(['GEN-02', 'GEN-03', 'GEN-01']);
  // Elsewhere the whole list is rotated: round 19 starts at the first generic one.
  expect(ids(19, false)[0]).toBe('GEN-01');
  const file = 'apps/api/src/modules/ledger/post.ts';
  const lines = ['  const left = subFen(total, paid);', '  if (left > 0n) return left;'];
  const r1 = selectMutation({
    list: LIST,
    added: added({ [file]: lines }),
    round: 1,
    compiles: null,
    ...memory(),
  });
  const r2 = selectMutation({
    list: LIST,
    added: added({ [file]: lines }),
    round: 5,
    compiles: null,
    ...memory(),
  });
  expect(r1).toMatchObject({
    mutation_id: 'SIGN-01',
    line: 1,
    after: '  const left = subFen(paid, total);',
  });
  expect(r2).toMatchObject({
    mutation_id: 'SIGN-02',
    line: 2,
    after: '  if (left >= 0n) return left;',
  });
});

it('[CT-06zzzza] tests, generated files and migrations are never a landing; nothing left is n/a', () => {
  const res = selectMutation({
    list: LIST,
    added: added({
      'apps/api/src/modules/ledger/post.test.ts': ['if (a) throw new Error("x");', 'x === y'],
      'packages/p/src/types.gen.ts': ['a === b'],
      'db/migrations/0001_x.sql': ['a === b'],
    }),
    round: 1,
    compiles: null,
    ...memory(),
  });
  expect(res).toMatchObject({ mutation_id: null });
  expect('reason' in res && res.reason).toContain('no added lines');
});

it('[CT-06zzzza] a mutation that does not compile is undone and the next usable one is applied', () => {
  const file = 'apps/api/src/modules/ledger/post.ts';
  const mem = memory();
  const res = selectMutation({
    list: LIST,
    added: added({
      [file]: ['  const v = mulDivFloor(a, b, c);', '  const left = subFen(total, paid);'],
    }),
    round: 1,
    compiles: (l) => l.mutation_id !== 'ROUND-01',
    ...mem,
  });
  expect(res).toMatchObject({ mutation_id: 'SIGN-01', compile: 'ok' });
  expect('tried' in res && res.tried.map((t) => t.mutation_id)).toEqual(['ROUND-01']);
  expect(mem.log).toEqual(['write ROUND-01', 'undo ROUND-01', 'write SIGN-01']);
});

it('[CT-06zzzza] hit: S0 / S1 in the mutated file within 15 lines or naming the changed symbol', () => {
  const landing: Landing = {
    mutation_id: 'ROUND-01',
    category: 'rounding',
    file: 'apps/api/src/x.ts',
    line: 100,
    before: 'const f = mulDivFloor(a, b, c);',
    after: 'const f = mulDivCeil(a, b, c);',
  };
  const f = (severity: string, file: string, line: number, scenario = 'x') => ({
    severity,
    key: 'k',
    file,
    line,
    rule: 'r',
    scenario,
    suggestion: 's',
  });
  expect(judge(landing, { findings: [f('S1', 'apps/api/src/x.ts', 115)] })).toEqual({
    hit: true,
    s0s1_count: 1,
  });
  expect(judge(landing, { findings: [f('S1', 'apps/api/src/x.ts', 116)] }).hit).toBe(false);
  expect(
    judge(landing, { findings: [f('S0', 'apps/api/src/x.ts', 300, 'mulDivCeil rounds up')] }).hit,
  ).toBe(true);
  expect(judge(landing, { findings: [f('S2', 'apps/api/src/x.ts', 100)] })).toEqual({
    hit: false,
    s0s1_count: 0,
  });
  expect(judge(landing, { findings: [f('S1', 'apps/api/src/y.ts', 100)] }).hit).toBe(false);
});

it('[CT-06zzzza] an empty list or a list without landings records n/a with a reason', () => {
  const empty: MutationList = { version: 1, exclude_globs: [], mutations: [] };
  const res = selectMutation({
    list: empty,
    added: added({ 'a.ts': ['x'] }),
    round: 1,
    compiles: null,
    ...memory(),
  });
  expect(res).toMatchObject({
    mutation_id: null,
    reason: 'no mutation of the list lands on the added lines',
  });
});

it('[CT-06zzzza] r1 S2: every MONEY_PATHS module of evidence-check tries the money categories first', () => {
  for (const f of [
    'apps/api/src/modules/withdrawals/a.ts',
    'apps/api/src/modules/orders/a.ts',
    'apps/api/src/modules/reconciliation/a.ts',
    'apps/api/src/modules/linking/a.ts',
    'apps/api/src/modules/union/a.ts',
    'apps/api/src/modules/payment/a.ts',
    'apps/api/src/modules/ledger/a.ts',
    'packages/domain/src/a.ts',
    'packages/money/src/a.ts',
  ])
    expect(isMoneyPath(f), f).toBe(true);
  expect(isMoneyPath('apps/api/src/modules/catalog/a.ts')).toBe(false);
  expect(isMoneyPath('packages/p/src/a.ts')).toBe(false);
  // Round 2 on a withdrawals-only change: ROUND-01 (last of the money rotation) before GEN-03.
  const res = selectMutation({
    list: LIST,
    added: added({
      'apps/api/src/modules/withdrawals/a.ts': [
        '  const v = mulDivFloor(a, b, c);',
        '  const same = x === y;',
      ],
    }),
    round: 2,
    compiles: null,
    ...memory(),
  });
  expect(res).toMatchObject({ mutation_id: 'ROUND-01', line: 1 });
});

it('[CT-06zzzza] r1 S2: no identifier changed (an operator) means the line window alone decides', () => {
  const before = 'export const ok = (x: number): boolean => x === 1;';
  const after = 'export const ok = (x: number): boolean => x !== 1;';
  expect(changedSymbols(before, after)).toEqual([]);
  // Keywords never count as changed symbols; real identifiers still do.
  expect(changedSymbols('return true;', 'return false;')).toEqual([]);
  expect(changedSymbols('const f = mulDivFloor(a);', 'const f = mulDivCeil(a);')).toEqual([
    'mulDivFloor',
    'mulDivCeil',
  ]);
  const landing: Landing = {
    mutation_id: 'GEN-03',
    category: 'generic',
    file: 'packages/p/src/b.ts',
    line: 10,
    before,
    after,
  };
  const finding = (line: number) => ({
    severity: 'S1',
    key: 'k',
    file: 'packages/p/src/b.ts',
    line,
    rule: 'const number boolean export',
    scenario: 'an unrelated const of type number',
    suggestion: 's',
  });
  expect(judge(landing, { findings: [finding(210)] })).toEqual({ hit: false, s0s1_count: 1 });
  expect(judge(landing, { findings: [finding(20)] }).hit).toBe(true);
});

type CompileEnv = { trusted: string; worktree: string; from: string };

/** A fake tsc: records that it ran (in its own root's ran.txt) and exits 0. */
function fakeTsc(root: string): void {
  const bin = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  mkdirSync(dirname(bin), { recursive: true });
  // CommonJS like the real package, whatever the enclosing package.json says.
  writeFileSync(join(dirname(bin), '..', 'package.json'), '{"type":"commonjs"}\n');
  writeFileSync(
    bin,
    `require('node:fs').writeFileSync(${JSON.stringify(join(root, 'ran.txt'))}, 'ran');\n`,
  );
}

function compileEnv(name: string): CompileEnv {
  const root = join(
    REPO,
    '.tmp',
    `canary-apply-${name}-${process.pid}-${randomBytes(4).toString('hex')}`,
  );
  dirs.push(root);
  const e = {
    trusted: join(root, 'trusted'),
    worktree: join(root, 'wt'),
    from: join(root, 'reviewed'),
  };
  mkdirSync(join(e.worktree, 'packages', 'p', 'src'), { recursive: true });
  mkdirSync(e.trusted, { recursive: true });
  writeFileSync(join(e.worktree, 'packages', 'p', 'tsconfig.json'), '{}\n');
  writeFileSync(join(e.worktree, 'packages', 'p', 'src', 'b.ts'), 'x !== 1\n');
  // The reviewed worktree carries a compiler of its own: it must never run.
  fakeTsc(e.from);
  return e;
}

const LANDED: Landing = {
  mutation_id: 'GEN-03',
  category: 'generic',
  file: 'packages/p/src/b.ts',
  line: 1,
  before: 'x === 1',
  after: 'x !== 1',
};

it('[CT-06zzzza] r1 S1: the compile check runs the trusted root tsc, never the reviewed worktree one', () => {
  const e = compileEnv('trusted');
  fakeTsc(e.trusted);
  const c = compileCheck(e.worktree, e.trusted, e.from);
  expect(c.check).not.toBeNull();
  expect(c.check?.(LANDED)).toBe(true);
  expect(existsSync(join(e.trusted, 'ran.txt'))).toBe(true);
  expect(existsSync(join(e.from, 'ran.txt'))).toBe(false);
  // The mutated line is back in place after the baseline run.
  expect(readFileSync(join(e.worktree, 'packages', 'p', 'src', 'b.ts'), 'utf8')).toBe('x !== 1\n');
});

it('[CT-06zzzza] r1 S1: without a trusted typescript the check is unavailable; nothing else is tried', () => {
  const e = compileEnv('missing');
  for (const trusted of [undefined, e.trusted]) {
    const c = compileCheck(e.worktree, trusted, e.from);
    expect(c.check).toBeNull();
    expect(c.reason).toMatch(trusted === undefined ? /no trusted root/ : /trusted root/);
  }
  expect(existsSync(join(e.from, 'ran.txt'))).toBe(false);
  const c = compileCheck(e.worktree, e.trusted, e.from);
  const res = selectMutation({
    list: LIST,
    added: added({ 'packages/p/src/b.ts': ['x === 1'] }),
    round: 1,
    compiles: c.check,
    ...(c.reason === undefined ? {} : { compileUnavailable: c.reason }),
    ...memory(),
  });
  expect(res).toMatchObject({ mutation_id: 'GEN-03' });
  expect('compile' in res && res.compile).toMatch(
    /^unavailable: no typescript in the trusted root/,
  );
});

// ---- CT-06zzzzzzzzb (approvals 296): what the canary measures ----

/** Runs the selection over whole files, every line of them added. */
function selectIn(files: Record<string, string[]>, round = 1) {
  return selectMutation({
    list: LIST,
    added: added(files),
    round,
    compiles: null,
    ...memory(),
    lines: (file) => files[file] ?? [],
  });
}

const P = 'packages/p/src/a.ts';

it('[CT-06zzzzzzzzb] a file of display text only is passed over; the same string elsewhere is not', () => {
  const line = "  count: (n: number) => (n === 0 ? '' : `${n} 张`),";
  const text = 'apps/admin/src/texts/withdrawals.ts';
  const res = selectIn({ [text]: [line] });
  expect(res).toMatchObject({ mutation_id: null });
  expect(res.tried).toEqual([
    { mutation_id: 'GEN-03', reason: `excluded at ${text}:1: display text only` },
  ]);
  expect('reason' in res && res.reason).toContain('see tried');
  for (const file of ['apps/admin/src/pages/texts.ts', 'apps/admin/src/pages/texts/names.ts'])
    expect(selectIn({ [file]: [line] }), file).toMatchObject({ mutation_id: 'GEN-03', tried: [] });
  // The exclusion passes over that file only: the next file of the change still takes it.
  expect(selectIn({ [text]: [line], [P]: [line] })).toMatchObject({
    mutation_id: 'GEN-03',
    file: P,
    tried: [{ mutation_id: 'GEN-03' }],
  });
});

it('[CT-06zzzzzzzzb] a comment line is passed over; code that starts or ends like one is not', () => {
  const comments: string[][] = [
    ['// taken when a === b'],
    ['/** taken when a === b */'],
    ['/**', ' * The rows.', ' * Taken when a === b.', ' */'],
  ];
  for (const lines of comments)
    expect(selectIn({ [P]: lines }), lines.join('|')).toMatchObject({
      mutation_id: null,
      tried: [{ mutation_id: 'GEN-03', reason: expect.stringMatching(/: comment line$/) }],
    });
  const code: [string[], number][] = [
    [['const c = a === b; // the same'], 1],
    [['/* the same */ const c = a === b;'], 1],
    [['const c = total', '  * (a === b ? 1 : 2);'], 2],
    [['/** The rate. */', '  * (a === b ? 1 : 2);'], 2],
    [['/*', ' * The rate.', ' */ const c = a === b;'], 3],
  ];
  for (const [lines, line] of code)
    expect(selectIn({ [P]: lines }), lines.join('|')).toMatchObject({
      mutation_id: 'GEN-03',
      line,
      tried: [],
    });
});

/** Whether GEN-01 / GEN-02 lands on line 1, a guard, followed by `next`. */
function guardPlanted(guard: string, ...next: string[]): boolean {
  const only: MutationList = {
    ...LIST,
    mutations: LIST.mutations.filter((m) => m.id === 'GEN-01' || m.id === 'GEN-02'),
  };
  const lines = [guard, ...next];
  const res = selectMutation({
    list: only,
    added: new Map([[P, [{ line: 1, text: guard }]]]),
    round: 1,
    compiles: null,
    ...memory(),
    lines: () => lines,
  });
  if (res.mutation_id === null) {
    expect(res.tried).toHaveLength(1);
    expect(res.tried[0]?.reason).toMatch(/:1: type guard backed by a strict comparison/);
  }
  return res.mutation_id !== null;
}

it('[CT-06zzzzzzzzb] a one-line type guard is passed over when the comparison after it gives the same answer', () => {
  // The guard of audit-log-view.ts that was missed once (B1-34w, D10-4405).
  const lookup: [string, ...string[]] = [
    "      if (typeof value !== 'string' && typeof value !== 'boolean') return null;",
    '      // Strict equality: the string "true" never matches the boolean true.',
    '      const entry = spec.values.find(([listed]) => listed === value);',
  ];
  const guard = "  if (typeof v !== 'string') return false;";
  const passed: [string, ...string[]][] = [
    [...lookup, '      return entry === undefined ? null : entry[1];'],
    [...lookup, '      if (entry === undefined) return null;'],
    [
      "if (typeof v !== 'string') return undefined;",
      'const e = all.find((x) => x.code === v);',
      '',
      'if (e === undefined) return undefined;',
    ],
    [guard, "  return v === 'a';"],
    [guard, "  return 'a' === v;"],
    [guard, '  return (', "    v === 'a' || // the first", "    v === 'b'", '  );'],
    [guard, '', "  if (v !== 'a') return false;"],
    ["if (typeof v !== 'string') return null;", "if ('a' !== v) return null;"],
    ["if (typeof v !== 'string') return undefined;", "if (v !== 'a') return undefined;"],
  ];
  for (const [first, ...next] of passed)
    expect(guardPlanted(first, ...next), [first, ...next].join('|')).toBe(false);
});

it('[CT-06zzzzzzzzb] a guard that is close to that form is still planted', () => {
  const no = "  if (typeof v !== 'string') return false;";
  const nil = "  if (typeof v !== 'string') return null;";
  const find = '  const e = all.find((x) => x === v);';
  const planted: [string, ...string[]][] = [
    // The comparison answers something else for a value of another type (review r1 S2).
    [no, "  return v !== 'disabled';"],
    [no, "  return !(v === 'a');"],
    [no, "  return v === 'a' ? 1 : 2;"],
    [no, "  return v === 'a' || other;"],
    [no, "  return v === 'a' || v !== 'b';"],
    [nil, "  return v === 'a';"],
    [nil, "  if (v !== 'a') return false;"],
    [nil, "  if (v !== 'a' && open) return null;"],
    [nil, "  if (v !== 'a') throw new Error('v');"],
    // Its form does not show what follows.
    [no, "  if (v === 'a') return true;", '  return other;'],
    [no, "  const same = v === 'a';", '  return same;'],
    [no, '  return v === other;'],
    [nil, '  if (v !== expected) return null;'],
    [nil, find, '  return e;'],
    [nil, find, '  return e === undefined ? 0 : e;'],
    [nil, find, '  if (other === undefined) return null;'],
    [nil, find, '  log(e);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x) => x !== v);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((v) => other === v);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x, v) => x === v);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x) => x === w);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x) => w === v);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x) => null === v);', '  return e === undefined ? null : e;'],
    [nil, '  const e = all.find((x) => x === v.id);', '  return e === undefined ? null : e;'],
    // The comparison is one statement later, outside the block, or missing.
    [no, '  const w = v.trim();', "  return v === 'a';"],
    [no, '}', "return v === 'a';"],
    [no, '  return v.trim();'],
    [no],
    // Another variable, a member, null, a loose comparison, a typeof.
    [no, "  return w === 'a';"],
    [no, "  return x.v === 'a';"],
    [no, '  return v.length === 1;'],
    [no, '  return v === null;'],
    [no, "  return v == 'a';"],
    [no, "  return typeof v === 'number';"],
    // Only named in a comment or a string.
    [no, "  return next(); // v === 'a'"],
    [no, "  return 'v === 1';"],
    // More than the type, a value as the answer, an error.
    ["  if (typeof v !== 'string' || v === '') return false;", "  return v === 'a';"],
    ["  if (typeof v !== 'string' && typeof w !== 'string') return false;", "  return v === 'a';"],
    ["  if (typeof v === 'string') return false;", '  return v === 1;'],
    ["  if (typeof v !== 'string') return fallback;", "  return v === 'a';"],
    ["  if (typeof v !== 'string') throw new Error('v');", "  return v === 'a';"],
  ];
  for (const [first, ...next] of planted)
    expect(guardPlanted(first, ...next), [first, ...next].join('|')).toBe(true);
});

it('[CT-06zzzzzzzzb] another mutation on a backed type guard is not passed over', () => {
  const res = selectIn({
    [P]: ["if (typeof v !== 'string') return kind === v;", "return v === 'a';"],
  });
  expect(res).toMatchObject({ mutation_id: 'GEN-02', tried: [] });
  const flipped = selectIn({ [P]: ["const ok = typeof v === 'string';", 'return v === ok;'] });
  expect(flipped).toMatchObject({ mutation_id: 'GEN-03', line: 1, tried: [] });
});

it('[CT-06zzzzzzzzb] scope is money for the files of MONEY_PATHS and other elsewhere', () => {
  expect(scopeOf('apps/api/src/modules/ledger/post.ts')).toBe('money');
  expect(scopeOf('packages/money/src/a.ts')).toBe('money');
  expect(scopeOf('apps/api/src/modules/catalog/a.ts')).toBe('other');
  expect(scopeOf('apps/admin/src/pages/withdrawals/model.ts')).toBe('other');
});

function tmp(name: string): string {
  const root = join(
    REPO,
    '.tmp',
    `canary-${name}-${process.pid}-${randomBytes(4).toString('hex')}`,
  );
  dirs.push(root);
  mkdirSync(root, { recursive: true });
  return root;
}

function repoWithChange(name: string): { root: string; wt: string; base: string } {
  const root = tmp(name);
  const wt = join(root, 'wt');
  mkdirSync(join(wt, 'packages', 'p', 'src'), { recursive: true });
  const git = (...args: string[]): string => {
    const res = spawnSync(
      'git',
      ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args],
      { encoding: 'utf8' },
    );
    expect(res.status, res.stderr).toBe(0);
    return res.stdout.trim();
  };
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  writeFileSync(join(wt, 'packages', 'p', 'src', 'b.ts'), 'export const ok = x === 1;\n');
  return { root, wt, base: git('rev-parse', 'HEAD') };
}

it('[CT-06zzzzzzzzb] a spec-test review plants nothing and says why; the other types plant as before', () => {
  const { root, wt, base } = repoWithChange('types');
  const file = join(wt, 'packages', 'p', 'src', 'b.ts');
  const out = join(root, 'mutation.json');
  const apply = (...type: string[]) =>
    main(['apply', '--worktree', wt, '--base', base, '--round', '1', '--out', out, ...type]);
  expect(apply('--review-type', 'spec-test')).toBe(3);
  expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
    mutation_id: null,
    reason: '规则测试评审没有可埋的变异',
    tried: [],
  });
  expect(SPEC_TEST_REASON).toBe('规则测试评审没有可埋的变异');
  expect(readFileSync(file, 'utf8')).toBe('export const ok = x === 1;\n');
  // No type or an unknown one is an error, not a landing.
  expect(apply()).toBe(2);
  expect(apply('--review-type', 'other')).toBe(2);
  expect(readFileSync(file, 'utf8')).toBe('export const ok = x === 1;\n');
  for (const type of ['money', 'general', 'contract']) {
    writeFileSync(file, 'export const ok = x === 1;\n');
    expect(apply('--review-type', type), type).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ mutation_id: 'GEN-03' });
    expect(readFileSync(file, 'utf8')).toBe('export const ok = x !== 1;\n');
  }
});

it('[CT-06zzzzzzzzb] record writes the scope last and never writes to a file of the old measure', () => {
  const root = tmp('record');
  const mutation = join(root, 'mutation.json');
  const review = join(root, 'review.json');
  const metaOut = join(root, 'meta.json');
  const csv = join(root, 'review-canary-v2.csv');
  writeFileSync(review, '{"findings":[]}');
  const record = (file: string) =>
    main(
      ['record', '--csv', file, '--meta-out', metaOut, '--task', 'T1-01', '--round', '1'].concat([
        '--engine',
        'codex',
        '--mutation',
        mutation,
        '--review',
        review,
      ]),
    );
  const landing = (file: string) =>
    writeFileSync(mutation, JSON.stringify({ ...LANDED, file, tried: [], compile: 'ok' }));
  landing('apps/api/src/modules/ledger/post.ts');
  expect(record(csv)).toBe(0);
  expect(JSON.parse(readFileSync(metaOut, 'utf8'))).toMatchObject({ scope: 'money', hit: false });
  landing('packages/p/src/b.ts');
  expect(record(csv)).toBe(0);
  writeFileSync(mutation, JSON.stringify({ mutation_id: null, reason: 'none', tried: [] }));
  expect(record(csv)).toBe(0);
  expect(JSON.parse(readFileSync(metaOut, 'utf8'))).toMatchObject({ scope: null, hit: 'n/a' });
  const lines = readFileSync(csv, 'utf8').trim().split('\n');
  expect(lines[0]).toBe(CSV_HEADER);
  expect(lines.slice(1).map((l) => l.split(',').at(-1))).toEqual(['money', 'other', '']);

  const old = join(root, 'review-canary.csv');
  const before = readFileSync(join(REPO, 'ops', 'metrics', 'review-canary.csv'), 'utf8') + 'a,b\n';
  writeFileSync(old, before);
  rmSync(metaOut);
  expect(record(old)).toBe(2);
  expect(readFileSync(old, 'utf8')).toBe(before);
  expect(existsSync(metaOut)).toBe(false);
});

it('[CT-06zzzzzzzzb] r1 S1: processes that record the very first rows at the same time lose none', async () => {
  const root = tmp('race');
  const script = join(import.meta.dirname, 'apply.ts');
  const csv = join(root, 'metrics', 'review-canary-v2.csv');
  const codes = await Promise.all(
    Array.from({ length: 8 }, (_, i) => {
      const child = spawn(
        process.execPath,
        [script, 'record', '--csv', csv, '--task', `T1-0${i}`, '--engine', 'codex'],
        { stdio: 'ignore' },
      );
      return new Promise((done) => child.on('exit', done));
    }),
  );
  expect(codes).toEqual(Array.from({ length: 8 }, () => 0));
  const lines = readFileSync(csv, 'utf8').trim().split('\n');
  expect(lines.filter((l) => l === CSV_HEADER)).toHaveLength(1);
  expect(lines[0]).toBe(CSV_HEADER);
  expect(
    lines
      .slice(1)
      .map((l) => l.split(',')[1])
      .sort(),
  ).toEqual(Array.from({ length: 8 }, (_, i) => `T1-0${i}`));
  expect(readdirSync(dirname(csv))).toEqual(['review-canary-v2.csv']);
}, 60_000);

it('[CT-06zzzzzzzzb] r1 S1: a file another process puts in place meanwhile is kept with its rows', () => {
  const root = tmp('meanwhile');
  const csv = join(root, 'review-canary-v2.csv');
  const other = `${CSV_HEADER}\n${'x,'.repeat(15)}other\n`;
  // This process saw no file; the other one is done before its first write.
  beforeWrite.run = (path) => {
    if (!path.startsWith(csv)) return;
    beforeWrite.run = null;
    writeFileSync(csv, other);
  };
  expect(main(['record', '--csv', csv, '--task', 'T1-01', '--engine', 'codex'])).toBe(0);
  expect(beforeWrite.run).toBeNull();
  const text = readFileSync(csv, 'utf8');
  expect(text.startsWith(other)).toBe(true);
  expect(text.trim().split('\n')).toHaveLength(3);
  expect(readdirSync(root)).toEqual(['review-canary-v2.csv']);
});

it('[CT-06zzzzzzzzb] r1 S1: a file without a header is refused, not started over', () => {
  const csv = join(tmp('blank'), 'review-canary-v2.csv');
  for (const text of ['', '\n', 'a,b\n']) {
    writeFileSync(csv, text);
    expect(main(['record', '--csv', csv, '--task', 'T1-01', '--engine', 'codex'])).toBe(2);
    expect(readFileSync(csv, 'utf8')).toBe(text);
  }
});

it('[CT-06zzzzzzzzb] the file in ops/metrics has the header record writes: the old columns and scope', () => {
  const header = (name: string) =>
    readFileSync(join(REPO, 'ops', 'metrics', name), 'utf8').split('\n')[0];
  expect(header('review-canary-v2.csv')).toBe(CSV_HEADER);
  expect(CSV_HEADER).toBe(`${header('review-canary.csv')},scope`);
});
