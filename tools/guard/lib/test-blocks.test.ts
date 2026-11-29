// Unit tests of the test-block comparison of the red check (CT-06p; red check, 规划/11 §2.3
// step 3; orchestrator ruling of 2026-10-18 14:1x).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  ASSERTION_CALL,
  ASSERTION_HELPER_CALL,
  ASSERTION_NAME,
  type ComparedBlock,
  type Module,
  type ModuleImport,
  type PathKind,
  TestParseError,
  compareEachRows,
  compareModifiedBlocks,
  compareOutsideChanged,
  compareSupportFile,
  bracketsNest,
  nestAlignment,
  slideAlignment,
  formatEachTitle,
  formatObjectTitle,
  TITLE_VALUE_TRUNCATE,
  compareTestFile,
  compareTestFileRows,
  forOfRowBlocks,
  forOfRows,
  cook,
  listedDirectories,
  namesWholeBlock,
  mayImportRuleTest,
  mayReadSupport,
  parseTestFile,
  relativeClosure,
  tokenize,
  unchangedTest,
  helperImpact,
  helperNamedInLiteral,
  valueChangeRefusal,
  topLevelHelpers,
  valueSkeleton,
  supportLinesText,
  supportTokensText,
} from './test-blocks.ts';

const HEADER = "import { describe, expect, it } from 'vitest';";
const src = (...lines: string[]): string => `${[HEADER, ...lines].join('\n')}\n`;
const test = (title: string, body = 'expect(1).toBe(1);'): string =>
  `it('${title}', () => {\n  ${body}\n});`;

function blocksOf(base: string, head: string): ComparedBlock[] {
  const c = compareTestFile(base, head);
  if (c.whole) throw new Error(`judged as a whole: ${c.reason}`);
  return c.blocks;
}

/** Title → changed, for the head blocks. */
function changes(base: string, head: string): Record<string, boolean> {
  return Object.fromEntries(blocksOf(base, head).map((b) => [b.title, b.changed]));
}

function whole(base: string, head: string): string {
  const c = compareTestFile(base, head);
  if (!c.whole) throw new Error('compared test by test');
  return c.reason;
}

it('[CT-06p] tokenize: comments and spacing drop out, line breaks, literals and regexes stay', () => {
  const tokens = tokenize("a = /x\\/(/g; // c\nb /* d */ = 'q' / 2;");
  expect(tokens.map((t) => [t.kind, t.text, t.nl])).toEqual([
    ['id', 'a', false],
    ['punct', '=', false],
    ['re', '/x\\/(/g', false],
    ['punct', ';', false],
    ['id', 'b', true],
    ['punct', '=', false],
    ['str', "'q'", false],
    ['punct', '/', false],
    ['num', '2', false],
    ['punct', ';', false],
  ]);
  const tpl = tokenize('`a${f(`b${c}`)}d`')[0];
  expect(tpl?.kind).toBe('tpl');
  expect(tpl?.parts).toEqual(['a', 'd']);
  // A regex after `)` is read as a division: a bracket in it breaks the bracket balance, and the
  // file is then judged as a whole (parseTestFile throws), never misread.
  expect(() => parseTestFile(src('if (x) /\\(/.test(y);'))).toThrow(TestParseError);
  expect(() => tokenize("it('unterminated\n")).toThrow(TestParseError);
  expect(() => tokenize('`open ${x')).toThrow(TestParseError);
  expect(() => tokenize('/* open')).toThrow(TestParseError);
});

it('[CT-06p] cook: string escapes decode exactly; an undecidable escape gives null', () => {
  expect(cook(String.raw`a\n\t\'\"\\\x41\u0042\u{43}`, false)).toBe('a\n\t\'"\\ABC');
  expect(cook('a\\\nb', false)).toBe('ab');
  expect(cook('a\r\nb', true)).toBe('a\nb');
  expect(cook(String.raw`\1`, false)).toBeNull();
  expect(cook(String.raw`\x4`, false)).toBeNull();
  expect(cook(String.raw`\08`, false)).toBeNull();
});

it('[CT-06p] parseTestFile: test blocks are the it / test calls imported from vitest', () => {
  const parsed = parseTestFile(
    [
      "import { describe, it as spec, test, type TestContext } from 'vitest';",
      "import { it as other } from './helpers.ts';",
      'const re = /x/;',
      "spec('[AC-1] plain', () => { expect(re.test('x')).toBe(true); });",
      "test.concurrent('[AC-2] concurrent', () => {});",
      'spec.each([[1], [2]])(\'[AC-3] row %i\', (n) => { spec("inner", () => {}); });',
      "spec.each<[number, string]>([[1, 'a']])('[AC-4] typed $0', () => {});",
      "spec.each`\n  a\n  ${1}\n`('[AC-5] tagged $a', () => {});",
      "other('not vitest', () => {});",
      'const fixtures = spec.extend({ db: async ({}, use) => use(1) });',
      "describe('suite', () => {",
      "  spec(`[AC-6] ${'x'} in suite`, () => {});",
      "  describe.each(['p'])('inner %s', () => { spec('[AC-7] deep', () => {}); });",
      '});',
      'spec(name, () => {});',
    ].join('\n'),
  );
  expect(parsed.blocks.map((b) => b.title)).toEqual([
    '[AC-1] plain',
    '[AC-2] concurrent',
    '[AC-3] row *',
    '[AC-4] typed *',
    '[AC-5] tagged *',
    'suite > [AC-6] * in suite',
    'suite > inner * > [AC-7] deep',
    '*',
  ]);
  // The fixture definition (it.extend) and the foreign `it` stay in the shared rest.
  expect(parsed.shared).toContain('spec . extend');
  expect(parsed.shared).toContain("other ( 'not vitest'");
  const [plain, , row, typed, , suite, deep, wild] = parsed.blocks;
  expect(plain?.pattern.test('[AC-1] plain')).toBe(true);
  expect(plain?.pattern.test('some suite > [AC-1] plain')).toBe(true); // unknown suite prefix
  expect(plain?.pattern.test('[AC-1] plain!')).toBe(false);
  expect(row?.pattern.test('[AC-3] row 2')).toBe(true);
  expect(typed?.pattern.test('[AC-4] typed 1')).toBe(true);
  expect(suite?.pattern.test('suite > [AC-6] x in suite')).toBe(true);
  expect(suite?.pattern.test('[AC-6] x in suite')).toBe(false);
  expect(deep?.pattern.test('suite > inner p > [AC-7] deep')).toBe(true);
  expect(wild?.pattern.test('anything at all')).toBe(true);
});

it('[CT-06p] real red-reporter names map to exactly their own block (vitest 5.0.1 run of a probe file)', () => {
  // The probe file ran under vitest 5.0.1 with the trusted red reporter: plain, template, each
  // (%i %s, $name %#), tagged-template each, a loop, describe and describe.each, .for, escapes.
  const dir = join(import.meta.dirname, 'red-check-fixtures');
  const source = readFileSync(join(dir, 'ct06p-probe.ts.txt'), 'utf8');
  const report = JSON.parse(readFileSync(join(dir, 'ct06p-probe-red.json'), 'utf8')) as {
    testResults: { assertionResults: { fullName: string }[] }[];
  };
  const names = report.testResults[0]?.assertionResults.map((t) => t.fullName) ?? [];
  expect(names).toHaveLength(15);
  const { blocks } = parseTestFile(source);
  for (const name of names) {
    expect(
      blocks.filter((b) => b.pattern.test(name)).map((b) => b.title),
      name,
    ).toHaveLength(1);
  }
  const same = blocksOf(source, source);
  expect(names.every((n) => unchangedTest(n, same))).toBe(true);
});

it('[CT-06p] B1-12f shape: an assertion changed in two tests marks only those two', () => {
  const base = src(test('[AC-1] a'), test('[AC-2] b'), test('[AC-3] c'), test('[AC-4] d'));
  const head = src(
    test('[AC-1] a', '// a new column\n  expect(2).toBe(2);'),
    test('[AC-2] b'),
    test('[AC-3] c'),
    test('[AC-4] d', 'expect([1, 2]).toEqual([1, 2]);'),
  );
  expect(changes(base, head)).toEqual({
    '[AC-1] a': true,
    '[AC-2] b': false,
    '[AC-3] c': false,
    '[AC-4] d': true,
  });
});

it('[CT-06p] comments and indentation do not count; a line break, a literal or a regex does', () => {
  const base = src(test('[AC-1] a', 'expect(f(1, 2)).toBe(3);'), test('[AC-2] b'));
  expect(
    changes(
      base,
      src(
        test('[AC-1] a', '/* why */ expect(f(1,   2)).toBe(3); // same'),
        '// a comment between tests',
        test('[AC-2] b'),
      ),
    ),
  ).toEqual({ '[AC-1] a': false, '[AC-2] b': false });
  const line = src(test('[AC-1] a', 'expect(f(1, 2))\n    .toBe(3);'), test('[AC-2] b'));
  expect(changes(base, line)['[AC-1] a']).toBe(true);
  const literal = src(test('[AC-1] a', "expect(f(1, 2)).toBe('3 ');"), test('[AC-2] b'));
  expect(changes(base, literal)['[AC-1] a']).toBe(true);
  const re = (r: string): string => src(test('[AC-1] a', `expect('x').toMatch(${r});`));
  expect(changes(re('/x/'), re('/x /'))['[AC-1] a']).toBe(true);
  // A regex the lexer reads as a division (after the `)` of an `if`) keeps its spaces: a line
  // with a division is compared with its exact spacing (Codex review r3, S2).
  const after = (r: string): string =>
    src(test('[AC-1] a', `if (true) ${r}.test('a  b') || expect.fail('mismatch');`));
  expect(changes(after('/a b/'), after('/a  b/'))['[AC-1] a']).toBe(true);
  expect(changes(after('/a b/'), after('/a b/'))['[AC-1] a']).toBe(false);
  const division = (d: string): string => src(test('[AC-1] a', `expect(${d}).toBe(2);`));
  expect(changes(division('4 / 2'), division('4  /  2'))['[AC-1] a']).toBe(true);
  expect(changes(division('4 / 2'), division('4 / /* two */ 2'))['[AC-1] a']).toBe(true);
  expect(changes(division('4 / 2'), division('4 / 2'))['[AC-1] a']).toBe(false);
});

it('[CT-06p] a new test, inserted anywhere, is the only changed block', () => {
  const base = src(test('[AC-1] a'), test('[AC-2] b'));
  expect(changes(base, src(test('[AC-1] a'), test('[AC-9] new'), test('[AC-2] b')))).toEqual({
    '[AC-1] a': false,
    '[AC-9] new': true,
    '[AC-2] b': false,
  });
  expect(changes(base, src(test('[AC-1] a'), test('[AC-2] b'), test('[AC-9] new')))).toEqual({
    '[AC-1] a': false,
    '[AC-2] b': false,
    '[AC-9] new': true,
  });
});

it('[CT-06p] a renamed test is new; moved tests and duplicates count as changed', () => {
  const base = src(test('[AC-1] a'), test('[AC-2] b'), test('[AC-3] c'));
  // Renamed: the old title is gone, the new one is a new block.
  expect(changes(base, src(test('[AC-1] a'), test('[AC-2] b2'), test('[AC-3] c')))).toEqual({
    '[AC-1] a': false,
    '[AC-2] b2': true,
    '[AC-3] c': false,
  });
  // Moved: the order of the unchanged tests is kept by the longest run; the moved one changed.
  expect(changes(base, src(test('[AC-3] c'), test('[AC-1] a'), test('[AC-2] b')))).toEqual({
    '[AC-3] c': true,
    '[AC-1] a': false,
    '[AC-2] b': false,
  });
  // Two identical copies: neither has a unique counterpart.
  const dup = blocksOf(
    src(test('[AC-1] a'), test('[AC-1] a')),
    src(test('[AC-1] a'), test('[AC-1] a')),
  );
  expect(dup.map((b) => b.changed)).toEqual([true, true]);
});

it('[CT-06p] describe: moving a test into or between suites changes it; a renamed suite changes the file', () => {
  const base = src(
    test('[AC-1] a'),
    "describe('one', () => {",
    test('[AC-2] b'),
    '});',
    "describe('two', () => {",
    test('[AC-3] c'),
    '});',
  );
  const moved = src(
    "describe('one', () => {",
    test('[AC-1] a'),
    test('[AC-2] b'),
    '});',
    "describe('two', () => {",
    test('[AC-3] c'),
    '});',
  );
  expect(changes(base, moved)).toEqual({
    'one > [AC-1] a': true,
    'one > [AC-2] b': false,
    'two > [AC-3] c': false,
  });
  const across = src(
    test('[AC-1] a'),
    "describe('one', () => {",
    '});',
    "describe('two', () => {",
    test('[AC-2] b'),
    test('[AC-3] c'),
    '});',
  );
  expect(changes(base, across)['two > [AC-2] b']).toBe(true);
  // Two describes with the same header are different suites (Codex review r1, S2).
  const twins = (first: string, second: string): string =>
    src(
      "describe('same', () => {",
      'const k = 1;',
      first,
      '});',
      "describe('same', () => {",
      'const k = 2;',
      second,
      '});',
    );
  expect(changes(twins(test('[AC-1] a'), ''), twins('', test('[AC-1] a')))).toEqual({
    'same > [AC-1] a': true,
  });
  expect(whole(base, base.replace("describe('two'", "describe('three'"))).toContain(
    'code outside the tests changed',
  );
});

it('[CT-06p] a changed row of an inline it.each table changes every case; a top-level table changes the file', () => {
  const each = (rows: string): string =>
    src(
      test('[AC-1] a'),
      `it.each(${rows})('[AC-2] row %s', (n) => {\n  expect(n).toBeTruthy();\n});`,
    );
  expect(changes(each('[[1], [2]]'), each('[[1], [3]]'))).toEqual({
    '[AC-1] a': false,
    '[AC-2] row *': true,
  });
  const table = (rows: string): string =>
    src(`const rows = ${rows};`, test('[AC-1] a'), "it.each(rows)('[AC-2] row %s', () => {});");
  expect(whole(table('[[1], [2]]'), table('[[1], [3]]'))).toContain('code outside the tests');
});

it('[CT-06p] imports, helpers, hooks and loops are shared: any change there changes the file', () => {
  const base = src('const helper = () => 1;', 'beforeEach(() => {});', test('[AC-1] a'));
  expect(whole(base, base.replace('() => 1', '() => 2'))).toContain('code outside the tests');
  expect(
    whole(base, base.replace('beforeEach(() => {});', 'beforeEach(() => { x(); });')),
  ).toContain('code outside the tests');
  expect(
    whole(base, base.replace(HEADER, "import { describe, expect, it, vi } from 'vitest';")),
  ).toContain('code outside the tests');
  expect(whole(base, `${base}const extra = 1;\n`)).toContain('code outside the tests');
  // A loop that generates tests: its header is shared.
  const loop = (xs: string): string =>
    src(`for (const x of ${xs}) {`, '  it(`[AC-1] ${x}`, () => { expect(x).toBeTruthy(); });', '}');
  expect(whole(loop("['a']"), loop("['a', 'b']"))).toContain('code outside the tests');
  expect(changes(loop("['a']"), loop("['a']"))).toEqual({ '[AC-1] *': false });
  // A block moved into another loop (or branch, function …) with the same text is a different
  // block: its place in the shared rest changed (Codex review r2, S2).
  const loops = (first: string, second: string): string =>
    src('for (const n of [1]) {', first, '}', 'for (const n of [2, 3]) {', second, '}');
  const inLoop = 'it(`[AC-1] case ${n}`, () => {\n  expect(n).toBeGreaterThan(0);\n});';
  expect(changes(loops(inLoop, ''), loops('', inLoop))).toEqual({ '[AC-1] case *': true });
  expect(changes(loops(inLoop, ''), loops(inLoop, ''))).toEqual({ '[AC-1] case *': false });
});

it('[CT-06p] a file that cannot be read as tests is judged as a whole', () => {
  const ok = src(test('[AC-1] a'));
  expect(whole("it('open\n", ok)).toContain('at the base cannot be read');
  expect(whole(ok, `${ok}const x = <div>don't</div>;\n`)).toContain('cannot be read as tests');
  expect(whole(ok, `${ok}f(;\n`.replace('f(;', 'f(]'))).toContain('cannot be read as tests');
});

it('[CT-06p] unchangedTest: exactly one matching block, and that block unchanged', () => {
  const base = src(test('[AC-1] a'), 'it(`[AC-2] ${n} b`, () => {});');
  const same = blocksOf(base, base);
  expect(unchangedTest('[AC-1] a', same)).toBe(true);
  expect(unchangedTest('[AC-2] 7 b', same)).toBe(true);
  expect(unchangedTest('[AC-3] unknown', same)).toBe(false);
  expect(unchangedTest('', same)).toBe(false);
  // A block whose title is not a literal matches every name: nothing it could share is exempt.
  const wild = src(test('[AC-1] a'), 'it(name, () => {});');
  const ambiguous = blocksOf(wild, wild);
  expect(unchangedTest('[AC-1] a', ambiguous)).toBe(false);
  // A changed block that matches keeps the test required even if another block matches too.
  const changed = blocksOf(
    base,
    src(test('[AC-1] a', 'expect(2).toBe(2);'), 'it(`[AC-2] ${n} b`, () => {});'),
  );
  expect(unchangedTest('[AC-1] a', changed)).toBe(false);
  expect(unchangedTest('[AC-2] x b', changed)).toBe(true);
});

const mod = (path: string, text: string): Module => {
  const [closure] = relativeClosure(
    path,
    (p) => (p === path ? text : null),
    () => true,
  );
  return closure as Module;
};

it('[CT-06p] relativeClosure follows relative code files the test code names, within the walk', () => {
  const files: Record<string, string> = {
    'test/spec/a/x.test.ts':
      "import { h } from './helpers.ts';\nimport { y } from '../../../apps/api/src/y.ts';\nconst u = new URL('./data.csv', import.meta.url);",
    'test/spec/a/helpers.ts': "export { k } from './deep/k.js';",
    'test/spec/a/deep/k.ts': 'export const k = 1;',
    'apps/api/src/y.ts': 'export const y = 1;',
  };
  const closure = relativeClosure(
    'test/spec/a/x.test.ts',
    (p) => files[p] ?? null,
    (p) => p.startsWith('test/'),
  );
  expect(closure.map((m) => m.path)).toEqual([
    'test/spec/a/x.test.ts',
    'test/spec/a/helpers.ts',
    'test/spec/a/deep/k.ts',
  ]);
});

it('[CT-06p] mayReadSupport: a support file named, loaded, listed or named after the test counts', () => {
  const file = 'test/spec/l/rules.test.ts';
  const plain = mod(file, "import { it } from 'vitest';\nit('x', () => {});");
  expect(mayReadSupport(file, 'test/spec/m/expected.csv', [plain])).toBeNull();
  expect(
    mayReadSupport(file, 'test/spec/l/expected.csv', [
      mod(file, "const u = new URL('./expected.csv', import.meta.url);"),
    ]),
  ).toContain('names expected.csv');
  expect(
    mayReadSupport(file, 'test/spec/l/expected.csv', [mod(file, "load(`${dir}/${'expected'}`);")]),
  ).toContain('names expected');
  expect(
    mayReadSupport(file, 'test/spec/l/rows.csv', [
      mod(file, 'for (const f of readdirSync(here)) load(f);'),
    ]),
  ).toContain('readdirSync');
  expect(
    mayReadSupport(file, 'test/spec/l/rows.csv', [
      mod(file, 'const m = await import(`./${n}.ts`);'),
    ]),
  ).toContain('computed name');
  expect(
    mayReadSupport(file, 'test/spec/l/rows.csv', [
      mod(file, 'const r = createRequire(import.meta.url);'),
    ]),
  ).toContain('createRequire');
  expect(
    mayReadSupport(file, 'test/spec/l/helpers.ts', [plain, mod('test/spec/l/helpers.ts', '')]),
  ).toContain('loads test/spec/l/helpers.ts');
  expect(mayReadSupport(file, 'test/spec/l/__snapshots__/rules.test.ts.snap', [plain])).toContain(
    'named after it',
  );
  expect(
    mayReadSupport(file, 'test/spec/l/__screenshots__/rules.test.ts/x.png', [plain]),
  ).toContain('named after it');
  // CT-06r (B1-12g): a same-named test in another directory is another test, not a snapshot.
  expect(mayReadSupport(file, 'test/spec/other/rules.test.ts', [plain])).toBeNull();
  expect(
    mayReadSupport(file, 'test/spec/other/__snapshots__/rules.test.ts.snap', [plain]),
  ).toBeNull();
  expect(mayReadSupport(file, 'test/spec/l/sub/rules.test.ts.snap', [plain])).toContain(
    'named after it',
  );
  expect(mayReadSupport(file, 'test/spec/l/rows.csv', [mod(file, "it('open\n")])).toContain(
    'cannot be read as code',
  );
  // A literal dynamic import is fine; an unrelated word is fine.
  expect(
    mayReadSupport(file, 'test/spec/l/rows.csv', [
      mod(file, "await import('./other.ts'); 'rowsx';"),
    ]),
  ).toBeNull();
});

// CT-06r (after B1-12g): directory listings are resolved statically; only a listing of a directory
// that holds the support file (or one that cannot be resolved) makes the test file read it.
const FIXTURES = join(import.meta.dirname, 'red-check-fixtures');
const listed = (path: string, text: string) => listedDirectories(tokenize(text), path);

it('[CT-06r] listedDirectories resolves literals, constants, path.join / resolve / dirname, URLs and function parameters', () => {
  const file = 'test/spec/platform/queue/contract.test.ts';
  // The B1-12g shape: constants from import.meta.url, a recursive helper called twice.
  expect(
    listed(
      file,
      `import path from 'node:path';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_SRC = path.resolve(HERE, '../../../../apps/api/src');
const QUEUE_DIR = path.join(API_SRC, 'modules/platform/queue');
function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return tsFiles(full);
    return [full];
  });
}
const a = tsFiles(API_SRC);
const b = tsFiles(QUEUE_DIR);
`,
    ),
  ).toEqual({ dirs: ['apps/api/src', 'apps/api/src/modules/platform/queue'], unresolved: null });
  // Literals, __dirname, import.meta.dirname, new URL, join / resolve with literal segments, a
  // parenthesised expression, .pathname of a URL, an arrow function parameter.
  expect(
    listed(
      'test/spec/a/x.test.ts',
      `const ROOT = new URL('../../', import.meta.url);
const D1 = join(__dirname, 'data');
const D2 = resolve(import.meta.dirname, '..', 'shared');
readdirSync(D1, { withFileTypes: true });
readdirSync((D2));
readdirSync(new URL('./seeds/', ROOT).pathname);
readdirSync(fileURLToPath(new URL('./pages', import.meta.url)));
const list = (p: string) => { for (const e of readdirSync(new URL(p, ROOT))) use(e); };
list('./db/migrations');
`,
    ),
  ).toEqual({
    dirs: [
      'test/db/migrations',
      'test/seeds',
      'test/spec/a/data',
      'test/spec/a/pages',
      'test/spec/shared',
    ],
    unresolved: null,
  });
  // Not resolved: a computed directory, a parameter never called from outside, a bare literal
  // without ./ (the working directory is unknown), a path above the repository, a listing inside a
  // template expression, a call without arguments.
  const cases: [string, string][] = [
    ['readdirSync(process.cwd());', 'cannot be resolved statically'],
    // Codex review r1, S2: a file-system path literal is relative to the working directory, which
    // is not known — not to the module.
    ["readdirSync('./fixtures');", 'cannot be resolved statically'],
    ["readdirSync('./test/spec/a/data');", 'cannot be resolved statically'],
    ["readdirSync(join('./x', 'data'));", 'cannot be resolved statically'],
    ["function f(d) { return readdirSync(d); }\nf('./data');", 'cannot be resolved statically'],
    // Codex review r1, S2: a constant whose initialiser goes on past the resolved part is unknown.
    [
      "const D = new URL('./unused/', import.meta.url).pathname.replace('unused', 'data');\nreaddirSync(D);",
      'cannot be resolved statically',
    ],
    ["const D = join(__dirname, 'a') + '/b';\nreaddirSync(D);", 'cannot be resolved statically'],
    ["const D = join(__dirname, 'a').slice(1);\nreaddirSync(D);", 'cannot be resolved statically'],
    // Codex review r3, S2: a name declared twice (a same-named local elsewhere) is no constant.
    [
      "const D = join(__dirname, 'data');\nfunction unused() { const D = join(__dirname, 'other'); }\nreaddirSync(D);",
      'cannot be resolved statically',
    ],
    // Codex review r3, S2: a recursive call that may leave the listed tree is not resolved.
    [
      "function scan(d, up) { const rows = readdirSync(d); if (up) scan(dirname(d), false); return rows; }\nscan(join(__dirname, 'data'), true);",
      'cannot be resolved statically',
    ],
    [
      "function scan(d) { for (const n of readdirSync(d)) scan(join(__dirname, n)); }\nscan(join(__dirname, 'data'));",
      'cannot be resolved statically',
    ],
    // Codex review r2, S2: a reassigned name is no constant.
    [
      "let D = join(__dirname, 'a');\nD = somewhere();\nreaddirSync(D);",
      'cannot be resolved statically',
    ],
    [
      'function f(d) { return readdirSync(d); }',
      'in f() on a directory that cannot be resolved statically',
    ],
    ["readdirSync('db/migrations');", 'cannot be resolved statically'],
    ["readdirSync(join(__dirname, '../../../../../..'));", 'cannot be resolved statically'],
    ['const x = `${readdirSync(dir).length}`;', 'inside a template expression'],
    ['opendirSync();', 'without a directory'],
    [
      'function f(d) { return readdirSync(d); }\nf(dirOf(x));',
      'in f() on a directory that cannot be resolved statically',
    ],
  ];
  for (const [text, reason] of cases) {
    const r = listed('test/spec/a/x.test.ts', text);
    expect(r.unresolved, text).toContain(reason);
  }
  // A recursive call stays in the tree: the parameter itself, join(param, …), a local const of it.
  for (const body of [
    'scan(d)',
    'scan(join(d, n))',
    'scan(path.join(d, n))',
    'const full = path.join(d, n); scan(full)',
  ]) {
    expect(
      listed(
        'test/spec/a/x.test.ts',
        `function scan(d) { for (const n of readdirSync(d)) { ${body}; } }\nscan(join(__dirname, 'data'));`,
      ),
      body,
    ).toEqual({ dirs: ['test/spec/a/data'], unresolved: null });
  }
  // Codex review r2, S2: a parameter shadows a same-named constant; the call site decides.
  expect(
    listed(
      'test/spec/a/x.test.ts',
      "const dir = join(__dirname, 'unused');\nfunction load(dir) { return readdirSync(dir); }\nload(join(__dirname, 'data'));",
    ),
  ).toEqual({ dirs: ['test/spec/a/data'], unresolved: null });
  // … and a call site inside another function whose parameter shadows the constant is unresolved.
  expect(
    listed(
      'test/spec/a/x.test.ts',
      "const dir = join(__dirname, 'unused');\nfunction load(d) { return readdirSync(d); }\nfunction outer(dir) { return load(dir); }",
    ).unresolved,
  ).toContain('cannot be resolved statically');
  // The repository root: `new URL('../../../', import.meta.url)` from test/spec/a resolves to ''.
  expect(
    listed(
      'test/spec/a/x.test.ts',
      "readdirSync(new URL('../../../', import.meta.url), { recursive: true });",
    ),
  ).toEqual({ dirs: [''], unresolved: null });
  // A resolved call next to an unresolved one: the resolved directory is kept, the reason too.
  const mixed = listed(
    'test/spec/a/x.test.ts',
    "readdirSync(join(__dirname, 'data')); readdirSync(somewhere);",
  );
  expect(mixed.dirs).toEqual(['test/spec/a/data']);
  expect(mixed.unresolved).toContain('cannot be resolved statically');
  // No listing at all.
  expect(listed('test/spec/a/x.test.ts', "it('x', () => {});")).toEqual({
    dirs: [],
    unresolved: null,
  });
});

it('[CT-06r] mayReadSupport: a listed directory counts only for the files it holds; an unresolved listing counts for everything', () => {
  const file = 'test/spec/l/rules.test.ts';
  const lists = mod(
    file,
    "const D = join(__dirname, 'data');\nfor (const f of readdirSync(D)) load(f);",
  );
  expect(lists.lists).toEqual(['test/spec/l/data']);
  expect(mayReadSupport(file, 'test/spec/l/data/rows.csv', [lists])).toBe(
    `${file} lists test/spec/l/data, which holds test/spec/l/data/rows.csv`,
  );
  expect(mayReadSupport(file, 'test/spec/l/data/deep/rows.csv', [lists])).toContain(
    'lists test/spec/l/data',
  );
  expect(mayReadSupport(file, 'test/spec/l/other.csv', [lists])).toBeNull();
  expect(mayReadSupport(file, 'test/spec/l/rows.csv', [lists])).toBeNull();
  // The word rule of CT-06p is untouched: a support file named like a literal still counts.
  expect(mayReadSupport(file, 'test/spec/l/data.csv', [lists])).toContain('names data');
  // Codex review r2, S2: a listing of the repository root ('') holds every file.
  const root = mod(
    file,
    "for (const f of readdirSync(new URL('../../../', import.meta.url), { recursive: true })) load(f);",
  );
  expect(root.lists).toEqual(['']);
  expect(mayReadSupport(file, 'test/spec/m/other.csv', [root])).toBe(
    `${file} lists , which holds test/spec/m/other.csv`,
  );
  const vague = mod(file, 'for (const f of readdirSync(here)) load(f);');
  expect(mayReadSupport(file, 'test/spec/m/other.csv', [vague])).toBe(
    `${file} may read test/spec/m/other.csv: it uses readdirSync(…) on a directory that cannot be resolved statically`,
  );
});

it('[CT-06r] the two B1-12g files: a same-named test elsewhere and a listing of apps/api/src no longer make them whole', () => {
  const read = (p: string): string => readFileSync(join(FIXTURES, `b112g-${p}.txt`), 'utf8');
  const files: Record<string, string> = {
    'test/spec/platform/events/contract.test.ts': read('events-contract.test.ts'),
    'test/spec/platform/queue/contract.test.ts': read('queue-contract.test.ts'),
    'test/spec/platform/events/kit.ts': read('events-kit.ts'),
    'test/spec/platform/queue/kit.ts': read('queue-kit.ts'),
    'test/spec/platform/db/kit.ts': read('db-kit.ts'),
  };
  const closureOf = (file: string) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  // What B1-12g changed inside its test_paths besides each file itself.
  const supports = [
    'test/spec/platform/events/contract.test.ts',
    'test/spec/platform/queue/contract.test.ts',
    ...[
      'consumer.int.test.ts',
      'db-kit.ts',
      'delivery.int.test.ts',
      'fixtures.ts',
      'render.test.ts',
      'templates.int.test.ts',
      'wiring.test.ts',
      'worker-kit.ts',
    ].map((n) => `test/spec/notification/risk-state-message/${n}`),
  ];
  const events = 'test/spec/platform/events/contract.test.ts';
  const queue = 'test/spec/platform/queue/contract.test.ts';
  const eventsClosure = closureOf(events);
  const queueClosure = closureOf(queue);
  expect(eventsClosure.map((m) => m.path)).toEqual([
    events,
    'test/spec/platform/events/kit.ts',
    'test/spec/platform/queue/kit.ts',
  ]);
  expect(queueClosure.map((m) => m.path)).toEqual([
    queue,
    'test/spec/platform/db/kit.ts',
    'test/spec/platform/queue/kit.ts',
  ]);
  // ① events/contract.test.ts: queue/contract.test.ts is another test, not its snapshot.
  for (const s of supports) {
    if (s !== events) expect(mayReadSupport(events, s, eventsClosure), s).toBeNull();
  }
  // ② queue/contract.test.ts lists apps/api/src and its queue module only.
  expect(queueClosure[0]?.lists).toEqual(['apps/api/src', 'apps/api/src/modules/platform/queue']);
  expect(queueClosure[0]?.dynamic).toBeNull();
  for (const s of supports) {
    if (s !== queue) expect(mayReadSupport(queue, s, queueClosure), s).toBeNull();
  }
  // A file under the listed tree would still count.
  expect(
    mayReadSupport(queue, 'apps/api/src/modules/platform/queue/zz-added.ts', queueClosure),
  ).toBe(
    `${queue} lists apps/api/src, which holds apps/api/src/modules/platform/queue/zz-added.ts`,
  );
});

// CT-06w (B1-12g red/4): the two platform contract tests import `./kit.ts` of their own
// directory; the task changed test/spec/identity/step-up-verify/kit.ts. The name rule matched
// the basename `kit.ts` and judged 27 unchanged tests whole.
const B112G_R4_FILES = (): Record<string, string> => {
  const read = (p: string): string => readFileSync(join(FIXTURES, `b112g-${p}.txt`), 'utf8');
  return {
    // The implementation modules the fixtures import (outside the test code: not followed).
    ...Object.fromEntries(B112G_IMPL.map((p) => [p, ''])),
    'test/spec/platform/events/contract.test.ts': read('events-contract.test.ts'),
    'test/spec/platform/queue/contract.test.ts': read('queue-contract.test.ts'),
    'test/spec/platform/events/kit.ts': read('events-kit.ts'),
    'test/spec/platform/queue/kit.ts': read('queue-kit.ts'),
    'test/spec/platform/db/kit.ts': read('db-kit.ts'),
    'test/spec/identity/step-up-verify/kit.ts': read('identity-step-up-verify-kit.ts'),
  };
};
const B112G_IMPL = [
  'events/index.ts',
  'logging/redaction.ts',
  'logging/logger.ts',
  'queue/index.ts',
  'db/index.ts',
  'config/index.ts',
].map((p) => `apps/api/src/modules/platform/${p}`);
/** What B1-12g changed inside its test_paths at red/4 (couli-runs/B1-12g/red/4). */
const B112G_R4_SUPPORTS = [
  'test/spec/platform/events/contract.test.ts',
  'test/spec/platform/queue/contract.test.ts',
  'test/spec/platform/idempotency/abandon-route/http-kit.ts',
  'test/spec/identity/identity-level/http-kit.ts',
  'test/spec/identity/sms-codes/http-kit.ts',
  'test/spec/identity/step-up-verify/kit.ts',
  ...[
    'consumer.int.test.ts',
    'db-kit.ts',
    'delivery.int.test.ts',
    'fixtures.ts',
    'reauth.int.test.ts',
    'render.test.ts',
    'templates.int.test.ts',
    'wiring.test.ts',
    'worker-kit.ts',
  ].map((n) => `test/spec/notification/risk-state-message/${n}`),
];

it('[CT-06w] the two B1-12g files (red/4): `./kit.ts` of their own directory is not the identity kit the task changed', () => {
  const files = B112G_R4_FILES();
  const closureOf = (file: string) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  const events = 'test/spec/platform/events/contract.test.ts';
  const queue = 'test/spec/platform/queue/contract.test.ts';
  const eventsClosure = closureOf(events);
  const queueClosure = closureOf(queue);
  // The imports resolve to the files of their own directories; a package stays unresolved.
  const resolved = (c: readonly Module[]) =>
    Object.fromEntries((c[0] as Module).imports.map((i) => [i.spec, i.resolved]));
  expect(resolved(eventsClosure)).toMatchObject({
    './kit.ts': 'test/spec/platform/events/kit.ts',
    '../queue/kit.ts': 'test/spec/platform/queue/kit.ts',
    vitest: null,
  });
  expect(resolved(queueClosure)).toMatchObject({
    './kit.ts': 'test/spec/platform/queue/kit.ts',
    '../db/kit.ts': 'test/spec/platform/db/kit.ts',
  });
  expect((eventsClosure[0] as Module).imports.find((i) => i.spec === 'vitest')?.why).toBe(
    'a package (a bare specifier; tsconfig paths are not used by Vitest here)',
  );
  // The identity kit is in neither closure.
  expect(eventsClosure.map((m) => m.path)).toEqual([
    events,
    'test/spec/platform/events/kit.ts',
    'test/spec/platform/queue/kit.ts',
  ]);
  expect(queueClosure.map((m) => m.path)).toEqual([
    queue,
    'test/spec/platform/db/kit.ts',
    'test/spec/platform/queue/kit.ts',
  ]);
  // The kits are closed (no file-system access, import.meta, mock, listing or unread import).
  for (const m of [...eventsClosure.slice(1), ...queueClosure.slice(1)]) {
    expect([m.path, m.closed, m.opaque]).toEqual([m.path, true, null]);
  }
  // The roots (r6): events/contract.test.ts is closed; queue/contract.test.ts reads apps/api/src
  // itself (readdirSync / readFileSync from import.meta.url) — not closed, but those reads are
  // judged on its own text by the name and listing rules, so it masks nothing either way
  // (unjudged null) and the closure-wide fallback does not apply.
  expect([eventsClosure[0]?.closed, eventsClosure[0]?.unjudged]).toEqual([true, null]);
  expect([queueClosure[0]?.closed, queueClosure[0]?.unjudged, queueClosure[0]?.lists]).toEqual([
    false,
    null,
    ['apps/api/src', 'apps/api/src/modules/platform/queue'],
  ]);
  // The 27 unchanged tests of red/4: neither file may read any changed support file.
  for (const s of B112G_R4_SUPPORTS) {
    if (s !== events) expect(mayReadSupport(events, s, eventsClosure), s).toBeNull();
    if (s !== queue) expect(mayReadSupport(queue, s, queueClosure), s).toBeNull();
  }
});

it('[CT-06w] the same `./kit.ts` that the task did change still makes the file whole', () => {
  const files = B112G_R4_FILES();
  const events = 'test/spec/platform/events/contract.test.ts';
  const closure = relativeClosure(
    events,
    (p) => files[p] ?? null,
    (p) => p.startsWith('test/'),
  );
  expect(mayReadSupport(events, 'test/spec/platform/events/kit.ts', closure)).toBe(
    'it loads test/spec/platform/events/kit.ts',
  );
  expect(mayReadSupport(events, 'test/spec/platform/queue/kit.ts', closure)).toBe(
    'it loads test/spec/platform/queue/kit.ts',
  );
  // A support file the closure does not follow (data) counts through the resolved import.
  const file = 'test/spec/l/rules.test.ts';
  const rows: Record<string, string> = {
    [file]: "import rows from './rows.json';",
    'test/spec/l/rows.json': '[]',
  };
  const data = relativeClosure(
    file,
    (p) => rows[p] ?? null,
    (p) => p.startsWith('test/'),
  );
  expect(mayReadSupport(file, 'test/spec/l/rows.json', data)).toBe(
    `${file} imports test/spec/l/rows.json (./rows.json)`,
  );
  // A code file that `follow` keeps out of the closure counts the same way.
  const kept = relativeClosure(
    file,
    (p) => ({ [file]: "import { k } from './kit.ts';", 'test/spec/l/kit.ts': '' })[p] ?? null,
    () => false,
  );
  expect(kept.map((m) => m.path)).toEqual([file]);
  expect(mayReadSupport(file, 'test/spec/l/kit.ts', kept)).toBe(
    `${file} imports test/spec/l/kit.ts (./kit.ts)`,
  );
});

it('[CT-06w] an import that cannot be resolved keeps the name rules, and the reason says so', () => {
  const file = 'test/spec/l/rules.test.ts';
  const support = 'test/spec/identity/step-up-verify/kit.ts';
  // A package whose specifier carries the name: not a repository file, so it counts as before.
  const pkg = mod(file, "import { k } from 'fixtures-pkg/kit.ts';");
  expect(mayReadSupport(file, support, [pkg])).toBe(
    `${file} names kit.ts in an unresolved import fixtures-pkg/kit.ts (a package (a bare specifier; tsconfig paths are not used by Vitest here))`,
  );
  // A relative import of a file that does not exist at the head.
  const gone = mod(file, "import { k } from './kit.ts';");
  expect((gone.imports[0] as ModuleImport).resolved).toBeNull();
  expect(mayReadSupport(file, support, [gone])).toBe(
    `${file} names kit.ts in an unresolved import ./kit.ts (no file at test/spec/l/kit.ts)`,
  );
  // The word rule the same way (an extension-less specifier).
  const word = mod(file, "import { k } from 'fixtures-pkg/kit';");
  expect(mayReadSupport(file, support, [word])).toBe(
    `${file} names kit in an unresolved import fixtures-pkg/kit (a package (a bare specifier; tsconfig paths are not used by Vitest here))`,
  );
  // One that leaves the repository.
  const out = mod('test/x.test.ts', "import { k } from '../../kit.ts';");
  expect(mayReadSupport('test/x.test.ts', support, [out])).toBe(
    `test/x.test.ts names kit.ts in an unresolved import ../../kit.ts (it leaves the repository)`,
  );
  // A template specifier, vi.mock and new URL are not imports: the name rules apply unchanged.
  const files: Record<string, string> = { 'test/spec/l/kit.ts': '' };
  const other = (text: string) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  expect(mayReadSupport(file, support, other('const m = await import(`./kit.ts`);'))).toBe(
    `${file} names kit.ts`,
  );
  expect(mayReadSupport(file, support, other("vi.mock('./kit.ts', () => ({}));"))).toBe(
    `${file} names kit.ts`,
  );
  expect(mayReadSupport(file, support, other("new URL('./kit.ts', import.meta.url);"))).toBe(
    `${file} names kit.ts`,
  );
  // The name elsewhere in the file (a comment, another literal) still counts even when the
  // import of the same name resolves to another file.
  expect(
    mayReadSupport(file, support, other("import { k } from './kit.ts'; // see kit.ts of identity")),
  ).toBe(`${file} names kit.ts`);
  expect(
    mayReadSupport(file, support, other("import { k } from './kit.ts';\nload('../identity/kit');")),
  ).toBe(`${file} names kit`);
  // Resolved to another file, nothing else names it: not this support file.
  expect(mayReadSupport(file, support, other("import { k } from './kit.ts';"))).toBeNull();
  expect(mayReadSupport(file, support, other("import { k } from './kit';"))).toBeNull();
  expect(mayReadSupport(file, support, other("export * from './kit.js';"))).toBeNull();
  expect(mayReadSupport(file, support, other("const k = await import('./kit.ts');"))).toBeNull();
  expect(mayReadSupport(file, support, other("import './kit.ts?raw';"))).toBeNull();
});

it('[CT-06w] `#…` imports resolve through the nearest package.json where one entry is certain; a bare specifier is a package', () => {
  const file = 'test/spec/l/rules.test.ts';
  const support = 'test/spec/identity/step-up-verify/kit.ts';
  const base: Record<string, string> = {
    'test/kits/kit.ts': '',
    'test/kits/data/kit.ts': '',
    'test/other/kit.ts': '',
    'test/support/kit.ts': '',
    'test/package.json': JSON.stringify({
      imports: {
        '#kits/*': './kits/*.ts',
        '#one': './kits/kit.ts',
        '#cond': { default: './kits/kit.ts' },
        '#pkg': 'some-package',
        '#up': '../tsconfig.json',
        // Codex reviews r1, r2: Node and Vite's resolver rank two matching patterns differently
        // (longest prefix vs longest key): not decided here.
        '#same/*': './other/kit.ts',
        '#same/*.ts': './support/kit.ts',
        '#folder/': './other/',
        // Codex review r1: only the first `#` belongs to the specifier, the rest is a fragment.
        '#kit.ts': './support/kit.ts',
        '#kit.ts#preview': './other/kit.ts',
      },
    }),
    // tsconfig paths are not consulted (Vitest does not enable them here).
    'tsconfig.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@kits/*': ['test/kits/*'] } },
    }),
  };
  const closure = (text: string, files = base) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  const imports = (text: string, files = base) =>
    (closure(text, files)[0] as Module).imports.map((i) => [i.spec, i.resolved, i.why]);
  expect(
    imports(
      [
        "import { a } from '#kits/kit';",
        "import { b } from '#one';",
        "import { c } from '#cond';",
        "import { d } from '#none';",
        "import { e } from '#pkg';",
        "import { f } from '#same/kit.ts';",
        "import { g } from '#kit.ts#preview';",
        "import { h } from '#one?raw';",
        "import { i } from '#folder/kit.ts';",
        "import { j } from '#up';",
        "import { k } from '#kits/';",
      ].join('\n'),
    ),
  ).toEqual([
    ['#kits/kit', 'test/kits/kit.ts', null],
    ['#one', 'test/kits/kit.ts', null],
    ['#cond', null, 'test/package.json imports #cond is conditional'],
    ['#none', null, 'test/package.json maps no imports entry to #none'],
    ['#pkg', null, 'test/package.json imports #pkg is not a plain ./ path'],
    ['#same/kit.ts', null, 'test/package.json cannot decide the imports entry for #same/kit.ts'],
    ['#kit.ts#preview', 'test/support/kit.ts', null],
    ['#one?raw', 'test/kits/kit.ts', null],
    [
      '#folder/kit.ts',
      null,
      'test/package.json cannot decide the imports entry for #folder/kit.ts',
    ],
    ['#up', null, 'test/package.json imports #up is not a plain ./ path'],
    ['#kits/', null, 'test/package.json cannot decide the imports entry for #kits/'],
  ]);
  // `#same/kit.ts` is undecided and names the support file: whole; `#kit.ts#preview` loads it.
  expect(
    mayReadSupport(file, 'test/support/kit.ts', closure("import { f } from '#same/kit.ts';")),
  ).toBe(
    `${file} names kit.ts in an unresolved import #same/kit.ts (test/package.json cannot decide the imports entry for #same/kit.ts)`,
  );
  expect(
    mayReadSupport(file, 'test/support/kit.ts', closure("import { g } from '#kit.ts#preview';")),
  ).toBe('it loads test/support/kit.ts');
  expect(imports("import { a } from '@kits/kit';\nimport { b } from 'vitest';")).toEqual([
    ['@kits/kit', null, 'a package (a bare specifier; tsconfig paths are not used by Vitest here)'],
    ['vitest', null, 'a package (a bare specifier; tsconfig paths are not used by Vitest here)'],
  ]);
  expect(mayReadSupport(file, support, closure("import { a } from '@kits/kit';"))).toBe(
    `${file} names kit in an unresolved import @kits/kit (a package (a bare specifier; tsconfig paths are not used by Vitest here))`,
  );
  // Resolved elsewhere: not the identity kit; a resolved `#` import is followed.
  const c = closure("import { a } from '#kits/kit';\nimport { b } from '#kits/data/kit';");
  expect(c.map((m) => m.path)).toEqual([file, 'test/kits/kit.ts', 'test/kits/data/kit.ts']);
  expect(mayReadSupport(file, support, c)).toBeNull();
  expect(mayReadSupport(file, 'test/kits/kit.ts', c)).toBe('it loads test/kits/kit.ts');
  // A package.json that cannot be parsed: unresolved, conservative.
  const broken = { ...base, 'test/package.json': '{ imports: }' };
  expect(imports("import { a } from '#one';", broken)).toEqual([
    ['#one', null, 'test/package.json cannot be parsed'],
  ]);
  expect(mayReadSupport(file, support, closure("import { a } from '#kit.ts';", broken))).toBe(
    `${file} names kit.ts in an unresolved import #kit.ts (test/package.json cannot be parsed)`,
  );
  // Codex review r2: a nearer package.json that is not a regular file (a symbolic link) stops the
  // search — the runtime would read it, the gate cannot.
  const linked: Record<string, string> = {
    ...base,
    'test/spec/l/package.json': '../../../config/imports.json',
  };
  const kinds = (p: string): PathKind =>
    p === 'test/spec/l/package.json' ? 'other' : linked[p] === undefined ? 'absent' : 'file';
  const viaLink = relativeClosure(
    file,
    (p) => (p === file ? "import { a } from '#kit.ts';" : (linked[p] ?? null)),
    (p) => p.startsWith('test/'),
    kinds,
  );
  expect((viaLink[0] as Module).imports[0]?.why).toBe(
    'test/spec/l/package.json is not a regular file',
  );
  expect(mayReadSupport(file, 'test/spec/l/support/kit.ts', viaLink)).toBe(
    `${file} names kit.ts in an unresolved import #kit.ts (test/spec/l/package.json is not a regular file)`,
  );
});

it('[CT-06w] a relative import resolves only where one file is certain (Codex reviews r1, r2)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/identity/step-up-verify/kit.ts';
  const closure = (text: string, files: Record<string, string>, kindOf?: (p: string) => PathKind) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
      kindOf,
    );
  const why = (text: string, files: Record<string, string>, kindOf?: (p: string) => PathKind) =>
    (closure(text, files, kindOf)[0] as Module).imports.map((i) => i.resolved ?? i.why);
  /** An in-memory tree with directories and `other` paths (symbolic links) marked. */
  const tree = (files: Record<string, string>, dirs: string[] = [], others: string[] = []) => {
    const kindOf = (p: string): PathKind =>
      others.includes(p)
        ? 'other'
        : dirs.includes(p)
          ? 'dir'
          : files[p] === undefined
            ? 'absent'
            : 'file';
    return { files, kindOf };
  };
  // `./kit` with both kit.js and kit.ts: Vite picks one by its extension order; not certain here.
  expect(
    why("import { k } from './kit';", { 'test/spec/a/kit.js': '', 'test/spec/a/kit.ts': '' }),
  ).toEqual(['test/spec/a/kit is ambiguous (test/spec/a/kit.js, test/spec/a/kit.ts)']);
  // `./kit` with only kit.ts: that file; a directory with only index.ts: that file; both: ambiguous.
  expect(why("import { k } from './kit';", { 'test/spec/a/kit.ts': '' })).toEqual([
    'test/spec/a/kit.ts',
  ]);
  const dirIndex = tree({ 'test/spec/a/kit/index.ts': '' }, ['test/spec/a/kit']);
  expect(why("import { k } from './kit';", dirIndex.files, dirIndex.kindOf)).toEqual([
    'test/spec/a/kit/index.ts',
  ]);
  const both = tree({ 'test/spec/a/kit.ts': '', 'test/spec/a/kit/index.ts': '' }, [
    'test/spec/a/kit',
  ]);
  expect(why("import { k } from './kit';", both.files, both.kindOf)).toEqual([
    'test/spec/a/kit is ambiguous (test/spec/a/kit.ts, test/spec/a/kit/index.ts)',
  ]);
  // Without kinds, a directory is unknown to the in-memory tree: its index is not found.
  expect(why("import { k } from './kit';", { 'test/spec/a/kit/index.ts': '' })).toEqual([
    'no file at test/spec/a/kit',
  ]);
  // A directory with a package.json: its entry decides, not resolved here.
  const pkgDir = tree(
    { 'test/spec/a/kit/package.json': '{"main":"./kit.ts"}', 'test/spec/a/kit/index.ts': '' },
    ['test/spec/a/kit'],
  );
  expect(why("import { k } from './kit';", pkgDir.files, pkgDir.kindOf)).toEqual([
    'test/spec/a/kit is a package directory (test/spec/a/kit/package.json)',
  ]);
  // Codex review r2: `./kit?raw` with a file called `kit` next to kit.ts loads `kit` itself.
  expect(
    why("import raw from './kit?raw';", { 'test/spec/a/kit': 'rows', 'test/spec/a/kit.ts': '' }),
  ).toEqual(['test/spec/a/kit']);
  expect(
    mayReadSupport(
      file,
      'test/spec/a/kit',
      closure("import raw from './kit?raw';", {
        'test/spec/a/kit': 'rows',
        'test/spec/a/kit.ts': '',
      }),
    ),
  ).toBe(`${file} imports test/spec/a/kit (./kit?raw)`);
  // `./kit.js`: the .js file when it exists, else the .ts file; `./kit.jsx` is not rewritten.
  expect(
    why("import { k } from './kit.js';", { 'test/spec/a/kit.js': '', 'test/spec/a/kit.ts': '' }),
  ).toEqual(['test/spec/a/kit.js']);
  expect(why("import { k } from './kit.js';", { 'test/spec/a/kit.ts': '' })).toEqual([
    'test/spec/a/kit.ts',
  ]);
  expect(why("import { k } from './kit.jsx';", { 'test/spec/a/kit.tsx': '' })).toEqual([
    'no file at test/spec/a/kit.jsx',
  ]);
  // In each uncertain case the name rules apply as before.
  expect(
    mayReadSupport(
      file,
      support,
      closure("import { k } from './kit';", {
        'test/spec/a/kit.js': '',
        'test/spec/a/kit.ts': '',
      }),
    ),
  ).toBe(
    `${file} names kit in an unresolved import ./kit (test/spec/a/kit is ambiguous (test/spec/a/kit.js, test/spec/a/kit.ts))`,
  );
  // Codex reviews r1, r2: a path that is a directory or `other` (a symbolic link, a path whose
  // spelling is not the tree's) is no file, and a candidate of kind `other` on the way makes the
  // whole resolution uncertain — a rejected candidate is not an absent one.
  const links = tree(
    {
      'test/spec/a/kit.json/data/kit.json': '{}',
      'test/spec/a/link.ts': '../real/kit.ts',
      'test/spec/a/kit.js': '../real/kit.js',
      'test/spec/a/kit.ts': '',
      'test/spec/real/kit.ts': '',
      'test/spec/real/kit.js': '',
    },
    ['test/spec/a/kit.json'],
    ['test/spec/a/link.ts', 'test/spec/a/kit.js', 'test/spec/a/alias/kit.json'],
  );
  expect(why("import data from './kit.json';", links.files, links.kindOf)).toEqual([
    'test/spec/a/kit.json is a directory',
  ]);
  expect(
    mayReadSupport(
      file,
      'test/spec/a/kit.json/data/kit.json',
      closure("import data from './kit.json';", links.files, links.kindOf),
    ),
  ).toBe(
    `${file} names kit.json in an unresolved import ./kit.json (test/spec/a/kit.json is a directory)`,
  );
  expect(why("import { k } from './link.ts';", links.files, links.kindOf)).toEqual([
    'test/spec/a/link.ts is not a regular file',
  ]);
  expect(
    mayReadSupport(
      file,
      'test/spec/real/kit.ts',
      closure("import { k } from './link.ts';", links.files, links.kindOf),
    ),
  ).toBe('test/spec/a/link.ts names kit.ts'); // the closure still follows the link's own text
  // `./kit` where kit.js is a link and kit.ts a file: Vite would follow the link; not decided.
  expect(why("import { k } from './kit';", links.files, links.kindOf)).toEqual([
    'test/spec/a/kit.js is not a regular file',
  ]);
  expect(
    mayReadSupport(
      file,
      'test/spec/real/kit.js',
      closure("import { k } from './kit';", links.files, links.kindOf),
    ),
  ).toBe(
    `${file} names kit in an unresolved import ./kit (test/spec/a/kit.js is not a regular file)`,
  );
  // A path through a directory link (a work tree spelling that is not the tree's).
  expect(why("import data from './alias/kit.json';", links.files, links.kindOf)).toEqual([
    'test/spec/a/alias/kit.json is not a regular file',
  ]);
  // Without kinds the in-memory tree is all files (the tests above).
  expect(why("import data from './kit.json';", links.files)).toEqual([
    'no file at test/spec/a/kit.json',
  ]);
});

it('[CT-06w] only the import and export syntax makes a string an import specifier (Codex reviews r1, r2)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const files: Record<string, string> = {
    'test/spec/a/data/rows.json': '[]',
    'test/spec/a/kit.ts': '',
  };
  const closure = (text: string) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  const specs = (text: string) => (closure(text)[0] as Module).imports.map((i) => i.spec);
  // Imports and re-exports in every spelling.
  expect(
    specs(
      [
        "import './kit.ts';",
        "import k from './kit.ts';",
        "import * as ns from './kit.ts';",
        "import k2, { a } from './kit.ts';",
        "import type { T } from './kit.ts';",
        "export * from './kit.ts';",
        "export * as all from './kit.ts';",
        "export { a } from './kit.ts';",
        "const m = await import('./kit.ts');",
        "import('./data/rows.json', { with: { type: 'json' } });",
      ].join('\n'),
    ),
  ).toEqual([...Array<string>(9).fill('./kit.ts'), './data/rows.json']);
  // Not imports: member calls, object keys, a string after a `from` variable, template expressions.
  expect(
    specs("const reader = { import: (p: string) => p };\nreader.import('./data/rows.json');"),
  ).toEqual([]);
  expect(specs("reader?.import('./data/rows.json');")).toEqual([]);
  expect(specs("x.from('./data/rows.json');")).toEqual([]);
  expect(specs("const q = { from: './data/rows.json' };")).toEqual([]);
  expect(specs("const from = '';\nconst u = `${from}${'./data/rows.json'}`;")).toEqual([]);
  expect(specs("const u = `${a}${from}${'./data/rows.json'}`;")).toEqual([]);
  expect(specs("const m = `${await import('./kit.ts')}`;")).toEqual([]);
  expect(specs("import.meta.resolve('./kit.ts');")).toEqual([]);
  expect(specs("vi.importActual('./kit.ts');")).toEqual([]);
  // The task changed test/data/rows.json: the member call and the template read it by a computed
  // path; nothing is masked, the name rule still fires (Codex reviews r1, r2).
  expect(
    mayReadSupport(
      file,
      'test/data/rows.json',
      closure(
        "const reader = { import: (p: string) => readFileSync(new URL(p, new URL('../../', import.meta.url)), 'utf8') };\nreader.import('./data/rows.json');",
      ),
    ),
  ).toBe(`${file} names rows.json`);
  expect(
    mayReadSupport(
      file,
      'test/data/rows.json',
      closure(
        "const from = '';\nreadFileSync(new URL(`${from}${'./data/rows.json'}`, new URL('../../', import.meta.url)), 'utf8');",
      ),
    ),
  ).toBe(`${file} names rows.json`);
});

it('[CT-06w] `#…` entries the runtime may expand differently stay unresolved (Codex review r3)', () => {
  const file = 'test/spec/l/rules.test.ts';
  const files: Record<string, string> = {
    'test/other/kit.ts': '',
    'test/other/index.ts': '',
    'test/support/kit.ts': '',
    'test/data/kit.json': '{}',
    'test/package.json': JSON.stringify({
      imports: {
        // Vite's resolver builds an unescaped RegExp from a pattern: `#k.t.*` matches `#kit.ts`.
        '#kit.*': './other/kit.ts',
        '#k.t.*': './support/kit.ts',
        // A folder value: the resolver appends the rest; a literal `*` in an exact entry's value.
        '#kits/*': './other/',
        '#star': './other/*/kit.ts',
        // A query the loader strips.
        '#kit.json': './data/kit.json?raw',
        // Plain entries resolve.
        '#plain/*': './support/*.ts',
        '#exact': './support/kit.ts',
      },
    }),
  };
  const imports = (text: string) =>
    (
      relativeClosure(
        file,
        (p) => (p === file ? text : (files[p] ?? null)),
        (p) => p.startsWith('test/'),
      )[0] as Module
    ).imports.map((i) => [i.spec, i.resolved, i.why]);
  expect(
    imports(
      [
        "import { a } from '#kit.ts';",
        "import { b } from '#kits/kit.ts';",
        "import { c } from '#star';",
        "import { d } from '#kit.json';",
        "import { e } from '#plain/kit';",
        "import { f } from '#exact';",
      ].join('\n'),
    ),
  ).toEqual([
    ['#kit.ts', null, 'test/package.json cannot decide the imports entry for #kit.ts'],
    ['#kits/kit.ts', null, 'test/package.json cannot decide the imports entry for #kits/kit.ts'],
    ['#star', null, 'test/package.json imports #star is not a plain ./ path'],
    ['#kit.json', null, 'test/package.json cannot decide the imports entry for #kit.json'],
    ['#plain/kit', 'test/support/kit.ts', null],
    ['#exact', 'test/support/kit.ts', null],
  ]);
});

it('[CT-06w] an import resolved to a file the closure does not follow keeps the name rules (Codex review r3)', () => {
  const file = 'test/spec/a/rules.browser.test.ts';
  const files: Record<string, string> = {
    'test/spec/a/theme.css': "@import '../real/theme.css';",
    'test/spec/a/kit': "export * from '../real/kit.ts';",
    'test/spec/a/rows.json': '[]',
    'test/spec/real/theme.css': '',
    'test/spec/real/kit.ts': '',
    'apps/api/src/x.ts': '',
  };
  const closure = (text: string) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  // A style sheet (its @import is not read here), an extension-less module (not code to the
  // closure), a data file, a module outside the test code: resolved, not followed, still named.
  const css = closure("import './theme.css';");
  expect((css[0] as Module).imports[0]?.resolved).toBe('test/spec/a/theme.css');
  expect(css.map((m) => m.path)).toEqual([file]);
  expect(mayReadSupport(file, 'test/spec/real/theme.css', css)).toBe(
    `${file} names theme.css in an unresolved import ./theme.css (test/spec/a/theme.css is not followed by the closure)`,
  );
  expect(mayReadSupport(file, 'test/spec/real/kit.ts', closure("import { k } from './kit';"))).toBe(
    `${file} names kit in an unresolved import ./kit (test/spec/a/kit is not followed by the closure)`,
  );
  expect(
    mayReadSupport(file, 'test/other/rows.json', closure("import rows from './rows.json';")),
  ).toBe(
    `${file} names rows.json in an unresolved import ./rows.json (test/spec/a/rows.json is not followed by the closure)`,
  );
  expect(
    mayReadSupport(
      file,
      'test/spec/real/x.ts',
      closure("import { x } from '../../../apps/api/src/x.ts';"),
    ),
  ).toBe(
    `${file} names x.ts in an unresolved import ../../../apps/api/src/x.ts (apps/api/src/x.ts is not followed by the closure)`,
  );
  // The resolved file itself as the support file still counts by its path.
  expect(mayReadSupport(file, 'test/spec/a/theme.css', css)).toBe(
    `${file} imports test/spec/a/theme.css (./theme.css)`,
  );
});

it('[CT-06w] only an import of a closed module is skipped by the name rules (Codex review r4)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/real/kit.ts';
  const files: Record<string, string> = {
    'test/spec/a/bridge': "export { n } from '../real/kit.ts';",
    'test/spec/a/__mocks__/kit.ts': '',
    'test/spec/a/payload.txt': 'rows',
    'apps/api/src/x.ts': '',
    'test/spec/a/plain.ts': "import { x } from '../../../apps/api/src/x.ts';\nexport const n = x;",
    'test/spec/a/chain.ts': "export { n } from './plain.ts';",
    'test/spec/real/kit.ts': '',
  };
  const closure = (text: string, kit: string) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : p === 'test/spec/a/kit.ts' ? kit : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  const root = "import { n } from './kit.ts';";
  const why = (kit: string) => mayReadSupport(file, support, closure(root, kit));
  const prefix = `${file} names kit.ts in an unresolved import ./kit.ts (test/spec/a/kit.ts is not closed: `;
  // A helper that reads a file by a path built from import.meta.url, with no name literal.
  expect(
    why(
      "import { readFileSync } from 'node:fs';\nexport const n = readFileSync(new URL(import.meta.url.replace('/a/', '/real/')), 'utf8');",
    ),
  ).toBe(`${prefix}it uses readFileSync)`);
  expect(why('export const n = import.meta.url;')).toBe(`${prefix}it uses import.meta)`);
  expect(why("import fs from 'fs';\nexport const n = fs;")).toBe(`${prefix}it uses fs)`);
  expect(why("import { vi } from 'vitest';\nvi.mock('./x.ts');\nexport const n = 1;")).toBe(
    `${prefix}it uses vi.mock)`,
  );
  // A listing (its directory resolved or not) and a dynamic load.
  expect(
    why(
      "import { readdirSync } from 'node:fs';\nexport const n = readdirSync(new URL('../d%61ta/', import.meta.url));",
    ),
  ).toBe(`${prefix}it lists test/spec/d%61ta)`);
  expect(why("export const n = await import(`./${'x'}.ts`);")).toBe(
    `${prefix}it imports a module by a computed name)`,
  );
  // A two-step re-export through an extension-less module the closure does not read.
  expect(why("export { n } from './bridge';")).toBe(
    `${prefix}it imports test/spec/a/bridge, which is not read here)`,
  );
  expect(why("export { n } from './gone.ts';")).toBe(
    `${prefix}it imports ./gone.ts, which cannot be resolved)`,
  );
  // A raw import of a file not read here.
  expect(why("import raw from './payload.txt?raw';\nexport const n = raw;")).toBe(
    `${prefix}it imports test/spec/a/payload.txt, which is not read here)`,
  );
  // Closed: a plain module, a chain of plain modules, implementation and package imports.
  expect(why('export const n = 1;')).toBeNull();
  expect(why("export { n } from './chain.ts';")).toBeNull();
  expect(
    why(
      "import { it } from 'vitest';\nimport { x } from '../../../apps/api/src/x.ts';\nexport const n = [it, x];",
    ),
  ).toBeNull();
  // The closure records why a module is not closed, transitively.
  const c = closure(root, "export { n } from './bridge';");
  expect(c.map((m) => [m.path, m.closed, m.opaque])).toEqual([
    [file, false, 'it imports test/spec/a/kit.ts, which is not closed'],
    ['test/spec/a/kit.ts', false, 'it imports test/spec/a/bridge, which is not read here'],
  ]);
  // `vi.mock(import('./kit.ts'))` is a mock, not a load: the specifier keeps the name rules.
  expect(
    mayReadSupport(
      file,
      'test/spec/a/__mocks__/kit.ts',
      closure(
        "import { vi } from 'vitest';\nvi.mock(import('./kit.ts'));\nimport { n } from './kit.ts';",
        'export const n = 1;',
      ),
    ),
  ).toBe(`${file} names kit.ts`);
});

it('[CT-06w] execution, absolute or template loads and mocks keep a module open; a mocking root masks nothing (Codex review r5)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/real/kit.ts';
  const files: Record<string, string> = {
    'test/spec/a/bridge.ts': 'export const n = 1;',
    'test/spec/a/__mocks__/bridge.ts': "export { n } from '../../real/kit.ts';",
    'test/spec/a/__mocks__/kit.ts': '',
    'test/spec/real/bridge.ts': "export { n } from './kit.ts';",
    'test/spec/real/kit.ts': '',
    'test/package.json': JSON.stringify({ imports: { '#payload': './spec/real/kit.ts' } }),
  };
  const closure = (text: string, kit: string) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : p === 'test/spec/a/kit.ts' ? kit : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  const root = "import { n } from './kit.ts';";
  const why = (kit: string) => mayReadSupport(file, support, closure(root, kit));
  const prefix = `${file} names kit.ts in an unresolved import ./kit.ts (test/spec/a/kit.ts is not closed: `;
  // A helper that runs a process, evaluates code or starts a worker.
  expect(
    why(
      "import { execFileSync } from 'node:child_process';\nexport const n = execFileSync('cat', ['spec/real/' + ['ki', 't.ts'].join('')], { encoding: 'utf8' });",
    ),
  ).toBe(`${prefix}it uses execFileSync)`);
  expect(why('export const n = eval("process.getBuiltinModule(\'fs\')");')).toBe(
    `${prefix}it uses eval)`,
  );
  expect(why("export const n = new Worker(new URL('./w.ts', import.meta.url));")).toBe(
    `${prefix}it uses Worker)`,
  );
  expect(why("import vm from 'node:vm';\nexport const n = vm;")).toBe(`${prefix}it uses node:vm)`);
  expect(why("export const n = await import('node:fs');")).toBe(`${prefix}it uses node:fs)`);
  // A workspace package is test code the closure does not follow, not a package.
  expect(why("import { x } from '@couli/money';\nexport const n = x;")).toBe(
    `${prefix}it imports @couli/money, a workspace package not read here)`,
  );
  // An absolute specifier (Vite resolves it against the project root) is not a package.
  expect(why("export { n } from '/spec/real/bridge.ts';")).toBe(
    `${prefix}it imports /spec/real/bridge.ts, which cannot be resolved)`,
  );
  // A template specifier and an import inside a template expression are loads not in `imports`.
  expect(why('export const n = (await import(`#payload`)).n;')).toBe(
    `${prefix}it imports a module by a template)`,
  );
  expect(why("export const n = `${(await import('#payload')).n}`;")).toBe(
    `${prefix}it imports inside a template)`,
  );
  // A helper that mocks through the `vitest` namespace or any `.mock(` call.
  expect(
    why(
      "import { vitest } from 'vitest';\nvitest.mock('./bridge.ts');\nexport { n } from './bridge.ts';",
    ),
  ).toBe(`${prefix}it uses vitest.mock)`);
  expect(
    why(
      "import { vi as m } from 'vitest';\nm.mock('./bridge.ts');\nexport { n } from './bridge.ts';",
    ),
  ).toBe(`${prefix}it uses m.mock)`);
  // `spy.mock.calls` is a property, not a mock registration: still closed.
  expect(
    why(
      "import { vi } from 'vitest';\nconst spy = vi.fn();\nexport const n = spy.mock.calls.length;",
    ),
  ).toBeNull();
  // A root that mocks (in any spelling) masks nothing: its imports may be redirected.
  for (const mocking of [
    "vi.mock((import('./kit.ts')));",
    "vi.mock(await import('./kit.ts'));",
    "vi.mock('./bridge.ts');",
    "vitest.doMock('./bridge.ts');",
  ]) {
    const c = closure(
      `import { vi, vitest } from 'vitest';\n${mocking}\nimport { n } from './kit.ts';`,
      "export { n } from './bridge.ts';",
    );
    expect(mayReadSupport(file, support, c), mocking).toBe(
      `${file} names kit.ts in an unresolved import ./kit.ts (${file} mocks modules (${c[0]?.mocking}))`,
    );
    expect(mayReadSupport(file, 'test/spec/a/__mocks__/kit.ts', c), mocking).toBe(
      `${file} names kit.ts in an unresolved import ./kit.ts (${file} mocks modules (${c[0]?.mocking}))`,
    );
  }
});

// The old rules of CT-06p / CT-06r, as on origin/main before CT-06w: the support file is named
// anywhere in a module's text, or its stem is a word of a literal.
const oldNameRule = (closure: readonly Module[], support: string): boolean => {
  const name = support.slice(support.lastIndexOf('/') + 1);
  const stem = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
  const word = new RegExp(
    `(?<![\\w$.-])${stem.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}(?![\\w$-])`,
    'u',
  );
  return closure.some(
    (m) => m.text.includes(name) || (m.literals ?? []).some((l) => word.test(l.text)),
  );
};

// A module text for each clause of the closed definition that makes a module open (CT-06w).
const OPEN_MODULES: [string, string][] = [
  [
    'a file-system API',
    "import { readFileSync } from 'node:fs';\nexport const n = readFileSync('x', 'utf8');",
  ],
  ['import.meta', 'export const n = import.meta.url;'],
  ['a mock', "import { vi } from 'vitest';\nvi.mock('./x.ts');\nexport const n = 1;"],
  [
    'a process',
    "import { spawnSync } from 'node:child_process';\nexport const n = spawnSync('cat');",
  ],
  ['eval', "export const n = eval('1');"],
  ['a Worker', "export const n = new Worker('w.js');"],
  ['a listing', "import { readdirSync } from 'node:fs';\nexport const n = readdirSync('.');"],
  ['a computed import', 'export const n = await import(`./${"x"}.ts`);'],
  ['a template specifier', 'export const n = await import(`./x.ts`);'],
  ['an absolute specifier', "export { n } from '/spec/a/other.ts';"],
  ['an unresolved import', "export { n } from './missing.ts';"],
  ['a workspace package', "import { x } from '@couli/testing';\nexport const n = x;"],
  ['a file not read here', "import raw from './data.txt?raw';\nexport const n = raw;"],
  ['unreadable code', "it('open"],
  ['vm', "import vm from 'node:vm';\nexport const n = vm;"],
  ['worker_threads', "import { Worker as W } from 'node:worker_threads';\nexport const n = W;"],
  ['module', "import m from 'node:module';\nexport const n = m;"],
  ['require', "export const n = require('./x.cjs');"],
  ['glob', "export const n = globSync('*.ts');"],
  ['Function', "export const n = new Function('return 1')();"],
  ['getBuiltinModule', "export const n = process.getBuiltinModule('node:fs');"],
  ['process.binding', "export const n = process.binding('fs');"],
  ['wasi', "import { WASI } from 'node:wasi';\nexport const n = WASI;"],
  [
    'vitest.doMock',
    "import { vitest } from 'vitest';\nvitest.doMock('./x.ts');\nexport const n = 1;",
  ],
  ['a .mock( call', "export const n = helper.mock('./x.ts');"],
  ['an import inside a template', "export const n = `${await import('./other.ts')}`;"],
  // Codex review r6: capabilities spelled another way.
  [
    'fetch (browser mode: Vite serves the work tree)',
    "export const n = async () => (await fetch('/spec/real/' + ['ki', 't.ts'].join(''))).text();",
  ],
  ['XMLHttpRequest', 'export const n = new XMLHttpRequest();'],
  ['WebSocket', 'export const n = WebSocket;'],
  ['document', "export const n = document.createElement('script');"],
  ['process by a computed key', "export const n = process['getBuilt' + 'inModule'];"],
  ['process as a value', "export const n = Reflect.get(process, 'x');"],
  ['globalThis by a computed key', "export const n = globalThis[['ev', 'al'].join('')];"],
  [
    'a capability name as a key',
    "export const n = (o: Record<string, unknown>) => o['readFileSync'];",
  ],
  ['a module name built from pieces', "export const n = 'node:f' + 's';"],
  ['the Function constructor', 'export const n = (() => 0).constructor;'],
  ['getPrototypeOf', 'export const n = Object.getPrototypeOf(() => 0);'],
  ['vi?.doMock', "import { vi } from 'vitest';\nvi?.doMock('./x.ts');\nexport const n = 1;"],
  [
    'vi by a computed key',
    "import { vi } from 'vitest';\nvi['do' + 'Mock']('./x.ts');\nexport const n = 1;",
  ],
  [
    'a destructured mock',
    "import { vi } from 'vitest';\nconst { doMock } = vi;\ndoMock('./x.ts');\nexport const n = 1;",
  ],
  ['vi as a value', "import { vi } from 'vitest';\nexport const n = Reflect.get(vi, 'x');"],
  [
    'browser commands',
    "import { commands } from '@vitest/browser/context';\nexport const n = commands;",
  ],
  ['node:inspector', "import { Session } from 'node:inspector';\nexport const n = Session;"],
  // Codex review r7.
  ['a destructured constructor', 'const { constructor: C } = () => 0;\nexport const n = C;'],
  ['a constructor shorthand', 'const { constructor } = () => 0;\nexport const n = constructor;'],
  [
    'a capability name after +',
    "const empty = '';\nexport const n = Reflect.get(() => 0, empty + 'constructor');",
  ],
  [
    'node:inspector/promises',
    "import { Session } from 'node:inspector/promises';\nexport const n = Session;",
  ],
  ['node:test', "import t from 'node:test';\nexport const n = t;"],
  [
    'an aliased optional mock call',
    "import { vi as v } from 'vitest';\nv.doMock?.('./x.ts');\nexport const n = 1;",
  ],
  // Codex review r8: an ordinary package that reads files, or any package not known not to.
  [
    'a package that reads files (prettier)',
    "import { resolveConfig } from 'prettier';\nexport const n = () => resolveConfig('x.ts');",
  ],
  ['typescript', "import ts from 'typescript';\nexport const n = ts;"],
  ['an unknown package', "import x from 'some-package';\nexport const n = x;"],
  ['vitest/node', "import { createVitest } from 'vitest/node';\nexport const n = createVitest;"],
  // Codex review r9: file APIs of listed packages, and a subpath that is not listed.
  [
    'a file snapshot',
    "import { expect } from 'vitest';\nexport const n = (v: string) => expect(v).toMatchFileSnapshot('./fixtures/out.txt');",
  ],
  [
    "Kysely's migration loader",
    "import { FileMigrationProvider } from 'kysely';\nexport const n = FileMigrationProvider;",
  ],
  ['kysely/migration', "import { Migrator } from 'kysely/migration';\nexport const n = Migrator;"],
  // Codex review r10: file APIs of an allowed surface.
  ['process.loadEnvFile', "export const n = () => process.loadEnvFile('fixtures/x.env');"],
  ['a process property not listed', 'export const n = process.report;'],
  [
    'a test attachment',
    "import type { TestContext } from 'vitest';\nexport const n = (ctx: TestContext) => ctx.annotate('in', { path: 'fixtures/x.txt' });",
  ],
  ['recordArtifact', 'export const n = (ctx: { recordArtifact: unknown }) => ctx.recordArtifact;'],
];

it('[CT-06w] fallback: a closure with one module that is not closed judges exactly like the old code (orchestrator ruling 2026-10-19)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/identity/step-up-verify/kit.ts';
  const base: Record<string, string> = {
    'test/spec/a/kit.ts': "export { n } from './deep/kit.ts';",
    'test/spec/a/deep/kit.ts': 'export const n = 1;',
    'test/spec/a/other.ts': 'export const o = 2;',
    'apps/api/src/x.ts': '',
  };
  const closure = (
    files: Record<string, string>,
    text = "import { n } from './kit.ts';\nimport { o } from './other.ts';",
  ) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  // All closed: the specifier is exempt (the one relaxation); the old rule would have fired.
  const closed = closure(base);
  expect(closed.map((m) => m.closed)).toEqual([true, true, true, true]);
  expect(oldNameRule(closed, support)).toBe(true);
  expect(mayReadSupport(file, support, closed)).toBeNull();
  // One module anywhere in the closure not closed (the deepest one here, in every way the
  // definition names): the judgement falls back to the old rules — whole, as the old code.
  const open = OPEN_MODULES;
  for (const [what, deep] of open) {
    const c = closure({ ...base, 'test/spec/a/deep/kit.ts': deep, 'test/spec/a/data.txt': '' });
    expect(
      c.map((m) => m.path),
      what,
    ).toEqual([file, 'test/spec/a/kit.ts', 'test/spec/a/other.ts', 'test/spec/a/deep/kit.ts']);
    expect(
      c.slice(1, 2).map((m) => m.closed),
      what,
    ).toEqual([false]);
    expect(oldNameRule(c, support), what).toBe(true);
    const why = mayReadSupport(file, support, c);
    expect(why, what).toMatch(
      /^test\/spec\/a\/rules\.test\.ts names kit\.ts in an unresolved import \.\/kit\.ts \(test\/spec\/a\/kit\.ts is not closed: /,
    );
  }
  // A root that mocks: whole, as the old code, whatever its imports resolve to.
  const mocking = closure(
    base,
    "import { vi } from 'vitest';\nvi.mock('./other.ts');\nimport { n } from './kit.ts';",
  );
  expect(oldNameRule(mocking, support)).toBe(true);
  expect(mayReadSupport(file, support, mocking)).toBe(
    `${file} names kit.ts in an unresolved import ./kit.ts (${file} mocks modules (it uses vi.mock))`,
  );
  // And where the old rule would not fire, neither does the new one (no new whole judgements
  // from the exemption itself; a closed closure without the name is free either way).
  const free = closure(base, "import { o } from './other.ts';");
  expect(oldNameRule(free, support)).toBe(false);
  expect(mayReadSupport(file, support, free)).toBeNull();
});

it('[CT-06w] fallback, closure-wide: a module the file loads that is not closed, or a way of the file itself no rule judges, masks no specifier (orchestrator ruling 2026-10-19, r6)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/identity/step-up-verify/kit.ts';
  const base: Record<string, string> = {
    'test/spec/a/kit.ts': 'export const n = 1;',
    'test/spec/a/other.ts': 'export const o = 2;',
    'test/spec/a/data.txt': '',
    'apps/api/src/x.ts': '',
  };
  const root = "import { n } from './kit.ts';\nimport { o } from './other.ts';";
  const closure = (files: Record<string, string>, text = root) =>
    relativeClosure(
      file,
      (p) => (p === file ? text : (files[p] ?? null)),
      (p) => p.startsWith('test/'),
    );
  const at = (c: readonly Module[], p: string) => c.find((m) => m.path === p);
  // All closed: the specifier is exempt (the one relaxation).
  expect(mayReadSupport(file, support, closure(base))).toBeNull();
  // A module the specifier does not name (a sibling) not closed, in every way the definition
  // names: ./kit.ts itself is closed, yet the specifier counts — whole, as the old code.
  for (const [what, sibling] of OPEN_MODULES) {
    const c = closure({ ...base, 'test/spec/a/other.ts': sibling });
    expect(
      [at(c, 'test/spec/a/kit.ts')?.closed, at(c, 'test/spec/a/other.ts')?.closed],
      what,
    ).toEqual([true, false]);
    expect(oldNameRule(c, support), what).toBe(true);
    expect(mayReadSupport(file, support, c), what).toMatch(
      /^test\/spec\/a\/rules\.test\.ts names kit\.ts in an unresolved import \.\/kit\.ts \(test\/spec\/a\/other\.ts is not closed: /,
    );
  }
  // The rule-test file itself, with a way to files that no rule here judges on its own text:
  // whole, as the old code (a mock: its own reason, as before).
  const unjudged: [string, string][] = [
    ['eval', "export const e = eval('1');"],
    ['Function', "export const e = new Function('return 1')();"],
    ['a process', "import { execSync } from 'node:child_process';\nexecSync('cat');"],
    ['a Worker', "export const w = new Worker('w.js');"],
    ['vm', "import vm from 'node:vm';\nexport const v = vm;"],
    ['getBuiltinModule', "export const f = process.getBuiltinModule('node:fs');"],
    ['require', "export const r = require('./x.cjs');"],
    ['a computed import', 'export const d = await import(`./${"x"}.ts`);'],
    ['a template specifier', 'export const d = await import(`./x.ts`);'],
    ['an absolute specifier', "import '/spec/a/other.ts';"],
    ['an unresolved import', "import './missing.ts';"],
    ['a workspace package', "import '@couli/testing';"],
    ['a file not read here', "import raw from './data.txt?raw';"],
    ['a mock', "import { vi } from 'vitest';\nvi.mock('./other.ts');"],
  ];
  for (const [what, own] of unjudged) {
    const c = closure(base, `${root}\n${own}`);
    expect(c[0]?.unjudged, what).not.toBeNull();
    expect(oldNameRule(c, support), what).toBe(true);
    expect(mayReadSupport(file, support, c), what).toMatch(
      /^test\/spec\/a\/rules\.test\.ts names kit\.ts in an unresolved import \.\/kit\.ts \(test\/spec\/a\/rules\.test\.ts (is not closed|mocks modules)/,
    );
  }
  // Its own file-system reads, path helpers, import.meta and listings resolved statically are
  // judged on its own text by the name and listing rules, as before CT-06w (B1-12g:
  // queue/contract.test.ts reads apps/api/src this way): they block nothing …
  const head =
    "import path from 'node:path';\nimport { fileURLToPath } from 'node:url';\n" +
    "import { readFileSync, readdirSync, statSync } from 'node:fs';\n" +
    'const HERE = path.dirname(fileURLToPath(import.meta.url));\n';
  const reads = closure(
    base,
    `${root}\n${head}export const l = readdirSync(path.resolve(HERE, '../../../apps/api/src'));\n` +
      'export const t = l.map((f) => statSync(f) && readFileSync(f, "utf8"));',
  );
  expect([reads[0]?.closed, reads[0]?.unjudged, reads[0]?.lists]).toEqual([
    false,
    null,
    ['apps/api/src'],
  ]);
  expect(mayReadSupport(file, support, reads)).toBeNull();
  // … but a listing of the support file's directory, or its name in another literal, still
  // makes the file whole.
  const listing = closure(
    base,
    `${root}\n${head}export const l = readdirSync(path.resolve(HERE, '../identity/step-up-verify'));`,
  );
  expect(mayReadSupport(file, support, listing)).toBe(
    `${file} lists test/spec/identity/step-up-verify, which holds ${support}`,
  );
  const named = closure(
    base,
    `${root}\n${head}export const t = readFileSync(path.join(HERE, '../identity/step-up-verify/kit.ts'));`,
  );
  expect(mayReadSupport(file, support, named)).toBe(`${file} names kit.ts`);
});

it('[CT-06w] Codex review r6: a fetch helper, a capability by a string key, an optional mock and a from variable before a string', () => {
  const support = 'test/spec/real/kit.ts';
  const judge = (file: string, files: Record<string, string>) =>
    mayReadSupport(
      file,
      support,
      relativeClosure(
        file,
        (p) => files[p] ?? null,
        (p) => p.startsWith('test/'),
      ),
    );
  // Browser mode: the helper fetches the support file from the Vite server.
  const browser = 'test/spec/a/rules.browser.test.ts';
  expect(
    judge(browser, {
      [browser]:
        "import { it, expect } from 'vitest';\nimport { read } from './kit.ts';\nit('[AC-1#1] old', async () => { expect(await read()).toContain('n = 1'); });",
      'test/spec/a/kit.ts':
        "export async function read() { return (await fetch('/spec/real/' + ['ki', 't.ts'].join('') + '?raw')).text(); }\n",
    }),
  ).toBe(
    `${browser} names kit.ts in an unresolved import ./kit.ts (test/spec/a/kit.ts is not closed: it uses fetch)`,
  );
  // process['getBuiltinModule'] and a string key: the helper is not closed.
  const file = 'test/spec/a/rules.test.ts';
  expect(
    judge(file, {
      [file]:
        "import { it, expect } from 'vitest';\nimport { read } from './kit.ts';\nit('[AC-2#1] old', () => { expect(read()).toContain('n = 1'); });",
      'test/spec/a/kit.ts':
        "const io = process['getBuiltinModule']('node:f' + 's') as { 'readFileSync': (p: string, e: 'utf8') => string };\nexport const read = () => io['readFileSync']('spec/real/' + ['ki', 't.ts'].join(''), 'utf8');\n",
    }),
  ).toMatch(
    /^test\/spec\/a\/rules\.test\.ts names kit\.ts in an unresolved import \.\/kit\.ts \(test\/spec\/a\/kit\.ts is not closed: it uses /,
  );
  // vi?.doMock in the rule-test file: it mocks, nothing is masked.
  expect(
    judge(file, {
      [file]:
        "import { it, expect, vi } from 'vitest';\nvi?.doMock('./' + ['ki', 't.ts'].join(''));\nconst { n } = await import('./kit.ts');\nit('[AC-3#1] old', () => { expect(n).toBe(1); });",
      'test/spec/a/kit.ts': 'export const n = 0;\n',
      'test/spec/a/__mocks__/kit.ts': "export { n } from '../../real/kit.ts';\n",
    }),
  ).toBe(
    `${file} names kit.ts in an unresolved import ./kit.ts (${file} mocks modules (it uses vi.doMock))`,
  );
  // `void from` and a string on the next line (ASI): no import, the literal is a name.
  const asi =
    "import { readFileSync } from 'node:fs';\nimport { it, expect } from 'vitest';\nit('[AC-4#1] old', () => {\n  const from = 0;\n  void from\n  './kit.ts'.split(',').forEach((p) => { expect(readFileSync('spec/real/' + p.slice(2), 'utf8')).toContain('n = 1'); });\n});";
  const files: Record<string, string> = {
    [file]: asi,
    'test/spec/a/kit.ts': 'export const n = 0;\n',
  };
  const closure = relativeClosure(
    file,
    (p) => files[p] ?? null,
    (p) => p.startsWith('test/'),
  );
  expect((closure[0] as Module).imports.map((i) => i.spec)).toEqual(['node:fs', 'vitest']);
  expect(mayReadSupport(file, support, closure)).toBe(`${file} names kit.ts`);
});

it('[CT-06w] import and export declarations are read forward from the keyword (Codex review r6)', () => {
  const file = 'test/spec/a/rules.test.ts';
  const specs = (text: string) =>
    (
      relativeClosure(
        file,
        (p) => (p === file ? text : p === 'test/spec/a/kit.ts' ? '' : null),
        (p) => p.startsWith('test/'),
      )[0] as Module
    ).imports.map((i) => i.spec);
  for (const text of [
    "import from from './kit.ts';",
    "import type from './kit.ts';",
    "export type { T } from './kit.ts';",
    "import { 'a-b' as c } from './kit.ts';",
    "export * as 'x' from './kit.ts';",
    "import j from './kit.ts' with { type: 'json' };",
    "import k, * as ns from './kit.ts';",
    "import {\n  a,\n  b,\n} from\n'./kit.ts';",
    "if (x) { await import('./kit.ts'); }",
    "import type T from './kit.ts';",
    "import type, { a } from './kit.ts';",
    "export type * as T from './kit.ts';",
  ]) {
    expect(specs(text), text).toEqual(['./kit.ts']);
  }
  for (const text of [
    "const from = 0;\nvoid from\n'./kit.ts'.split(',');",
    "export { a }\n'./kit.ts'.split(',');",
    "declare module 'm' { export * from './kit.ts'; }",
    "function f() { const from = 1; return from\n'./kit.ts'; }",
    "import x = require('./kit.ts');",
    "export default from\n'./kit.ts';",
    "const anchor = 0, from = 0;\nexport { anchor }\nvoid from\n'./kit.ts'.split(',');",
    "export type T = typeof from\n'./kit.ts';",
  ]) {
    expect(specs(text), text).toEqual([]);
  }
});

it('[CT-06w] Codex review r7: constructor in any spelling but a definition, a mock call on any receiver, an export clause ends at its brace', () => {
  const file = 'test/spec/a/rules.test.ts';
  const support = 'test/spec/real/kit.ts';
  const closureOf = (files: Record<string, string>) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  const root =
    "import { it, expect } from 'vitest';\nimport { read } from './kit.ts';\nit('[AC-r7#1] old', async () => { expect(await read()).toContain('export const'); });";
  // A helper that takes the Function constructor by destructuring.
  expect(
    mayReadSupport(
      file,
      support,
      closureOf({
        [file]: root,
        'test/spec/a/kit.ts':
          'const { constructor: C } = () => 0;\nexport const read = () => C(\'return process.getBuiltinModule("fs").readFileSync("spec/real/" + "ki" + "t.ts", "utf8")\')();\n',
      }),
    ),
  ).toBe(
    `${file} names kit.ts in an unresolved import ./kit.ts (test/spec/a/kit.ts is not closed: it uses constructor)`,
  );
  // A class with a constructor definition and a spy's .mock.calls stay closed.
  const closed = closureOf({
    [file]: root,
    'test/spec/a/kit.ts':
      "import { vi } from 'vitest';\nexport class A {\n  x: number;\n  constructor(x: number) {\n    this.x = x;\n  }\n}\nconst spy = vi.fn();\nexport const read = async () => String(spy.mock.calls.length);\n",
  });
  expect(closed.map((m) => [m.path, m.closed, m.opaque])).toEqual([
    [file, true, null],
    ['test/spec/a/kit.ts', true, null],
  ]);
  expect(mayReadSupport(file, support, closed)).toBeNull();
  // `vi as v` and `v.doMock?.(…)` in the rule-test file: it mocks.
  expect(
    mayReadSupport(
      file,
      support,
      closureOf({
        [file]:
          "import { it, expect, vi as v } from 'vitest';\nv.doMock?.('./' + ['ki', 't.ts'].join(''));\nconst { n } = await import('./kit.ts');\nit('[AC-r7#1] old', () => { expect(n).toBeGreaterThanOrEqual(0); });",
        'test/spec/a/kit.ts': 'export const n = -1;\n',
      }),
    ),
  ).toBe(
    `${file} names kit.ts in an unresolved import ./kit.ts (${file} mocks modules (it uses v.doMock))`,
  );
  // `export { anchor }`, then `void from` and a string: the string is a name, not an import.
  const asi = closureOf({
    [file]:
      "import { it, expect } from 'vitest';\nimport { readFileSync } from 'node:fs';\nconst anchor = 0, from = 0;\nexport { anchor }\nvoid from\n'./kit.ts'.split(',').forEach((p) => {\n  it('[AC-r7#1] old', () => {\n    expect(readFileSync('spec/real/' + p, 'utf8')).toContain('export const');\n  });\n});",
    'test/spec/a/kit.ts': 'export const n = -1;\n',
  });
  expect((asi[0] as Module).imports.map((i) => i.spec)).toEqual(['vitest', 'node:fs']);
  expect(mayReadSupport(file, support, asi)).toBe(`${file} names kit.ts`);
});

it('[CT-06w] Codex review r8: only known pure packages keep a module closed; a package that reads files does not', () => {
  const file = 'test/spec/ct06w-format/rules.test.ts';
  const helper = 'test/spec/ct06w-format/package.ts';
  const closureOf = (files: Record<string, string>) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  const root =
    "import { expect, it } from 'vitest';\nimport { style } from './package.ts';\nit('[AC-r8#1] semi setting', async () => { expect((await style())?.semi).toBe(false); });";
  // prettier's resolveConfig reads fixtures/package.json: the helper is not closed.
  const read = closureOf({
    [file]: root,
    [helper]:
      "import { resolveConfig } from 'prettier';\nexport const style = () => resolveConfig('spec/ct06w-format/fixtures/input.ts', { useCache: false, editorconfig: false });\n",
  });
  expect([read[1]?.path, read[1]?.closed, read[1]?.opaque]).toEqual([
    helper,
    false,
    'it imports prettier, a package not known to read no files',
  ]);
  expect(mayReadSupport(file, 'test/spec/ct06w-format/fixtures/package.json', read)).toBe(
    `${file} names package in an unresolved import ./package.ts (${helper} is not closed: it imports prettier, a package not known to read no files)`,
  );
  // Built-ins and known pure packages keep it closed (subpaths too, except vitest's).
  const pure = closureOf({
    [file]: root,
    [helper]:
      "import fc from 'fast-check';\nimport { createHash } from 'node:crypto';\nimport path from 'path';\nimport { createRoot } from 'react-dom/client';\nimport { sql } from 'kysely';\nexport const style = async () => [fc, createHash, path, createRoot, sql].length;\n",
  });
  expect(pure.map((m) => m.closed)).toEqual([true, true]);
  expect(mayReadSupport(file, 'test/spec/ct06w-format/fixtures/package.json', pure)).toBeNull();
});

it('[CT-06w] Codex review r9: a file snapshot helper and a migration loader keep the closure open', () => {
  const closureOf = (file: string, files: Record<string, string>) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  const snapshot = 'test/spec/r9-snapshot/render.test.ts';
  const snap = closureOf(snapshot, {
    [snapshot]:
      "import { it } from 'vitest';\nimport { matchOutput } from './render.ts';\nit('[AC-r9#1] current output', async () => { await matchOutput('ok\\n'); });",
    'test/spec/r9-snapshot/render.ts':
      "import { basename } from 'node:path';\nimport { expect } from 'vitest';\nexport async function matchOutput(value: string) {\n  const name = basename(expect.getState().testPath!).replace(/\\.test\\.ts$/, '.txt');\n  await expect(value).toMatchFileSnapshot(`./fixtures/${name}`);\n}\n",
  });
  expect(mayReadSupport(snapshot, 'test/spec/r9-snapshot/fixtures/render.txt', snap)).toBe(
    `${snapshot} names render in an unresolved import ./render.ts (test/spec/r9-snapshot/render.ts is not closed: it uses toMatchFileSnapshot)`,
  );
  const migrations = 'test/spec/r9-migrations/rules.test.ts';
  const mig = closureOf(migrations, {
    [migrations]:
      "import { expect, it } from 'vitest';\nimport { promises as fs } from 'node:fs';\nimport path from 'node:path';\nimport { fileURLToPath } from 'node:url';\nimport { load } from './seed.ts';\nconst options = { fs, path, migrationFolder: fileURLToPath(new URL('./fixtures/', import.meta.url)) };\nit('[AC-r9#3] migration exports', async () => { expect(Object.keys(await load(options))).toHaveLength(1); });",
    'test/spec/r9-migrations/seed.ts':
      "import { FileMigrationProvider, type FileMigrationProviderProps } from 'kysely/migration';\nexport function load(options: FileMigrationProviderProps) {\n  return new FileMigrationProvider(options).getMigrations();\n}\n",
  });
  expect(mayReadSupport(migrations, 'test/spec/r9-migrations/fixtures/seed.mjs', mig)).toMatch(
    /^test\/spec\/r9-migrations\/rules\.test\.ts names seed in an unresolved import \.\/seed\.ts \(test\/spec\/r9-migrations\/seed\.ts is not closed: it /,
  );
});

it('[CT-06w] Codex review r10: process.loadEnvFile and a test attachment keep the closure open; listed process properties do not', () => {
  const closureOf = (file: string, files: Record<string, string>) =>
    relativeClosure(
      file,
      (p) => files[p] ?? null,
      (p) => p.startsWith('test/'),
    );
  const env = 'test/spec/r10-env/config.test.ts';
  expect(
    mayReadSupport(
      env,
      'test/spec/r10-env/fixtures/config.env',
      closureOf(env, {
        [env]:
          "import { expect, it } from 'vitest';\nimport { loadExpected } from './config.ts';\nit('[AC-r10#1] existing value', () => { expect(loadExpected()).toBe('ready'); });",
        'test/spec/r10-env/config.ts':
          "import { basename, dirname, join } from 'node:path';\nimport { expect } from 'vitest';\nexport function loadExpected() {\n  const testPath = expect.getState().testPath!;\n  const name = basename(testPath).replace(/\\.test\\.ts$/, '.env');\n  delete process.env['CT06W_EXPECTED'];\n  process.loadEnvFile(join(dirname(testPath), 'fixtures', name));\n  return process.env['CT06W_EXPECTED'];\n}\n",
      }),
    ),
  ).toBe(
    `${env} names config in an unresolved import ./config.ts (test/spec/r10-env/config.ts is not closed: it uses process.loadEnvFile)`,
  );
  const report = 'test/spec/r10-attachment/report.test.ts';
  expect(
    mayReadSupport(
      report,
      'test/spec/r10-attachment/fixtures/report.txt',
      closureOf(report, {
        [report]:
          "import { expect, it } from 'vitest';\nimport { attachFixture } from './report.ts';\nit('[AC-r10#3] existing attachment', async (ctx) => { expect((await attachFixture(ctx)).attachment?.contentType).toBe('text/plain'); });",
        'test/spec/r10-attachment/report.ts':
          "import { basename, dirname, join } from 'node:path';\nimport { expect, type TestContext } from 'vitest';\nexport async function attachFixture(ctx: TestContext) {\n  const testPath = expect.getState().testPath!;\n  const name = basename(testPath).replace(/\\.test\\.ts$/, '.txt');\n  return ctx.annotate('input fixture', { path: join(dirname(testPath), 'fixtures', name) });\n}\n",
      }),
    ),
  ).toBe(
    `${report} names report in an unresolved import ./report.ts (test/spec/r10-attachment/report.ts is not closed: it uses annotate)`,
  );
  // process.pid / process.env and the like stay closed (the B1-12g queue kit reads process.pid).
  const plain = closureOf(env, {
    [env]:
      "import { it } from 'vitest';\nimport { loadExpected } from './config.ts';\nit('x', () => loadExpected());",
    'test/spec/r10-env/config.ts':
      "export const loadExpected = () => [process.pid, process.env['X'], process.platform, process.stdout].length;\n",
  });
  expect(plain.map((m) => m.closed)).toEqual([true, true]);
});

it('[CT-06zxe] valueSkeleton: only literals and unary minus signs may differ', () => {
  const same = (a: string, b: string): boolean =>
    valueSkeleton(a) !== null && valueSkeleton(a) === valueSkeleton(b);
  expect(same('    diff_fen: AMOUNT,', '    diff_fen: -AMOUNT,')).toBe(true);
  expect(same('diff_fen: order.amount_fen,', 'diff_fen: -order.amount_fen,')).toBe(true);
  expect(same('toBe(500n)', 'toBe(-1_500n)')).toBe(true);
  expect(same("status: 'open',", 'status: "closed",')).toBe(true);
  expect(same('x: `a`,', "x: 'b',")).toBe(true);
  expect(same('[1, 2]', '[-1, 0x2]')).toBe(true);
  // A binary minus, another name, a removed or added call, spacing, comments, a template with
  // an expression, an unreadable snippet.
  expect(same('a + 1', 'a - 1')).toBe(false);
  expect(same('a 1', 'a - 1')).toBe(false);
  expect(same('f(x) 1', 'f(x) - 1')).toBe(false);
  expect(same('AMOUNT', 'OTHER')).toBe(false);
  expect(same('AMOUNT', '1n')).toBe(false);
  expect(same('expect(a).toBe(1);', 'expect(a);')).toBe(false);
  expect(same('x: -1', 'x:  1')).toBe(false);
  expect(same('x: 1 // a', 'x: 1 // b')).toBe(false);
  expect(same('`a${b}`', '`a${c}`')).toBe(false);
  expect(valueSkeleton("'unterminated")).toBeNull();
});

it('[CT-06zxe] topLevelHelpers: function declarations and const arrow / function expressions with a block body', () => {
  const source = [
    "import { it } from 'vitest';",
    'async function a(x: number): Promise<{ v: number }> { return { v: x }; }',
    'export function b<T>(x: T) { return x; }',
    'function* g() { yield 1; }',
    'const c = async (x: number) => { return x; };',
    'export const d: (x: number) => number = (x) => { return x; };',
    'const e = function (y) { return y; };',
    'const f = x => { return x; }',
    'const expr = (x: number) => x + 1;',
    'const table = [1, 2];',
    'function twice() {}',
    'function twice() {}',
    "it('t', () => { function inner() {} });",
  ].join('\n');
  const { helpers, twice } = topLevelHelpers(source);
  expect([...helpers.keys()]).toEqual(['a', 'b', 'g', 'c', 'd', 'e', 'f']);
  expect([...twice]).toEqual(['twice']);
  const a = helpers.get('a');
  expect(source.slice(a?.start, a?.end)).toBe(
    'async function a(x: number): Promise<{ v: number }> { return { v: x }; }',
  );
  const d = helpers.get('d');
  expect(source.slice(d?.start, d?.end)).toBe(
    'export const d: (x: number) => number = (x) => { return x; }',
  );
});

it('[CT-06zxe] helperImpact: the test blocks naming a changed helper, through other helpers too; any other use is refused', () => {
  const source = [
    "import { describe, it } from 'vitest';",
    'function only() { return 1; }',
    'function viaOnly() { return only(); }',
    'const viaVia = () => { return viaOnly(); };',
    'function unrelated() { return 2; }',
    "describe('s', () => {",
    "  it('direct', () => { only(); });",
    "  it('through two helpers', () => { viaVia(); });",
    "  it('as a value', () => { [1].map(only); });",
    "  it('none', () => { unrelated(); });",
    '});',
  ].join('\n');
  expect(helperImpact(source, ['only'])).toEqual({
    ok: true,
    closure: ['only', 'viaOnly', 'viaVia'],
    affected: [true, true, true, false],
  });
  expect(helperImpact(source, ['unrelated'])).toEqual({
    ok: true,
    closure: ['unrelated'],
    affected: [false, false, false, true],
  });
  for (const use of [
    'beforeEach(() => { only(); });',
    'const result = only();',
    'export { viaOnly };',
    'const table = [viaVia];',
  ]) {
    const r = helperImpact(
      source.replace("describe('s', () => {", `${use}\ndescribe('s', () => {`),
      ['only'],
    );
    expect(r.ok).toBe(false);
  }
  expect(helperImpact('it(', ['only'])).toMatchObject({ ok: false });
});

it("[CT-06zxe] helperImpact: a use inside a template's ${…} counts where the template stands (review r1 S1-1)", () => {
  const source = [
    "import { it, expect } from 'vitest';",
    'function h() { expect(1).toBe(1); }',
    'function g() { return `${h()}`; }',
    'function k() { return `a${`b${h()}`}`; }',
    "it('[AC-X#1] through a helper', () => { g(); });",
    "it('[AC-X#2] directly', () => { void `${h()}`; });",
    "it('[AC-X#3] a call', () => { h(); });",
    "it('[AC-X#4] nested templates', () => { k(); });",
    "it('[AC-X#5] none', () => { void `${1}`; });",
  ].join('\n');
  expect(helperImpact(source, ['h'])).toEqual({
    ok: true,
    closure: ['h', 'g', 'k'],
    affected: [true, true, true, true, false],
  });
  // In a hook, a describe body or a top-level statement, inside ${…} too: the whole file.
  for (const use of [
    'beforeEach(() => { void `${h()}`; });',
    'const label = `${g()}`;',
    "describe('s', () => { const t = `${h()}`; });",
  ]) {
    expect(helperImpact(`${use}\n${source}`, ['h'])).toMatchObject({ ok: false });
  }
});

it('[CT-06zxe] valueSkeleton: a tagged template is not a value (review r1 S2-1 ①)', () => {
  const same = (a: string, b: string): boolean =>
    valueSkeleton(a) !== null && valueSkeleton(a) === valueSkeleton(b);
  expect(
    same("sql`select * from app.pay_anomaly where status = 'open'`", 'sql`select 1 where false`'),
  ).toBe(false);
  expect(same('db.sql`a`', 'db.sql`b`')).toBe(false);
  expect(same('f()`a`', 'f()`b`')).toBe(false);
  expect(same('x[0]`a`', 'x[0]`b`')).toBe(false);
  expect(same('sql<Row>`a`', 'sql<Row>`b`')).toBe(false);
  // Untagged templates stay values (after an operator, a keyword, a bracket).
  expect(same('x: `a`,', 'x: `b`,')).toBe(true);
  expect(same('return `a`;', 'return `b`;')).toBe(true);
  expect(same('toBe(`a`)', 'toBe(`b`)')).toBe(true);
});

it("[CT-06zxe] valueChangeRefusal: only an object property value or a matcher's expected argument may change (review r1 S2-1 ③)", () => {
  for (const [from, to] of [
    ['    diff_fen: AMOUNT,', '    diff_fen: -AMOUNT,'],
    ['diff_fen: order.amount_fen,', 'diff_fen: -order.amount_fen,'],
    ["status: 'open',", "status: 'closed',"],
    ["'a-b': 1,", "'a-b': 2,"],
    ['expect(x).toBe(500n);', 'expect(x).toBe(-1500n);'],
    ['.length).toBeGreaterThanOrEqual(1);', '.length).toBeGreaterThanOrEqual(2);'],
    ['expect(x).not.toEqual([1, { a: 2 }]);', 'expect(x).not.toEqual([3, { a: 4 }]);'],
    ['expect(rows).toMatchObject({ n: 1 })', 'expect(rows).toMatchObject({ n: 2 })'],
    ['toHaveLength(1);', 'toHaveLength(2);'],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).toBeNull();
  }
  for (const [from, to] of [
    [".where('status', '=', 'open')", ".where('status', '<>', 'open')"],
    [".where('status', '=', 'open')", ".where('status', '=', 'closed')"],
    [".where({ status: 'open' })", ".where({ status: 'closed' })"],
    [".selectFrom('app.a').where('n', '>', 1)", ".selectFrom('app.b').where('n', '>', 1)"],
    ["sql('select 1')", "sql('select 2')"],
    ['.set({ n: 1 }).execute()', '.set({ n: 2 }).execute()'],
    ['const n = 1;', 'const n = 2;'],
    ['f(1)', 'f(2)'],
    ['x(toBe(1))', 'x(toBe(2))'],
    ['expect(f(1)).toBe(2)', 'expect(f(3)).toBe(2)'],
    ['[1, 2]', '[1, 3]'],
    ['1);', '2);'],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).not.toBeNull();
  }
  expect(valueChangeRefusal("'unterminated", 'x')).toBe('it cannot be tokenized');
});

it('[CT-06zxh] valueChangeRefusal: a property value of an expectation only, a matcher at the end of an expect chain only (review r2 S2-2)', () => {
  for (const [from, to] of [
    // B2-15l, the whole helper: inside toMatchObject({…}) of expect(diffs[0]).
    [
      'function h() {\n  expect(diffs[0]).toMatchObject({\n    expected_fen: 0n,\n    diff_fen: AMOUNT,\n  });\n}',
      'function h() {\n  expect(diffs[0]).toMatchObject({\n    expected_fen: 0n,\n    diff_fen: -AMOUNT,\n  });\n}',
    ],
    ['expect(x).toEqual([{ a: 1 }]);', 'expect(x).toEqual([{ a: 2 }]);'],
    [
      'expect(x).toEqual(expect.objectContaining({ a: 1 }));',
      'expect(x).toEqual(expect.objectContaining({ a: 2 }));',
    ],
    [
      'expect(x).toEqual(expect.not.objectContaining({ a: 1 }));',
      'expect(x).toEqual(expect.not.objectContaining({ a: 2 }));',
    ],
    ['expect.soft(x).toBe(1);', 'expect.soft(x).toBe(2);'],
    ['expect.poll(() => x()).toBe(1);', 'expect.poll(() => x()).toBe(2);'],
    ['expect(x, "m").not.toBe(1);', 'expect(x, "m").not.toBe(2);'],
    ['await expect(p).resolves.toBe(1);', 'await expect(p).resolves.toBe(2);'],
    ["await expect(p).rejects.toThrow('a');", "await expect(p).rejects.toThrow('b');"],
    ['expect<number>(x).toBe(1);', 'expect<number>(x).toBe(2);'],
    ['expect(x).toEqual({ a: { b: 1 } });', 'expect(x).toEqual({ a: { b: 2 } });'],
    ['expect(x).toEqual(({ a: 1 }));', 'expect(x).toEqual(({ a: 2 }));'],
    // A fragment that begins before its context: the whole helper decides.
    ['{ a: 1 }', '{ a: 2 }'],
    ['.not.toBe(1)', '.not.toBe(2)'],
    ['not.toBe(1)', 'not.toBe(2)'],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).toBeNull();
  }
  for (const [from, to, why] of [
    // A ternary's false branch, a type annotation (no `{` or `,` before the key).
    ['const lim = strict ? 1 : 0;', 'const lim = strict ? 1 : 99;', 'outside an object property'],
    ["let s: 'open' = x;", "let s: 'closed' = x;", 'outside an object property'],
    [
      'insertOrder({ a: c ? 1 : 2 });',
      'insertOrder({ a: c ? 1 : 3 });',
      'outside an object property',
    ],
    ["(a, s: 'open') => a", "(a, s: 'closed') => a", 'outside an object property'],
    // A fixture's input, a query object, the actual side, a returned object.
    [
      "insertOrder(db, { status: 'open' })",
      "insertOrder(db, { status: 'closed' })",
      'insertOrder( call',
    ],
    [
      "const q = { text: 'select 1 where a = 1' };",
      "const q = { text: 'select 1 where false' };",
      'outside any expectation',
    ],
    ['expect(f({ amount: 1 })).toBe(3);', 'expect(f({ amount: 2 })).toBe(3);', 'f( call'],
    ['expect({ a: 1 }).toEqual(x);', 'expect({ a: 2 }).toEqual(x);', 'expect( call'],
    ['expect.soft({ a: 1 }).toEqual(x);', 'expect.soft({ a: 2 }).toEqual(x);', 'soft( call'],
    [
      'function h() { return { a: 1 }; }',
      'function h() { return { a: 2 }; }',
      'outside any expectation',
    ],
    [
      'expect(x).toEqual(rows.map((r) => ({ a: 1 })));',
      'expect(x).toEqual(rows.map((r) => ({ a: 2 })));',
      'map( call',
    ],
    [
      'expect(x).toEqual(f()({ a: 1 }));',
      'expect(x).toEqual(f()({ a: 2 }));',
      'the argument of a call',
    ],
    // Not a matcher of an expect chain.
    ['n.toString(16)', 'n.toString(2)', 'outside an object property'],
    ['n.toFixed(2)', 'n.toFixed(0)', 'outside an object property'],
    ['expect(n.toFixed(2)).toBe(x)', 'expect(n.toFixed(0)).toBe(x)', 'outside an object property'],
    ['a.not.toBe(1)', 'a.not.toBe(2)', 'outside an object property'],
    ['other(x).toBe(1)', 'other(x).toBe(2)', 'outside an object property'],
    ['vi.expect.soft(x).toBe(1)', 'vi.expect.soft(x).toBe(2)', 'outside an object property'],
    ['x.expect(y).toBe(1)', 'x.expect(y).toBe(2)', 'outside an object property'],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).toContain(why);
  }
});

it('[CT-06zxi] valueChangeRefusal: a value inside a function body between it and the matcher is no expected value (D10-388)', () => {
  const body = 'inside a function body';
  for (const [from, to] of [
    // The review r2 probe of CT-06zxh: an IIFE's local input, arrow and function, with and
    // without grouping parentheses.
    [
      'expect(actual).toEqual((() => { const input = { amount: 1 }; return makeExpected(input); })());',
      'expect(actual).toEqual((() => { const input = { amount: 2 }; return makeExpected(input); })());',
    ],
    [
      'expect(actual).toEqual((function () { const input = { amount: 1 }; return makeExpected(input); })());',
      'expect(actual).toEqual((function () { const input = { amount: 2 }; return makeExpected(input); })());',
    ],
    [
      'expect(actual).toEqual(function () { const input = { amount: 1 }; return makeExpected(input); }());',
      'expect(actual).toEqual(function () { const input = { amount: 2 }; return makeExpected(input); }());',
    ],
    [
      'expect(actual).toEqual((() => { return { amount: 1 }; })());',
      'expect(actual).toEqual((() => { return { amount: 2 }; })());',
    ],
    // An expression body called at once, with and without its grouping parentheses.
    [
      'expect(x).toEqual((() => ({ amount: 1 }))());',
      'expect(x).toEqual((() => ({ amount: 2 }))());',
    ],
    ['expect(x).toEqual(((v) => ({ a: 1 }))(0));', 'expect(x).toEqual(((v) => ({ a: 2 }))(0));'],
    ['expect(x).toEqual((() => [{ a: 1 }])());', 'expect(x).toEqual((() => [{ a: 2 }])());'],
    [
      'expect(x).toEqual({ b: ((v) => ({ a: 1 }))(0) });',
      'expect(x).toEqual({ b: ((v) => ({ a: 2 }))(0) });',
    ],
    // Not called: a function body, a method's body, an arrow in an array.
    [
      'expect(x).toEqual(() => { return { a: 1 }; });',
      'expect(x).toEqual(() => { return { a: 2 }; });',
    ],
    ['expect(x).toEqual(() => { return [1]; });', 'expect(x).toEqual(() => { return [2]; });'],
    [
      'expect(x).toEqual({ m() { return { a: 1 }; } });',
      'expect(x).toEqual({ m() { return { a: 2 }; } });',
    ],
    ['expect(x).toEqual([() => 1]);', 'expect(x).toEqual([() => 2]);'],
    [
      'expect(x).toEqual(expect.objectContaining({ f: () => ({ a: 1 }) }));',
      'expect(x).toEqual(expect.objectContaining({ f: () => ({ a: 2 }) }));',
    ],
    // The whole helper, as red-check checks it.
    [
      'function h() {\n  expect(a).toEqual((() => {\n    const input = {\n      amount: 1,\n    };\n    return make(input);\n  })());\n}',
      'function h() {\n  expect(a).toEqual((() => {\n    const input = {\n      amount: 2,\n    };\n    return make(input);\n  })());\n}',
    ],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).toContain(body);
  }
  // Still accepted: an asymmetric matcher's object, nested objects and arrays, an arrow before a
  // `,` of the same object, B2-15l's whole helper.
  for (const [from, to] of [
    [
      'expect(x).toEqual(expect.objectContaining({ a: { b: 1 } }));',
      'expect(x).toEqual(expect.objectContaining({ a: { b: 2 } }));',
    ],
    ['expect(x).toEqual([{ a: [{ b: 1 }] }]);', 'expect(x).toEqual([{ a: [{ b: 2 }] }]);'],
    ['expect(x).toEqual({ f: () => y, b: 1 });', 'expect(x).toEqual({ f: () => y, b: 2 });'],
    ['expect(x).toEqual([() => y, 1]);', 'expect(x).toEqual([() => y, 2]);'],
    ['expect.poll(() => x()).toEqual({ a: 1 });', 'expect.poll(() => x()).toEqual({ a: 2 });'],
    ['await expect(p).resolves.toEqual({ a: 1 });', 'await expect(p).resolves.toEqual({ a: 2 });'],
    ['expect(x).toEqual({ a: { b: 1 } });', 'expect(x).toEqual({ a: { b: 2 } });'],
    [
      'async function h() {\n  expect(diffs[0]).toMatchObject({\n    expected_fen: 0n,\n    diff_fen: AMOUNT,\n  });\n}',
      'async function h() {\n  expect(diffs[0]).toMatchObject({\n    expected_fen: 0n,\n    diff_fen: -AMOUNT,\n  });\n}',
    ],
    [
      'const h = async () => {\n  expect(rows).toMatchObject({\n    diff_fen: order.amount_fen,\n  });\n};',
      'const h = async () => {\n  expect(rows).toMatchObject({\n    diff_fen: -order.amount_fen,\n  });\n};',
    ],
  ] as const) {
    expect(valueChangeRefusal(from, to), `${from} → ${to}`).toBeNull();
  }
});

it('[CT-06zxh] helperNamedInLiteral: a string, template or regex literal naming the closure outside the changed helpers (review r2 S2-1)', () => {
  const head = [
    "import { it, expect } from 'vitest';",
    'function h() { expect(1).toBe(1); }',
    'function g() { h(); }',
  ].join('\n');
  const named = (rest: string, names = ['h', 'g']): string | null =>
    helperNamedInLiteral(`${head}\n${rest}`, names, ['h']);
  // The review r2 probes: eval, a key after a dynamic import of the file itself.
  expect(named("it('[A#1]', () => { eval('h()'); });\nit('[A#2]', () => { h(); });")).toContain(
    'a literal names "h"',
  );
  expect(
    named(
      "it('[A#1]', async () => { const m = await import('./x.test.ts'); m['h' as 'h'](); });\nit('[A#2]', () => { h(); });",
    ),
  ).toContain('a literal names "h"');
  for (const rest of [
    "it('[A#1]', () => { void 'call g'; });", // a caller of h
    'it(\'[A#1]\', () => { void "h"; });',
    "it('[A#1]', () => { void `run h now`; });",
    "it('[A#1]', () => { void `${1} h`; });",
    "it('[A#1]', () => { void `${'h'}`; });", // a string inside ${…}
    "it('[A#1]', () => { void /h\\(/; });",
    "it('h works', () => { h(); });", // a test title
    "const T = 'g';",
  ]) {
    expect(named(rest), rest).not.toBeNull();
  }
  for (const rest of [
    "it('[A#1]', () => { h(); void 'hx gh $h_'; });", // not as a whole word
    "it('[A#1]', () => { void `${h()}`; });", // an identifier inside ${…} (helperImpact)
    "it('[A#1]', () => { void 'k'; });",
  ]) {
    expect(named(rest), rest).toBeNull();
  }
  // Inside the changed helper itself it is no call by a string; inside a caller it is.
  expect(
    helperNamedInLiteral(
      "function h() { expect('h').toBe('h'); }\nit('[A#1]', () => { h(); });",
      ['h'],
      ['h'],
    ),
  ).toBeNull();
  expect(
    helperNamedInLiteral(
      "function h() { expect(1).toBe(1); }\nfunction g() { void 'h'; h(); }\nit('[A#1]', () => { g(); });",
      ['h', 'g'],
      ['h'],
    ),
  ).toContain('a literal names "h"');
  expect(helperNamedInLiteral("it('", ['h'], ['h'])).toContain('cannot be read');
});

it('[AC-CT-06zzz#1] mayImportRuleTest counts only an explicit import of the sibling', () => {
  const file = 'test/spec/m/a.int.test.ts';
  const sibling = 'test/spec/m/b.int.test.ts';
  const loaded = mod(sibling, '');
  // Loaded by the closure, or a resolved specifier in any of its modules.
  expect(mayImportRuleTest(sibling, [mod(file, ''), loaded])).toBe(`it loads ${sibling}`);
  // The sibling exists but the closure does not follow it: only the resolved specifier shows it.
  const importing = relativeClosure(
    file,
    (p) => (p === file ? "import './b.int.test.ts';" : p === sibling ? '' : null),
    () => false,
  );
  expect(mayImportRuleTest(sibling, importing)).toBe(
    `${file} imports ${sibling} (./b.int.test.ts)`,
  );
  // A module that cannot be tokenized may import it: its imports cannot be read.
  const unreadable = mod(file, "const s = 'unterminated;");
  expect(unreadable.literals).toBeNull();
  expect(mayImportRuleTest(sibling, [unreadable])).toBe(`${file} cannot be tokenized`);
  // A name in the text, a computed import and a listing are mayReadSupport's rules, not these.
  const computed = mod(
    file,
    "await import(`./${name}`); const n = 'b.int.test.ts'; readdirSync('.');",
  );
  expect(mayImportRuleTest(sibling, [computed])).toBeNull();
  expect(mayReadSupport(file, sibling, [computed])).not.toBeNull();
});

// CT-06zzzc (D10-623): compareOutsideChanged, for a file listed in red_exempt_outside.
const OUT_BASE = [
  HEADER,
  "import { a } from './a.ts';",
  '',
  'const GROUPS = [',
  "  ['alpha', 1],",
  "  ['bridge_origins', 2],",
  "  ['gamma', 3],",
  '];',
  '',
  "describe('cfg', () => {",
  "  it('[AC-1] one', () => {",
  '    expect(a(1)).toBe(1);',
  '  });',
  '',
  '  for (const [name, n] of GROUPS) {',
  '    it(`[AC-2] group ${name}`, () => {',
  '      expect(a(n)).toBe(n);',
  '    });',
  '  }',
  '',
  "  it('[AC-3] three', () => {",
  '    expect(a(3)).toBe(3);',
  '  });',
  '});',
  '',
].join('\n');

function outside(base: string, head: string): { changed: Record<string, boolean>; lines: string } {
  const c = compareOutsideChanged(base, head);
  if (c.whole) throw new Error(`judged as a whole: ${c.reason}`);
  return {
    changed: Object.fromEntries(c.blocks.map((b) => [b.title, b.changed])),
    lines: c.lines,
  };
}

it('[CT-06zzzc] compareOutsideChanged: an import and a removed table row change no test block; the head lines are listed', () => {
  const head = OUT_BASE.replace(
    "import { a } from './a.ts';",
    "import { a } from './a.ts';\nimport { sign } from './sign.ts';",
  ).replace("  ['bridge_origins', 2],\n", '');
  // compareTestFile judges the whole file (code outside the tests changed).
  expect(compareTestFile(OUT_BASE, head)).toMatchObject({ whole: true, outside: true });
  expect(outside(OUT_BASE, head)).toEqual({
    changed: {
      'cfg > [AC-1] one': false,
      'cfg > [AC-2] group *': false,
      'cfg > [AC-3] three': false,
    },
    // L3: the import added; L7: the row removed (shown at the lines of the tokens around it).
    lines: 'L3, L7',
  });
  // A changed block is changed; a fixture value spanning lines is a range.
  const body = head
    .replace('expect(a(3)).toBe(3);', 'expect(a(3)).toBe(4);')
    .replace("const GROUPS = [\n  ['alpha', 1],", "const GROUPS = [\n  ['alpha',\n    7],");
  expect(outside(OUT_BASE, body)).toEqual({
    changed: {
      'cfg > [AC-1] one': false,
      'cfg > [AC-2] group *': false,
      'cfg > [AC-3] three': true,
    },
    lines: 'L3, L6-8',
  });
  // Identical files: nothing listed, nothing changed.
  expect(outside(OUT_BASE, OUT_BASE).lines).toBe('');
});

it('[CT-06zzzc] compareOutsideChanged: a block wrapped, led by new code, moved past an unchanged statement or into another loop is changed', () => {
  const wrapped = OUT_BASE.replace(
    "  it('[AC-1] one', () => {\n    expect(a(1)).toBe(1);\n  });",
    "  if (a(0)) {\n  it('[AC-1] one', () => {\n    expect(a(1)).toBe(1);\n  });\n  }",
  );
  expect(outside(OUT_BASE, wrapped).changed['cfg > [AC-1] one']).toBe(true);
  const led = OUT_BASE.replace("  it('[AC-1] one'", "  if (a(0)) it('[AC-1] one'");
  expect(outside(OUT_BASE, led).changed['cfg > [AC-1] one']).toBe(true);
  // The loop's head changed: the block inside it is changed (it runs over other rows).
  const loop = OUT_BASE.replace('of GROUPS)', 'of GROUPS.slice(1))');
  expect(outside(OUT_BASE, loop).changed).toMatchObject({
    'cfg > [AC-1] one': false,
    'cfg > [AC-2] group *': true,
  });
  // [AC-1] moved past the (unchanged) loop: changed, though its text and describe are the same.
  const block1 = "  it('[AC-1] one', () => {\n    expect(a(1)).toBe(1);\n  });\n";
  const moved = OUT_BASE.replace(block1, '').replace(
    "  it('[AC-3] three'",
    `${block1}\n  it('[AC-3] three'`,
  );
  expect(outside(OUT_BASE, moved).changed).toMatchObject({
    'cfg > [AC-1] one': true,
    'cfg > [AC-3] three': false,
  });
  // A file that cannot be tokenized is judged as a whole.
  expect(compareOutsideChanged(OUT_BASE, `${OUT_BASE}\nconst s = 'open`)).toMatchObject({
    whole: true,
  });
});

it('[CT-06zzzc] compareOutsideChanged: the code ending an enclosing statement counts (do-while condition, IIFE arguments; Codex review r1 S2)', () => {
  const body = "    it('[AC-9] loop', () => {\n      expect(a(n)).toBe(n);\n    });";
  const doWhile = (cond: string, tail = ''): string =>
    OUT_BASE.replace(
      "  it('[AC-3] three'",
      `  let n = 0;\n  do {\n${body}\n    n += 1;\n  } while (${cond})${tail};\n\n  it('[AC-3] three'`,
    );
  const base = doWhile('n < 2');
  // The condition changed: the block inside the loop is changed (it must be red).
  expect(outside(base, doWhile('n < 3')).changed).toMatchObject({
    'cfg > [AC-1] one': false,
    'cfg > [AC-9] loop': true,
    'cfg > [AC-3] three': false,
  });
  // Unchanged condition, a change elsewhere outside the tests: the block stays unchanged.
  const elsewhere = doWhile('n < 2').replace("  ['gamma', 3],\n", '');
  expect(outside(base, elsewhere).changed['cfg > [AC-9] loop']).toBe(false);
  // A body-less do-while around the block itself: its condition counts as well.
  const bare = (cond: string): string =>
    OUT_BASE.replace(
      "  it('[AC-3] three', () => {\n    expect(a(3)).toBe(3);\n  });",
      `  do it('[AC-3] three', () => {\n    expect(a(3)).toBe(3);\n  })\n  while (${cond});`,
    );
  expect(outside(bare('a(0)'), bare('a(1)')).changed['cfg > [AC-3] three']).toBe(true);
  expect(outside(bare('a(0)'), bare('a(0)')).changed['cfg > [AC-3] three']).toBe(false);
  // IIFE tails: the arguments of `}).call(…)` and `})(…)`.
  const iife = (args: string, call = '.call'): string =>
    OUT_BASE.replace(
      "  it('[AC-3] three', () => {\n    expect(a(3)).toBe(3);\n  });",
      `  (function (k) {\n  it('[AC-3] three', () => {\n    expect(a(k)).toBe(3);\n  });\n  })${call}(${args});`,
    );
  expect(outside(iife('this, 3'), iife('this, 4')).changed['cfg > [AC-3] three']).toBe(true);
  expect(outside(iife('this, 3'), iife('this, 3')).changed['cfg > [AC-3] three']).toBe(false);
  expect(outside(iife('3', ''), iife('4', '')).changed['cfg > [AC-3] three']).toBe(true);
  expect(outside(iife('3', ''), iife('3', '')).changed['cfg > [AC-3] three']).toBe(false);
  // A block statement ends at its line break: a statement after the loop is not its tail.
  const after = (stmt: string): string =>
    OUT_BASE.replace('    });\n  }\n', `    });\n  }\n  ${stmt}\n`);
  expect(outside(after('const z = 1'), after('const z = 2')).changed).toMatchObject({
    'cfg > [AC-2] group *': false,
  });
});

it('[CT-06zzzd] formatEachTitle: the known placeholders as Vitest 5 formats them, null for the rest', () => {
  expect(formatEachTitle('case %s', ['x'], 0)).toBe('case x');
  expect(formatEachTitle('%# %$ %s %d %i', ['a', 2.5, 3], 4)).toBe('4 5 a 2.5 3');
  expect(formatEachTitle('%s %s %s %s', [-0, null, undefined, false], 0)).toBe(
    '-0 null undefined false',
  );
  expect(formatEachTitle('%d', [-0], 0)).toBe('0');
  expect(formatEachTitle('no placeholder', ['x'], 0)).toBe('no placeholder');
  for (const t of ['%o', '%O', '%j', '%f', '%c', '%%', '50% off', '$a', '%']) {
    expect(formatEachTitle(t, [1], 0), t).toBeNull();
  }
  expect(formatEachTitle('%s %s', ['x'], 0)).toBeNull();
  expect(formatEachTitle('%d', ['1'], 0)).toBeNull();
  expect(formatEachTitle('%i', [1.5], 0)).toBeNull();
});

it('[CT-06zzzd] formatObjectTitle: $name of literal fields as Vitest 5.0.5 formats them (truncation at 40), null otherwise', () => {
  type Field =
    Parameters<typeof formatObjectTitle>[1] extends ReadonlyMap<string, infer F> ? F : never;
  const f = (entries: Record<string, unknown>) =>
    new Map<string, Field>(
      Object.entries(entries).map(([k, v]): [string, Field] =>
        v === CODE ? [k, { literal: false }] : [k, { literal: true, value: v as string }],
      ),
    );
  const CODE = Symbol('code');
  expect(TITLE_VALUE_TRUNCATE).toBe(40);
  expect(formatObjectTitle('$label：$hit', f({ label: '弱', hit: true, header: CODE }), 0)).toBe(
    '弱：true',
  );
  expect(formatObjectTitle('%# %$ $n', f({ n: -0 }), 2)).toBe('2 3 -0');
  expect(formatObjectTitle('$n $z', f({ n: 1.5, z: null }), 0)).toBe('1.5 null');
  // 40 characters stay; 41 become 39 and "…"; a high surrogate at the cut is dropped too.
  expect(formatObjectTitle('$s', f({ s: 'b'.repeat(40) }), 0)).toBe('b'.repeat(40));
  expect(formatObjectTitle('$s', f({ s: 'b'.repeat(41) }), 0)).toBe(`${'b'.repeat(39)}…`);
  expect(formatObjectTitle('$s', f({ s: `${'b'.repeat(37)}😀${'b'.repeat(5)}` }), 0)).toBe(
    `${'b'.repeat(37)}😀…`,
  );
  expect(formatObjectTitle('$s', f({ s: `${'b'.repeat(38)}😀${'b'.repeat(5)}` }), 0)).toBe(
    `${'b'.repeat(38)}…`,
  );
  // Key regex as Vitest's: CJK letters continue a key.
  expect(formatObjectTitle('$label下', f({ label: 'x' }), 0)).toBeNull();
  for (const t of ['$header', '$missing', '$a.b', '$0', '$a$b', '$label %s', '%%', '%o $label']) {
    expect(formatObjectTitle(t, f({ label: 'x', header: CODE, a: 'y' }), 0), t).toBeNull();
  }
  expect(formatObjectTitle('$u', f({ u: undefined }), 0)).toBeNull();
});

// CT-06zzze (D10-657, after B1-05zc): a split .each table keeps rows of the base table.
const ROWS_AC9 = test('[AC-9] other');
const ROWS_BASE = src(
  test('[AC-0] plain'),
  '',
  "it.each(['feed', 'pool', 'search', null])(",
  "  '[AC-8] source %s inherits',",
  '  async (source) => {',
  '    expect(await f(source)).toBe(1);',
  '  },',
  ');',
  '',
  ROWS_AC9,
);
/** The rows search and null moved out to a new block with a new title (the B1-05zc shape). */
const ROWS_SPLIT = [
  "it.each(['search', null])(",
  "  '[AC-8] source %s single',",
  '  async (source) => {',
  '    expect(await f(source)).toBe(2);',
  '  },',
  ');',
  '',
].join('\n');
const rowsHead = (table = "['feed', 'pool']", base = ROWS_BASE): string =>
  base
    .replace("['feed', 'pool', 'search', null]", table)
    .replace(ROWS_AC9, `${ROWS_SPLIT}\n${ROWS_AC9}`);
const NEW_BLOCK =
  '① no .each / .for block of the base has the same title template and callback under the same describes';

it('[CT-06zzze] compareEachRows: a base .each table with rows removed keeps its rows, under the same title template and callback', () => {
  expect(compareEachRows(ROWS_BASE, rowsHead())).toEqual([
    null,
    {
      ok: true,
      names: ['[AC-8] source feed inherits', '[AC-8] source pool inherits'],
      removed: 2,
    },
    { ok: false, reason: NEW_BLOCK },
    null,
  ]);
  // Keeping the last rows, or one row only, is a subsequence too.
  expect(compareEachRows(ROWS_BASE, rowsHead("['search', null]"))?.[1]).toEqual({
    ok: true,
    names: ['[AC-8] source search inherits', '[AC-8] source null inherits'],
    removed: 2,
  });
  expect(compareEachRows(ROWS_BASE, rowsHead("['pool']"))?.[1]).toEqual({
    ok: true,
    names: ['[AC-8] source pool inherits'],
    removed: 3,
  });
  // A side that cannot be read as tests: null.
  expect(compareEachRows(ROWS_BASE, 'it(')).toBeNull();
});

it('[CT-06zzze] compareEachRows ①: one character of the title template or the callback, the call before the table, or two twins refuse', () => {
  const kept = (head: string) => compareEachRows(ROWS_BASE, head)?.[1];
  expect(
    kept(rowsHead().replace("'[AC-8] source %s inherits'", "'[AC-8] source %s inherit'")),
  ).toEqual({ ok: false, reason: NEW_BLOCK });
  expect(kept(rowsHead().replace('f(source)).toBe(1)', 'f(source)).toBe(3)'))).toEqual({
    ok: false,
    reason: NEW_BLOCK,
  });
  expect(kept(rowsHead().replace('async (source)', '(source)'))).toEqual({
    ok: false,
    reason: NEW_BLOCK,
  });
  const typed = kept(rowsHead().replace("it.each(['feed'", "it.each<string | null>(['feed'"));
  expect(typed?.ok).toBe(false);
  expect(typed?.ok === false && typed.reason).toMatch(
    /^① the call before the table differs from the base's \("it \. each" → "it \. each < string \| null >"\)$/,
  );
  const concurrent = kept(rowsHead().replace("it.each(['feed'", "it.concurrent.each(['feed'"));
  expect(concurrent?.ok === false && concurrent.reason).toMatch(/^① the call before the table/);
  // The same title template and callback twice at the head: not one to one.
  const twice = rowsHead().replace(
    ROWS_AC9,
    `${ROWS_SPLIT.replace("'[AC-8] source %s single'", "'[AC-8] source %s inherits'").replace('toBe(2)', 'toBe(1)')}\n${ROWS_AC9}`,
  );
  expect(compareEachRows(ROWS_BASE, twice)?.[1]).toEqual({
    ok: false,
    reason:
      '① 1 block(s) of the base and 2 of the head have this title template and callback under the same describes: not one to one',
  });
});

it('[CT-06zzze] compareEachRows ③: a changed, added or reordered row, nothing removed, or a moved block refuse', () => {
  const kept = (table: string) => compareEachRows(ROWS_BASE, rowsHead(table))?.[1];
  expect(kept("['feeds', 'pool']")).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "\'feeds\'" is changed, added or moved',
  });
  expect(kept("['feed', 'pool', 'extra']")).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "\'extra\'" is changed, added or moved',
  });
  expect(kept("['pool', 'feed']")).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "\'feed\'" is changed, added or moved',
  });
  // The whole table kept but the block moved after [AC-9]: nothing removed.
  const whole = ROWS_BASE.replace(/it\.each[\s\S]*?\n\);\n/, '').replace(
    ROWS_AC9,
    `${ROWS_AC9}\n\n${/it\.each[\s\S]*?\n\);/.exec(ROWS_BASE)?.[0] ?? ''}`,
  );
  expect(compareEachRows(ROWS_BASE, whole)?.[2]).toEqual({
    ok: false,
    reason: '③ no row of the base table was removed (the block changed elsewhere)',
  });
  // Rows removed and the block moved past an unchanged test: refused.
  const moved = whole.replace("['feed', 'pool', 'search', null]", "['feed', 'pool']");
  expect(compareEachRows(ROWS_BASE, moved)?.[2]).toEqual({
    ok: false,
    reason: '③ the block moved among the blocks whose text is as at the base',
  });
});

it('[CT-06zzze] compareEachRows ②: a table by name, a title following the index, a modifier refuse; object rows with as const under a describe qualify', () => {
  const named = src(
    "const SOURCES = ['feed', 'pool', 'search', null] as const;",
    ROWS_BASE.slice(src().length),
  ).replace("it.each(['feed', 'pool', 'search', null])", 'it.each(SOURCES)');
  const namedHead = named
    .replace('it.each(SOURCES)', "it.each(['feed', 'pool'])")
    .replace(ROWS_AC9, `${ROWS_SPLIT}\n${ROWS_AC9}`);
  expect(compareEachRows(named, namedHead)?.[1]).toEqual({
    ok: false,
    reason: '② the base table is not an inline array of literal rows',
  });
  expect(compareEachRows(ROWS_BASE, rowsHead('[...SOURCES]'))?.[1]).toEqual({
    ok: false,
    reason: '② the head table is not an inline array of literal rows',
  });
  // %# moves with the index: the kept row null is #3 at the base, #2 at the head.
  const indexed = ROWS_BASE.replace("'[AC-8] source %s inherits'", "'[AC-8] #%# source %s'");
  expect(compareEachRows(indexed, rowsHead("['feed', 'pool', null]", indexed))?.[1]).toEqual({
    ok: false,
    reason:
      '② row 2 is named "[AC-8] #2 source null", at the base "[AC-8] #3 source null" (a title that follows the index)',
  });
  // A modifier makes no name certain.
  // Built from parts: the test guard rejects the literal modifier in a test file (no-skip-only).
  const skipped = ROWS_BASE.replace("it.each(['feed'", ['it', 'skip', "each(['feed'"].join('.'));
  expect(compareEachRows(skipped, rowsHead("['feed', 'pool']", skipped))?.[1]).toEqual({
    ok: false,
    reason:
      '② the full names of the rows are not certain (a title, describe or placement Vitest names in a way not read here, or a modifier)',
  });
  // The B1-05zc disclaimer shape: object rows, `as const`, a $name title, inside a describe.
  const OBJ_BASE = src(
    "describe('d', () => {",
    '  it.each([',
    "    { basis: 'normal' as const, tail: ['a'] },",
    "    { basis: 'risk' as const, tail: ['b'] },",
    "    { basis: 'none' as const, tail: [] },",
    "  ])('[AC-10] $basis keys', async ({ basis, tail }) => {",
    '    expect(await g(basis)).toEqual(tail);',
    '  });',
    '});',
  );
  const OBJ_HEAD = OBJ_BASE.replace("    { basis: 'risk' as const, tail: ['b'] },\n", '');
  expect(compareEachRows(OBJ_BASE, OBJ_HEAD)).toEqual([
    { ok: true, names: ['d > [AC-10] normal keys', 'd > [AC-10] none keys'], removed: 1 },
  ]);
  // `as const` is read for compareEachRows only: CT-06zzzd's names are unchanged.
  const same = compareOutsideChanged(OBJ_BASE, OBJ_BASE);
  expect(same.whole === false && same.blocks[0]?.names).toBeNull();
});

// CT-06zzzf (D10-670, after B1-06zf and B2-03s): an outer `as const` on both sides, BigInt rows.
const asConstPair = (base: string, head: string) =>
  compareEachRows(ROWS_BASE.replace("['feed', 'pool', 'search', null]", base), rowsHead(head))?.[1];
const ONE_SIDE = (b: string, h: string): string =>
  `② the table is followed by \`as const\` on one side only, or written differently (base ${JSON.stringify(b)}, head ${JSON.stringify(h)})`;

it('[CT-06zzzf] compareEachRows ②: a whole table followed by as const on both sides is read, rows removed only qualify', () => {
  expect(
    asConstPair("['feed', 'pool', 'search', null] as const", "['feed', 'pool'] as const"),
  ).toEqual({
    ok: true,
    names: ['[AC-8] source feed inherits', '[AC-8] source pool inherits'],
    removed: 2,
  });
  // Rows that are arrays (the B1-06zf shape).
  const PAIRS = src(
    'it.each([',
    "  ['taobao', 'absent'],",
    "  ['jd', 'absent'],",
    "  ['pdd', 'absent'],",
    "] as const)('[AC-6] %s is %s', async (p, s) => {",
    '  expect(await h(p)).toBe(s);',
    '});',
  );
  expect(compareEachRows(PAIRS, PAIRS.replace("  ['jd', 'absent'],\n", ''))).toEqual([
    {
      ok: true,
      names: ['[AC-6] taobao is absent', '[AC-6] pdd is absent'],
      removed: 1,
    },
  ]);
  // A changed row is still refused (③), and so is any other text after the table.
  expect(
    asConstPair("['feed', 'pool', 'search', null] as const", "['feeds', 'pool'] as const"),
  ).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "\'feeds\'" is changed, added or moved',
  });
  expect(
    asConstPair(
      "['feed', 'pool', 'search', null] as const satisfies X",
      "['feed', 'pool'] as const satisfies X",
    ),
  ).toEqual({ ok: false, reason: '② the base table is not an inline array of literal rows' });
  // CT-06zzzd's names keep reading an inline array alone: an outer `as const` makes them uncertain.
  const outer = ROWS_BASE.replace(
    "['feed', 'pool', 'search', null]",
    "['feed', 'pool', 'search', null] as const",
  );
  const same = compareOutsideChanged(outer, outer);
  expect(same.whole === false && same.blocks[1]?.names).toBeNull();
});

it('[CT-06zzzf] compareEachRows ②: an outer as const on one side only refuses', () => {
  expect(asConstPair("['feed', 'pool', 'search', null] as const", "['feed', 'pool']")).toEqual({
    ok: false,
    reason: ONE_SIDE('as const', ''),
  });
  expect(asConstPair("['feed', 'pool', 'search', null]", "['feed', 'pool'] as const")).toEqual({
    ok: false,
    reason: ONE_SIDE('', 'as const'),
  });
});

const BIG_BASE = src(
  'it.each([null, 789n, 0n, 123n, 9007199254740993n, -5n])(',
  "  '[AC-3] amount %s',",
  '  async (v) => {',
  '    expect(await k(v)).toBe(true);',
  '  },',
  ');',
);
const bigHead = (table: string): string =>
  BIG_BASE.replace('[null, 789n, 0n, 123n, 9007199254740993n, -5n]', table);

it('[CT-06zzzf] compareEachRows ②: BigInt and null rows kept token for token qualify, named as Vitest names them', () => {
  expect(compareEachRows(BIG_BASE, bigHead('[null, 789n, 9007199254740993n, -5n]'))).toEqual([
    {
      ok: true,
      names: [
        '[AC-3] amount null',
        '[AC-3] amount 789n',
        '[AC-3] amount 9007199254740993n',
        '[AC-3] amount -5n',
      ],
      removed: 2,
    },
  ]);
  // %d and %i name a BigInt the same way; with an outer `as const` on both sides too.
  const d = BIG_BASE.replace("'[AC-3] amount %s'", "'[AC-3] amount %d / %i'").replace(
    '[null, 789n, 0n, 123n, 9007199254740993n, -5n]',
    '[[789n, 1n], [0n, 2n], [9007199254740993n, 3n]] as const',
  );
  expect(
    compareEachRows(
      d,
      d.replace(
        '[[789n, 1n], [0n, 2n], [9007199254740993n, 3n]]',
        '[[789n, 1n], [9007199254740993n, 3n]]',
      ),
    ),
  ).toEqual([
    {
      ok: true,
      names: ['[AC-3] amount 789n / 1n', '[AC-3] amount 9007199254740993n / 3n'],
      removed: 1,
    },
  ]);
  // Object rows: `$name` of a BigInt field.
  const obj = src(
    "it.each([{ v: 1n }, { v: 2n }, { v: 3n }])('[AC-4] $v ok', async ({ v }) => {",
    '  expect(await k(v)).toBe(true);',
    '});',
  );
  expect(compareEachRows(obj, obj.replace('{ v: 2n }, ', ''))).toEqual([
    { ok: true, names: ['[AC-4] 1n ok', '[AC-4] 3n ok'], removed: 1 },
  ]);
  // CT-06zzzd's names do not read a BigInt.
  const same = compareOutsideChanged(BIG_BASE, BIG_BASE);
  expect(same.whole === false && same.blocks[0]?.names).toBeNull();
});

it('[CT-06zzzf] compareEachRows ③: a BigInt row changed, written as a number, or a neighbouring large integer refuses', () => {
  const kept = (table: string) => compareEachRows(BIG_BASE, bigHead(table))?.[0];
  expect(kept('[null, 788n]')).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "788n" is changed, added or moved',
  });
  expect(kept('[null, 789]')).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "789" is changed, added or moved',
  });
  expect(kept('[null, 9007199254740992n]')).toEqual({
    ok: false,
    reason:
      '③ the head table is not the base table with rows removed: row "9007199254740992n" is changed, added or moved',
  });
  // Not a decimal BigInt: not a literal row.
  const hex = BIG_BASE.replace('789n', '0x1n');
  expect(compareEachRows(hex, hex.replace(', 0n', ''))?.[0]).toEqual({
    ok: false,
    reason: '② the base table is not an inline array of literal rows',
  });
});

it('[CT-06zzzf] formatEachTitle and formatObjectTitle name a BigInt as Vitest does', () => {
  expect(formatEachTitle('%s|%d|%i', [9007199254740993n, -1n, 0n], 0)).toBe(
    '9007199254740993n|-1n|0n',
  );
  expect(formatObjectTitle('$v', new Map([['v', { literal: true, value: 12n }]]), 0)).toBe('12n');
  expect(
    formatObjectTitle('$v', new Map([['v', { literal: true, value: 10n ** 40n }]]), 0),
  ).toBeNull();
});

// CT-06zzzg (D10-701, after B2-09v and FU-B209R-FLAKE): the declared blocks of changed frozen tests.
it('[CT-06zzzg] compareModifiedBlocks: a declared block changed in place, its raw text both sides, nothing else changed', () => {
  const base = src(test('[AC-1] a'), '', test('[AC-2] b', 'expect(2).toBe(2); // two'));
  const head = src(test('[AC-1] a'), '', test('[AC-2] b', 'expect(2).toStrictEqual(2); // two'));
  // CT-06zzzzr: a found block also says `headTest` (asserted exactly in the CT-06zzzzr tests below).
  expect(compareModifiedBlocks(base, head, ['[AC-2] b'])).toMatchObject({
    ok: true,
    blocks: [
      {
        test: '[AC-2] b',
        found: true,
        before: "it('[AC-2] b', () => {\n  expect(2).toBe(2); // two\n});",
        after: "it('[AC-2] b', () => {\n  expect(2).toStrictEqual(2); // two\n});",
        changed: true,
      },
    ],
    outside: null,
  });
  // The declared block unchanged: found, changed false (the caller calls the entry redundant).
  expect(compareModifiedBlocks(base, base, ['[AC-2] b'])).toMatchObject({
    ok: true,
    blocks: [{ test: '[AC-2] b', found: true, changed: false }],
    outside: null,
  });
  // A comment-only change is no change (normalised as compareTestFile), but `before` / `after`
  // are the raw texts.
  const comment = src(test('[AC-1] a'), '', test('[AC-2] b', 'expect(2).toBe(2); // 2'));
  const only = compareModifiedBlocks(base, comment, ['[AC-2] b']);
  expect(only).toMatchObject({ ok: true, blocks: [{ found: true, changed: false }] });
  expect(only.ok && only.blocks[0]?.found === true ? only.blocks[0].after : '').toContain('// 2');
});

it('[CT-06zzzg] compareModifiedBlocks: any change outside the declared blocks is said in outside', () => {
  const base = src(test('[AC-1] a'), test('[AC-2] b'));
  const tightened = test('[AC-2] b', 'expect(2).toStrictEqual(2);');
  const cases: [string, string, RegExp][] = [
    [
      'an import',
      `import { x } from './x.ts';\n${src(test('[AC-1] a'), tightened)}`,
      /code outside the tests changed/,
    ],
    [
      'a helper',
      src('const k = 1;', test('[AC-1] a'), tightened),
      /code outside the tests changed/,
    ],
    [
      'another test',
      src(test('[AC-1] a', 'expect(3).toBe(3);'), tightened),
      /test block 1 \("\[AC-1\] a"\) is not declared and differs from the base/,
    ],
    [
      'a test added',
      src(test('[AC-1] a'), tightened, test('[AC-3] c')),
      /a test was added or removed/,
    ],
    ['a test removed', src(tightened), /a test was added or removed/],
    ['moved', src(tightened, test('[AC-1] a')), /moved|not declared/],
  ];
  for (const [name, head, why] of cases) {
    const got = compareModifiedBlocks(base, head, ['[AC-2] b']);
    expect(got.ok, name).toBe(true);
    expect(got.ok ? got.outside : null, name).toMatch(why);
  }
});

it('[CT-06zzzg] compareModifiedBlocks: a declared block gone, renamed, ambiguous or not static is not found; an unreadable side is not ok', () => {
  const base = src(test('[AC-1] a'), test('[AC-2] b'));
  const notFound = (b: string, h: string, names: string[]): string[] => {
    const got = compareModifiedBlocks(b, h, names);
    if (!got.ok) throw new Error(got.reason);
    return got.blocks.map((x) => (x.found ? 'found' : x.reason));
  };
  expect(notFound(base, src(test('[AC-1] a')), ['[AC-2] b'])).toEqual([
    'the test is gone at the head (removed or renamed: a removal is not a change of a frozen test)',
  ]);
  expect(notFound(base, src(test('[AC-1] a'), test('[AC-2] b2')), ['[AC-2] b'])).toEqual([
    'the test is gone at the head (removed or renamed: a removal is not a change of a frozen test)',
  ]);
  expect(notFound(base, base, ['[AC-9] z'])).toEqual(['no test block of the base is named so']);
  expect(notFound(src(test('[AC-2] b'), test('[AC-2] b')), base, ['[AC-2] b'])).toEqual([
    '2 test blocks of the base may produce the name',
  ]);
  // CT-06zzzk: a row of an .each table is found by its expanded title (below); a template title
  // with `${…}` still is not.
  const each = src('it.each([1, 2])(`[AC-2] b ${K} %s`, (n) => { expect(n).toBe(n); });');
  expect(notFound(each, each, ['[AC-2] b k 1'])[0]).toMatch(/not one string literal/);
  const plain = src('it(`[AC-2] b ${K}`, () => { expect(1).toBe(1); });');
  expect(notFound(plain, plain, ['[AC-2] b k'])[0]).toMatch(/not a static literal/);
  // Two names on one block.
  expect(notFound(base, base, ['[AC-2] b', 'x > [AC-2] b'])).toEqual([
    'found',
    'another declared name is on the same block',
  ]);
  expect(compareModifiedBlocks('it((', base, ['[AC-2] b'])).toMatchObject({ ok: false });
  expect(compareModifiedBlocks(base, 'it((', ['[AC-2] b'])).toMatchObject({ ok: false });
});

// CT-06zzzk (D10-738 A, after B2-04zx): modify_existing names the rows of an .each table by the
// titles Vitest expands them to.
const EACH_ROWS = (body: string, table = "['14', '15'] as const"): string =>
  `it.each(${table})(\n  '[AC-45] closed with %s, then succeeded',\n  async (code) => {\n    ${body}\n  },\n);`;
const ROWS_45 = [
  '[AC-45] closed with 14, then succeeded',
  '[AC-45] closed with 15, then succeeded',
];
const rowsOf = (got: ReturnType<typeof compareModifiedBlocks>): (string | boolean)[] => {
  if (!got.ok) throw new Error(got.reason);
  return got.blocks.map((b) => (b.found ? b.changed : b.reason));
};

it('[CT-06zzzk] only the callback changed and every row declared: each row found and changed, before / after the block plus the row', () => {
  const base = src(test('[AC-1] a'), EACH_ROWS('expect(code).toBeTruthy();'));
  const head = src(
    test('[AC-1] a'),
    EACH_ROWS('const audit = port();\n    expect(code).toBeTruthy();'),
  );
  const got = compareModifiedBlocks(base, head, ROWS_45);
  expect(rowsOf(got)).toEqual([true, true]);
  expect(got.ok && got.outside).toBe(null);
  const [one] = got.ok ? got.blocks : [];
  expect(one?.found === true ? one.before : '').toBe(
    `${EACH_ROWS('expect(code).toBeTruthy();')}\n// .each row 1 of 2: '14'`,
  );
  expect(one?.found === true ? one.after : '').toBe(
    `${EACH_ROWS('const audit = port();\n    expect(code).toBeTruthy();')}\n// .each row 1 of 2: '14'`,
  );
  // Unchanged: found, not changed (the caller calls the entries redundant).
  expect(rowsOf(compareModifiedBlocks(base, base, ROWS_45))).toEqual([false, false]);
});

it('[CT-06zzzk] only some rows declared while the shared callback changed: not applicable', () => {
  const base = src(EACH_ROWS('expect(code).toBeTruthy();'));
  const head = src(EACH_ROWS('expect(code).toBe(code);'));
  const got = compareModifiedBlocks(base, head, [ROWS_45[0] as string]);
  expect(rowsOf(got)).toEqual([
    'the call, title or callback every row shares changed: every row of the table must be declared (1 of 2 are)',
  ]);
  // The block is then no declared block: a difference outside the declarations.
  expect(got.ok && got.outside).toMatch(/is not declared and differs from the base/);
});

it('[CT-06zzzk] a row of the table changed, added, removed or moved: not applicable', () => {
  const base = src(EACH_ROWS('expect(code).toBeTruthy();', "['14', '15', '16']"));
  const head = (table: string) => src(EACH_ROWS('expect(code).toBe(code);', table));
  const names = (...codes: string[]) =>
    codes.map((c) => `[AC-45] closed with ${c}, then succeeded`);
  expect(rowsOf(compareModifiedBlocks(base, head("['14', '15']"), names('14', '15')))).toEqual([
    'the .each / .for table has 2 row(s) at the head, 3 at the base: rows added or removed',
    'the .each / .for table has 2 row(s) at the head, 3 at the base: rows added or removed',
  ]);
  expect(
    rowsOf(compareModifiedBlocks(base, head("['14', '15', '16', '17']"), names('14', '15', '16'))),
  ).toEqual(
    Array(3).fill(
      'the .each / .for table has 4 row(s) at the head, 3 at the base: rows added or removed',
    ),
  );
  expect(
    rowsOf(compareModifiedBlocks(base, head("['15', '14', '16']"), names('14', '15', '16'))),
  ).toEqual([
    'the row moved in the .each / .for table',
    'the row moved in the .each / .for table',
    'row 1 of the .each / .for table changed and is not declared',
  ]);
  // An undeclared row changed (the callback the base's): not applicable.
  const objects = (third: string) =>
    `[{ code: '14', n: 1 }, { code: '15', n: 2 }, { code: '16', n: ${third} }]`;
  const objBase = src(EACH_ROWS('expect(code).toBeTruthy();', objects('3')).replace('%s', '$code'));
  const objHead = src(EACH_ROWS('expect(code).toBeTruthy();', objects('4')).replace('%s', '$code'));
  expect(rowsOf(compareModifiedBlocks(objBase, objHead, names('14')))).toEqual([
    'row 3 of the .each / .for table changed and is not declared',
  ]);
  // A declared row's own data changed (the title the same): taken, changed.
  expect(rowsOf(compareModifiedBlocks(objBase, objHead, names('16')))).toEqual([true]);
});

it('[CT-06zzzk] a table that is no literal, a title that cannot be expanded, a template title: not applicable, with the reason', () => {
  const cases: [string, string, string, RegExp][] = [
    [
      'a call',
      "it.each(rows())('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 14',
      /rows cannot be expanded for certain: the table is not an array literal of literal rows/,
    ],
    [
      'a name of a row',
      "it.each([CODE, '15'])('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 15',
      /the table is not an array literal of literal rows/,
    ],
    [
      '%o',
      "it.each(['14', '15'])('[AC-45] closed with %o', async (code) => { expect(code).toBe(code); });",
      "[AC-45] closed with '14'",
      /row 1: the title cannot be expanded for certain/,
    ],
    [
      '%j',
      "it.each(['14'])('[AC-45] closed with %j', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with "14"',
      /row 1: the title cannot be expanded for certain/,
    ],
    [
      'a field of code in the title',
      "it.each([{ run: () => 1 }])('[AC-45] closed with $run', async ({ run }) => { expect(run()).toBe(1); });",
      '[AC-45] closed with x',
      /row 1: the title cannot be expanded for certain/,
    ],
    [
      'a template title',
      'it.each([1])(`[AC-45] ${K} closed with %s`, async (code) => { expect(code).toBe(code); });',
      '[AC-45] k closed with 1',
      /the title is not one string literal/,
    ],
    [
      'a modifier',
      // Split so the repository's own test-guard (no-skip-only) does not read the fixture as a skip.
      'it.' +
        "skip.each(['14'])('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 14',
      /a modifier/,
    ],
    [
      'an exported table',
      "export const ROWS = ['14'];\nit.each(ROWS)('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 14',
      /the table ROWS is exported or declared/,
    ],
    [
      'a table used twice',
      "const ROWS = ['14'];\nconst MORE = ROWS;\nit.each(ROWS)('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 14',
      /the table ROWS is not one top-level const used only by this block/,
    ],
    [
      'a table changed after its declaration',
      "const ROWS = ['14'].concat(['15']);\nit.each(ROWS)('[AC-45] closed with %s', async (code) => { expect(code).toBe(code); });",
      '[AC-45] closed with 14',
      /the table ROWS is more than an array literal/,
    ],
  ];
  for (const [name, block, title, want] of cases) {
    const file = src(block);
    expect(rowsOf(compareModifiedBlocks(file, file, [title]))[0], name).toMatch(want);
  }
});

it('[CT-06zzzk] the B2-04zx shapes: an inline `as const` table with %s and a top-level const table of object rows with $label (truncated as Vitest does)', () => {
  const guards = (body: string): string =>
    [
      'interface GuardCase {',
      '  readonly label: string;',
      '  readonly seed: (h: Harness) => Promise<void>;',
      '}',
      'const GUARDS: readonly GuardCase[] = [',
      "  { label: 'ADMIN 源 FAILED 之后联盟报成功', seed: seedAdminFailed },",
      '  {',
      "    label: 'API 源 FAILED 之后报成功而无应扣佣金（会落 WAIT_COMMISSION）',",
      "    seed: recorded({ source: 'API', status: 'FAILED' }),",
      '  },',
      '];',
      '',
      'it.each(GUARDS)(',
      "  '[AC-B1-04zza#46] $label（入账后订单）：duplicate',",
      '  async ({ seed }) => {',
      `    ${body}`,
      '  },',
      '  TIMEOUT,',
      ');',
    ].join('\n');
  const base = src(
    EACH_ROWS('const h = await harness(p.db);'),
    guards('const h = await harness(p.db);'),
  );
  const head = src(
    EACH_ROWS('const h = await harness(p.db, { audit: await auditPort() });'),
    guards('const h = await harness(p.db, { audit: await auditPort() });'),
  );
  const names = [
    ...ROWS_45,
    '[AC-B1-04zza#46] ADMIN 源 FAILED 之后联盟报成功（入账后订单）：duplicate',
    '[AC-B1-04zza#46] API 源 FAILED 之后报成功而无应扣佣金（会落 WAIT_COMMIS…（入账后订单）：duplicate',
  ];
  const got = compareModifiedBlocks(base, head, names);
  expect(rowsOf(got)).toEqual([true, true, true, true]);
  expect(got.ok && got.outside).toBe(null);
  const last = got.ok ? got.blocks[3] : undefined;
  expect(last?.found === true ? last.after : '').toMatch(
    /\n\/\/ \.each row 2 of 2: \{\n {4}label: 'API 源 FAILED 之后报成功而无应扣佣金（会落 WAIT_COMMISSION）',\n {4}seed: recorded\(\{ source: 'API', status: 'FAILED' \}\),\n {2}\}$/,
  );
  // One row of GUARDS left out: not applicable; the table itself changed: code outside the tests.
  expect(rowsOf(compareModifiedBlocks(base, head, names.slice(0, 3)))[2]).toMatch(
    /every row of the table must be declared \(1 of 2 are\)/,
  );
  const changed = head.replace('seed: seedAdminFailed', 'seed: seedOther');
  const table = compareModifiedBlocks(base, changed, names);
  expect(rowsOf(table).slice(2)).toEqual(
    Array(2).fill('the named table is declared differently at the head'),
  );
  expect(table.ok && table.outside).toMatch(/code outside the tests changed/);
});

it('[CT-06zzzk] Codex r1 S1: a named table whose initialiser goes on past the array (a line break before .concat, a comma, any operator) is not applicable; outside is said and the rows are not found', () => {
  const block = (body: string): string =>
    `it.each(ROWS)('case %s', async (code) => {\n  ${body}\n});`;
  const decls: [string, string][] = [
    ["const ROWS = ['14', '15']\n.concat(['16']);", '.'],
    ["const ROWS = ['14', '15']\n  .map((c) => c);", '.'],
    ["const ROWS = ['14', '15'] as const\n.concat(['16']);", '.'],
    ["const ROWS = ['14', '15'], MORE = 1;", ','],
    ["const ROWS = ['14', '15'] || ['16'];", '||'],
    ["const ROWS = ['14', '15']\n['16'];", '['],
    ["const ROWS = ['14', '15']\nconst OTHER = 1;", 'const'],
  ];
  for (const [decl, follows] of decls) {
    const base = src(decl, block('expect(code).toBeTruthy();'));
    const head = src(decl, block('expect(code).toBe(code);'));
    const got = compareModifiedBlocks(base, head, ['case 14', 'case 15']);
    expect(rowsOf(got)[0], decl).toBe(
      `its block at the base is an .each / .for table whose rows cannot be expanded for certain: the table ROWS is more than an array literal: \`${follows}\` follows it, not a \`;\``,
    );
    expect(got.ok && got.outside, decl).toMatch(/is not declared and differs from the base/);
  }
  // The B2-04zx shape (the array, then `;`) still applies.
  const ok = "const ROWS = ['14', '15'] as const;";
  expect(
    rowsOf(
      compareModifiedBlocks(
        src(ok, block('expect(code).toBeTruthy();')),
        src(ok, block('expect(code).toBe(code);')),
        ['case 14', 'case 15'],
      ),
    ),
  ).toEqual([true, true]);
});

it('[CT-06zzzk] Codex r1 S2: the table name inside a template interpolation (at any depth) or a string counts as a use: not applicable', () => {
  const decl = "const ROWS = ['14', '15'];";
  const block = (body: string): string =>
    `it.each(ROWS)('case %s', async (code) => {\n  ${body}\n});`;
  const extras = [
    "const note = `${ROWS.push('16')}`;",
    "const note = `a ${`b ${ROWS.push('16')}`}`;",
    'const note = `a ${[1].map(() => `${ROWS.length}`)}`;',
    "const grab = globalThis['ROWS'];",
    'eval(`ROWS.push(1)`);',
  ];
  for (const extra of extras) {
    const base = src(decl, extra, block('expect(code).toBeTruthy();'));
    const head = src(decl, extra, block('expect(code).toBe(code);'));
    expect(rowsOf(compareModifiedBlocks(base, head, ['case 14', 'case 15']))[0], extra).toMatch(
      /the table ROWS is not one top-level const used only by this block \(1 declaration\(s\), 2 occurrence\(s\), [1-9]\d* inside a template or a string\)/,
    );
  }
  // A template or a string not naming it changes nothing.
  const plain = src(decl, 'const note = `${1 + 1} ROWSX`;', block('expect(code).toBeTruthy();'));
  const plainHead = src(decl, 'const note = `${1 + 1} ROWSX`;', block('expect(code).toBe(code);'));
  expect(rowsOf(compareModifiedBlocks(plain, plainHead, ['case 14', 'case 15']))).toEqual([
    true,
    true,
  ]);
});

// CT-06zzzzi (FU-REDCHECK-IMPORTED-EACH; orchestrator rulings D10-840 (B), D10-1046 ①, after
// B2-09ze's alerting-eval/metrics.test.ts, whose `it.each(RULE_FILES)` reads
// `export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'] as const` from ./kit.ts): an
// `.each` / `.for` table named by a constant imported from a same-directory module that exports
// it directly as an array of literals (`as const` or not) is named as the same inline array.
// compareOutsideChanged takes a third, optional argument for it (ImportedModules: the repository
// path of the compared rule-test file, and the content of a repository path at the base and at
// the head); without it nothing changes. The cast keeps this file compiling against the
// two-argument signature until the implementation exports the type.
type ImportedModules = {
  file: string;
  base: (path: string) => string | null;
  head: (path: string) => string | null;
};
const compareImported = compareOutsideChanged as (
  base: string,
  head: string,
  modules?: ImportedModules,
) => ReturnType<typeof compareOutsideChanged>;
const IMP_FILE = 'test/spec/zzimp/metrics.test.ts';
const IMP_KIT = 'test/spec/zzimp/kit.ts';
const IMP_DECL = "export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'] as const;";
const impKit = (decl = IMP_DECL, extra = ''): string =>
  [
    "import { expect } from 'vitest';",
    "export const ENTRIES = ['api', 'worker', 'admin'] as const;",
    decl,
    'export type Entry = (typeof ENTRIES)[number];',
    extra,
    'export function rules(file: string): string[] {',
    '  expect(file).toMatch(/\\.yaml$/);',
    '  return [file];',
    '}',
    '',
  ].join('\n');
const IMP_IMPORT = "import { ENTRIES, RULE_FILES, rules, type Entry } from './kit.ts';";
const IMP_TITLE = '[AC-2] %s 的规则都有来源';
const IMP_NAMES = ['[AC-2] couli.yaml 的规则都有来源', '[AC-2] couli-fund.yaml 的规则都有来源'];
/** A rule-test file: a plain test, then `<chain>(<table>)(<title>, callback)`. */
const impFile = (
  table = 'RULE_FILES',
  importLine = IMP_IMPORT,
  extra = '',
  title = IMP_TITLE,
): string =>
  src(
    importLine,
    extra,
    test('[AC-1] plain', 'expect(ENTRIES).toHaveLength(3);'),
    '',
    `it.each(${table})('${title}', (file: Entry | string) => {`,
    '  expect(rules(String(file)).length).toBeGreaterThan(0);',
    '});',
  );
/** A reader of repository paths at the base and the head that records what it was asked. */
const modulesOf = (
  base: Record<string, string>,
  head: Record<string, string> = base,
  file = IMP_FILE,
): { modules: ImportedModules; reads: { base: string[]; head: string[] } } => {
  const reads = { base: [] as string[], head: [] as string[] };
  return {
    reads,
    modules: {
      file,
      base: (p) => {
        reads.base.push(p);
        return base[p] ?? null;
      },
      head: (p) => {
        reads.head.push(p);
        return head[p] ?? null;
      },
    },
  };
};
const kitOnly = (base = impKit(), head = base): ImportedModules =>
  modulesOf({ [IMP_KIT]: base }, { [IMP_KIT]: head }).modules;
/** ComparedBlock.names of the block at `at` (null too when the file is judged as a whole). */
const namesAt = (
  base: string,
  head: string,
  modules?: ImportedModules,
  at = 1,
): string[] | null | undefined => {
  const c = compareImported(base, head, modules);
  return c.whole ? null : c.blocks[at]?.names;
};
const changedNames = (
  base: string,
  head: string,
  modules?: ImportedModules,
): [boolean, string[] | null | undefined][] | string => {
  const c = compareImported(base, head, modules);
  return c.whole ? `whole: ${c.reason}` : c.blocks.map((b) => [b.changed, b.names]);
};

it('[CT-06zzzzi] compareOutsideChanged: it.each(NAME) of `export const NAME = [literals]` (with or without as const) in ./kit.ts gives exactly the names of the same inline array', () => {
  const file = impFile();
  // The inline array, as CT-06zzzd names it: the reference.
  const inline = impFile("['couli.yaml', 'couli-fund.yaml']");
  expect(namesAt(inline, inline)).toEqual(IMP_NAMES);
  // Imported from ./kit.ts, with and without `as const`.
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  const bare = impKit("export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'];");
  expect(namesAt(file, file, kitOnly(bare))).toEqual(IMP_NAMES);
  // The plain test keeps its name; nothing changed.
  expect(changedNames(file, file, kitOnly())).toEqual([
    [false, ['[AC-1] plain']],
    [false, IMP_NAMES],
  ]);
  // The outsideOnlyFiles shape: code outside the tests changed at the head, the kit the same.
  const head = file.replace(
    IMP_IMPORT,
    `${IMP_IMPORT}\nimport { string } from '../../infra/staging/kit.ts';`,
  );
  expect(changedNames(file, head, kitOnly())).toEqual([
    [false, ['[AC-1] plain']],
    [false, IMP_NAMES],
  ]);
  // Without the third argument, as before: a table by name is not certain.
  expect(namesAt(file, file)).toBeNull();
  expect(namesAt(file, head)).toBeNull();
});

it('[CT-06zzzzi] compareOutsideChanged: imported rows, object rows and other literals under test.each, it.for and a describe are named exactly as the same inline array (Vitest formatting)', () => {
  const fileWith = (table: string, chain: string, title: string, wrap: boolean): string =>
    [
      "import { describe, expect, it, test } from 'vitest';",
      "import { CASES } from './kit.ts';",
      '',
      ...(wrap ? ["describe('kit', () => {"] : []),
      `${chain}(${table})('${title}', (...args: unknown[]) => {`,
      '  expect(args.length).toBeGreaterThan(0);',
      '});',
      ...(wrap ? ['});'] : []),
      '',
    ].join('\n');
  const named = (array: string, title: string, chain = 'it.each', wrap = false) => {
    const inline = fileWith(array, chain, title, wrap);
    const imported = fileWith('CASES', chain, title, wrap);
    const kit = `export const CASES = ${array} as const;\n`;
    const want = namesAt(inline, inline, undefined, 0);
    expect(want, array).not.toBeNull();
    const got = namesAt(imported, imported, modulesOf({ [IMP_KIT]: kit }).modules, 0);
    expect(got, array).toEqual(want);
    return got;
  };
  expect(named("['a', 'b']", '[AC-3] %s', 'test.each')).toEqual(['[AC-3] a', '[AC-3] b']);
  expect(named("[['x', 1], ['y', 2]]", '[AC-4] %s=%d %# %$')).toEqual([
    '[AC-4] x=1 0 1',
    '[AC-4] y=2 1 2',
  ]);
  expect(named('[true, null, -1.5, 7, `t`]', '[AC-5] %s', 'it.for')).toEqual([
    '[AC-5] true',
    '[AC-5] null',
    '[AC-5] -1.5',
    '[AC-5] 7',
    '[AC-5] t',
  ]);
  expect(
    named(
      "[{ label: '精确', hit: true }, { label: '弱', hit: false }]",
      '[AC-6] $label：结果 $hit',
      'it.each',
      true,
    ),
  ).toEqual(['kit > [AC-6] 精确：结果 true', 'kit > [AC-6] 弱：结果 false']);
});

it('[CT-06zzzzi] compareOutsideChanged: the base reads the base kit and the head the head kit; a table that differs makes the block changed, other kit changes and layout do not', () => {
  const file = impFile();
  const grownKit = impKit(
    "export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml', 'couli-extra.yaml'] as const;",
  );
  const { modules, reads } = modulesOf({ [IMP_KIT]: impKit() }, { [IMP_KIT]: grownKit });
  // A row added to the kit's table: the block is changed, named from the head's table.
  expect(changedNames(file, file, modules)).toEqual([
    [false, ['[AC-1] plain']],
    [true, [...IMP_NAMES, '[AC-2] couli-extra.yaml 的规则都有来源']],
  ]);
  // Each side read the same-directory kit at its own revision, and nothing else.
  expect([...new Set(reads.base)]).toEqual([IMP_KIT]);
  expect([...new Set(reads.head)]).toEqual([IMP_KIT]);
  // A row removed, renamed or moved at the head: changed, named from the head's table.
  for (const [table, names] of [
    ["['couli.yaml']", IMP_NAMES.slice(0, 1)],
    [
      "['couli.yaml', 'couli-funds.yaml']",
      [IMP_NAMES[0] as string, '[AC-2] couli-funds.yaml 的规则都有来源'],
    ],
    ["['couli-fund.yaml', 'couli.yaml']", [...IMP_NAMES].reverse()],
  ] as const) {
    const head = impKit(`export const RULE_FILES = ${table} as const;`);
    expect(changedNames(file, file, kitOnly(impKit(), head)), table).toEqual([
      [false, ['[AC-1] plain']],
      [true, names],
    ]);
  }
  // The table's tokens the same (written over lines, a trailing comma), other exports and
  // helpers of the kit changed: unchanged, as before (a kit is a test-support file).
  const other = impKit(
    "export const RULE_FILES = [\n  'couli.yaml',\n  'couli-fund.yaml',\n] as const;",
    'export const EXTRA = 1;',
  ).replace("'admin'] as const", "'admin', 'cron'] as const");
  expect(changedNames(file, file, kitOnly(impKit(), other))).toEqual([
    [false, ['[AC-1] plain']],
    [false, IMP_NAMES],
  ]);
});

it('[CT-06zzzzi] not expanded: a table that is the value a function returns', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  for (const decl of [
    "export const RULE_FILES = make();\nfunction make() {\n  return ['couli.yaml', 'couli-fund.yaml'];\n}",
    "export const RULE_FILES = (() => ['couli.yaml', 'couli-fund.yaml'])();",
    "export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'].map((f) => f);",
  ]) {
    expect(namesAt(file, file, kitOnly(impKit(decl))), decl).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: a table made by a spread or a concatenation (also across a line break)', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  for (const decl of [
    "const BASE_FILES = ['couli.yaml'] as const;\nexport const RULE_FILES = [...BASE_FILES, 'couli-fund.yaml'] as const;",
    "export const RULE_FILES = [...['couli.yaml'], 'couli-fund.yaml'];",
    "const A = ['couli.yaml'];\nconst B = ['couli-fund.yaml'];\nexport const RULE_FILES = A.concat(B);",
    "export const RULE_FILES = ['couli.yaml'].concat(['couli-fund.yaml']);",
    "export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml']\n  .concat(['couli-extra.yaml']);",
  ]) {
    expect(namesAt(file, file, kitOnly(impKit(decl))), decl).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: a module outside the directory (../, ../../, a subdirectory, a package or a bare name), even when it holds the literal', () => {
  const kit = impKit();
  // Any path reads as the literal kit: only the specifier can refuse.
  const everywhere: ImportedModules = { file: IMP_FILE, base: () => kit, head: () => kit };
  const file = impFile();
  expect(namesAt(file, file, everywhere)).toEqual(IMP_NAMES);
  for (const spec of [
    '../other/kit.ts',
    '../../x.ts',
    './sub/kit.ts',
    '@couli/testing',
    'kit.ts',
  ]) {
    const other = impFile('RULE_FILES', IMP_IMPORT.replace("'./kit.ts'", `'${spec}'`));
    expect(other).not.toBe(file);
    expect(namesAt(other, other, everywhere), spec).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: a re-export (export … from, export *), an export list or an imported-then-exported name in the kit', () => {
  const file = impFile();
  const Y = 'test/spec/zzimp/y.ts';
  const y = `${IMP_DECL}\n`;
  const run = (decl: string) => {
    const kit = impKit(decl);
    return namesAt(file, file, modulesOf({ [IMP_KIT]: kit, [Y]: y }).modules);
  };
  expect(run(IMP_DECL)).toEqual(IMP_NAMES);
  for (const decl of [
    "export { RULE_FILES } from './y.ts';",
    "export * from './y.ts';",
    "const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'] as const;\nexport { RULE_FILES };",
    "import { RULE_FILES } from './y.ts';\nexport { RULE_FILES };",
  ]) {
    expect(run(decl), decl).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: a table declared with let or var', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  for (const decl of [
    "export let RULE_FILES = ['couli.yaml', 'couli-fund.yaml'];",
    "export var RULE_FILES = ['couli.yaml', 'couli-fund.yaml'];",
  ]) {
    expect(namesAt(file, file, kitOnly(impKit(decl))), decl).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: an element that is no literal (a name, a template with ${…}, a call, a hole, a deeper array, an object field named in the title that is code)', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  for (const decl of [
    "const ONE = 'couli.yaml';\nexport const RULE_FILES = [ONE, 'couli-fund.yaml'] as const;",
    "const env = 'prod';\nexport const RULE_FILES = [`couli-${env}.yaml`, 'couli-fund.yaml'] as const;",
    "export const RULE_FILES = ['couli.yaml', String('couli-fund.yaml')] as const;",
    "export const RULE_FILES = ['couli.yaml', , 'couli-fund.yaml'];",
    "export const RULE_FILES = [['couli.yaml', ['x']], ['couli-fund.yaml', ['y']]];",
  ]) {
    expect(namesAt(file, file, kitOnly(impKit(decl))), decl).toBeNull();
  }
  // Object rows: a literal field named by $label expands; the same field as code does not.
  const labelled = impFile('RULE_FILES', IMP_IMPORT, '', '[AC-2] $label 的规则都有来源');
  const objects = (label: string) =>
    impKit(
      `const L = 'b';\nexport const RULE_FILES = [{ label: 'a' }, { label: ${label} }] as const;`,
    );
  expect(namesAt(labelled, labelled, kitOnly(objects("'b'")))).toEqual([
    '[AC-2] a 的规则都有来源',
    '[AC-2] b 的规则都有来源',
  ]);
  expect(namesAt(labelled, labelled, kitOnly(objects('L')))).toBeNull();
});

it('[CT-06zzzzi] not expanded: an import under another name, a default import or a namespace import (kept to the ledger’s narrow case; the B2-09ze shape needs none)', () => {
  const file = impFile();
  const kit = impKit(IMP_DECL, "export default ['couli.yaml', 'couli-fund.yaml'];");
  expect(namesAt(file, file, kitOnly(kit))).toEqual(IMP_NAMES);
  const renamed = impFile(
    'FILES',
    "import { ENTRIES, RULE_FILES as FILES, rules, type Entry } from './kit.ts';",
  );
  expect(namesAt(renamed, renamed, kitOnly(kit))).toBeNull();
  const byDefault = impFile(
    'FILES',
    "import FILES, { ENTRIES, rules, type Entry } from './kit.ts';",
  );
  expect(namesAt(byDefault, byDefault, kitOnly(kit))).toBeNull();
  const namespace = impFile(
    'kit.RULE_FILES',
    "import * as kit from './kit.ts';\nimport { ENTRIES, rules, type Entry } from './kit.ts';",
  );
  expect(namesAt(namespace, namespace, kitOnly(kit))).toBeNull();
});

it('[CT-06zzzzi] not expanded: the imported name shadowed by a local of the same name around the block', () => {
  const shadowed = (local: string): string =>
    src(
      IMP_IMPORT,
      '',
      "describe('d', () => {",
      `  ${local}`,
      `  it.each(RULE_FILES)('${IMP_TITLE}', (file: Entry | string) => {`,
      '    expect(rules(String(file)).length).toBeGreaterThan(0);',
      '  });',
      '});',
    );
  const plain = shadowed('');
  expect(namesAt(plain, plain, kitOnly(), 0)).toEqual(IMP_NAMES.map((n) => `d > ${n}`));
  for (const local of [
    "const RULE_FILES = ['local.yaml'];",
    "const { RULE_FILES } = { RULE_FILES: ['local.yaml'] };",
  ]) {
    const file = shadowed(local);
    expect(namesAt(file, file, kitOnly(), 0), local).toBeNull();
  }
});

it('[CT-06zzzzi] not expanded: the array changed after its declaration (a push in the kit or in the rule-test file)', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  const push = "(RULE_FILES as unknown as string[]).push('couli-extra.yaml');";
  expect(namesAt(file, file, kitOnly(impKit(IMP_DECL, push)))).toBeNull();
  const pushed = impFile('RULE_FILES', IMP_IMPORT, push);
  expect(namesAt(pushed, pushed, kitOnly())).toBeNull();
});

it('[CT-06zzzzi] not expanded: the module missing, unreadable as code, or without that export (no throw); missing at the base only, the block cannot count as unchanged and certain', () => {
  const file = impFile();
  expect(namesAt(file, file, kitOnly())).toEqual(IMP_NAMES);
  // Missing on both sides, or at the head.
  expect(namesAt(file, file, modulesOf({}).modules)).toBeNull();
  expect(namesAt(file, file, modulesOf({ [IMP_KIT]: impKit() }, {}).modules)).toBeNull();
  // Not tokenizable (an unterminated string), or exporting another name: no throw, no names.
  const broken = `${impKit()}const s = 'open\n`;
  expect(() => compareImported(file, file, kitOnly(broken))).not.toThrow();
  expect(namesAt(file, file, kitOnly(broken))).toBeNull();
  const unterminated = impKit("export const RULE_FILES = ['couli.yaml', 'couli-fund.yaml'");
  expect(() => compareImported(file, file, kitOnly(unterminated))).not.toThrow();
  expect(namesAt(file, file, kitOnly(unterminated))).toBeNull();
  const other = impKit("export const RULE_FILE = ['couli.yaml', 'couli-fund.yaml'] as const;");
  expect(namesAt(file, file, kitOnly(other))).toBeNull();
  // Missing at the base only (a new kit): never an unchanged block with certain names.
  const c = compareImported(file, file, modulesOf({}, { [IMP_KIT]: impKit() }).modules);
  const block = c.whole ? undefined : c.blocks[1];
  expect(block === undefined || block.changed || block.names === null).toBe(true);
});

it('[CT-06zzzzi] compareEachRows unchanged: an imported table still refuses ② (red_exempt_rows keeps not covering a table by name; imported tables there are out of scope)', () => {
  const base = impFile();
  const head = base.replace(IMP_IMPORT, `${IMP_IMPORT}\nconst EXTRA = 1;`);
  expect(compareEachRows(base, head)).toEqual([
    null,
    { ok: false, reason: '② the base table is not an inline array of literal rows' },
  ]);
});

// CT-06zzzzr (FU-MODIFY-EXISTING-RETITLE, D10-1278 ②, after B3-16a): a modify_existing entry may
// rename its test (`retitle_to`): compareModifiedBlocks takes a fourth, optional argument, the
// head's names aligned with `names` (undefined: the same name), finds the block by the old name at
// the base and the new one at the head, and says the head's name in `headTest`. The cast keeps
// this file compiling against the three-argument signature until the implementation adds it.
const compareRetitled = compareModifiedBlocks as (
  base: string,
  head: string,
  names: readonly string[],
  headNames?: readonly (string | undefined)[],
) => ReturnType<typeof compareModifiedBlocks>;
const RT_OLD = '[AC-B3-16a#2] allowlist 行集合 = 7 个 MVP 工具';
const RT_NEW = '[AC-B3-16a#2] allowlist 行集合 = 8 个 MVP 工具';
const RT_OLD_BLOCK = test(RT_OLD, 'expect(tools).toHaveLength(7);');
const RT_NEW_BLOCK = test(RT_NEW, 'expect(tools).toHaveLength(8);');
const RT_BASE = src(test('[AC-1] a'), RT_OLD_BLOCK, test('[AC-3] c'));
const RT_HEAD = src(test('[AC-1] a'), RT_NEW_BLOCK, test('[AC-3] c'));
/** 'found' or the reason, per name. */
const retitledOf = (
  base: string,
  head: string,
  names: readonly string[],
  headNames?: readonly (string | undefined)[],
): string[] => {
  const got = compareRetitled(base, head, names, headNames);
  if (!got.ok) throw new Error(got.reason);
  return got.blocks.map((b) => (b.found ? 'found' : b.reason));
};
/** The control every refusal below is set against: the plain rename is found. */
const expectPlainRetitleFound = (): void => {
  expect(retitledOf(RT_BASE, RT_HEAD, [RT_OLD], [RT_NEW])).toEqual(['found']);
};

it('[CT-06zzzzr] compareModifiedBlocks with headNames: a renamed plain block is found by the old name at the base and the new one at the head, headTest the new name, changed, nothing outside', () => {
  expect(compareRetitled(RT_BASE, RT_HEAD, [RT_OLD], [RT_NEW])).toEqual({
    ok: true,
    blocks: [
      {
        test: RT_OLD,
        headTest: RT_NEW,
        found: true,
        before: RT_OLD_BLOCK,
        after: RT_NEW_BLOCK,
        changed: true,
      },
    ],
    outside: null,
  });
  // Only the title changed: the block changed all the same.
  const titleOnly = src(
    test('[AC-1] a'),
    test(RT_NEW, 'expect(tools).toHaveLength(7);'),
    test('[AC-3] c'),
  );
  expect(compareRetitled(RT_BASE, titleOnly, [RT_OLD], [RT_NEW])).toMatchObject({
    ok: true,
    blocks: [{ test: RT_OLD, headTest: RT_NEW, found: true, changed: true }],
    outside: null,
  });
  // Inside a describe, the full names with its title; the describe kept.
  const inDescribe = (block: string): string =>
    src(`describe('allowlist', () => {\n  ${test('[AC-1] a')}\n  ${block}\n});`);
  const nested = compareRetitled(
    inDescribe(RT_OLD_BLOCK),
    inDescribe(RT_NEW_BLOCK),
    [`allowlist > ${RT_OLD}`],
    [`allowlist > ${RT_NEW}`],
  );
  expect(nested).toMatchObject({
    ok: true,
    blocks: [
      {
        test: `allowlist > ${RT_OLD}`,
        headTest: `allowlist > ${RT_NEW}`,
        found: true,
        changed: true,
      },
    ],
    outside: null,
  });
  const [one] = nested.ok ? nested.blocks : [];
  expect(one?.found === true ? one.before : '').toContain(RT_OLD);
  expect(one?.found === true ? one.after : '').toContain(RT_NEW);
  // A rename next to a plain declared change (headNames[i] undefined: the same name).
  const both = src(test('[AC-1] a', 'expect(1).toStrictEqual(1);'), RT_NEW_BLOCK, test('[AC-3] c'));
  expect(compareRetitled(RT_BASE, both, ['[AC-1] a', RT_OLD], [undefined, RT_NEW])).toMatchObject({
    ok: true,
    blocks: [
      { test: '[AC-1] a', headTest: '[AC-1] a', found: true, changed: true },
      { test: RT_OLD, headTest: RT_NEW, found: true, changed: true },
    ],
    outside: null,
  });
});

it('[CT-06zzzzr] compareModifiedBlocks without headNames (or with undefined) behaves as before; every found block says headTest, the same name', () => {
  // No fourth argument: the renamed block is gone at the head, as before.
  const gone = [
    'the test is gone at the head (removed or renamed: a removal is not a change of a frozen test)',
  ];
  expect(retitledOf(RT_BASE, RT_HEAD, [RT_OLD])).toEqual(gone);
  expect(retitledOf(RT_BASE, RT_HEAD, [RT_OLD], [undefined])).toEqual(gone);
  expect(retitledOf(RT_BASE, RT_HEAD, [RT_OLD], [])).toEqual(gone);
  // A plain declared change: headTest is the name itself.
  const base = src(test('[AC-1] a'), test('[AC-2] b'));
  const head = src(test('[AC-1] a'), test('[AC-2] b', 'expect(2).toStrictEqual(2);'));
  expect(compareModifiedBlocks(base, head, ['[AC-2] b'])).toEqual({
    ok: true,
    blocks: [
      {
        test: '[AC-2] b',
        headTest: '[AC-2] b',
        found: true,
        before: test('[AC-2] b'),
        after: test('[AC-2] b', 'expect(2).toStrictEqual(2);'),
        changed: true,
      },
    ],
    outside: null,
  });
  expect(compareRetitled(base, head, ['[AC-2] b'], [undefined])).toEqual(
    compareModifiedBlocks(base, head, ['[AC-2] b']),
  );
  // Rows of an .each table: headTest is the row's name.
  const eachBase = src(EACH_ROWS('expect(code).toBeTruthy();'));
  const eachHead = src(EACH_ROWS('expect(code).toBe(code);'));
  expect(compareModifiedBlocks(eachBase, eachHead, ROWS_45)).toMatchObject({
    ok: true,
    blocks: ROWS_45.map((name) => ({ test: name, headTest: name, found: true, changed: true })),
    outside: null,
  });
});

it('[CT-06zzzzr] a rename whose new name is not at the head is not found', () => {
  expectPlainRetitleFound();
  // The block kept its old title (changed in place): the new name names nothing at the head.
  const kept = src(
    test('[AC-1] a'),
    test(RT_OLD, 'expect(tools).toHaveLength(8);'),
    test('[AC-3] c'),
  );
  expect(retitledOf(RT_BASE, kept, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
  // Renamed to a third name.
  const other = src(test('[AC-1] a'), test('[AC-B3-16a#2] something else'), test('[AC-3] c'));
  expect(retitledOf(RT_BASE, other, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
  // Two blocks of the new name at the head.
  const twice = src(test('[AC-1] a'), RT_NEW_BLOCK, RT_NEW_BLOCK);
  expect(retitledOf(RT_BASE, twice, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
});

it('[CT-06zzzzr] a rename whose old name is still a block at the head (not renamed, or copied) is not found', () => {
  expectPlainRetitleFound();
  // A copy: the old block kept, a new one with the new name next to it.
  const copied = src(test('[AC-1] a'), RT_OLD_BLOCK, RT_NEW_BLOCK, test('[AC-3] c'));
  expect(retitledOf(RT_BASE, copied, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
  // Another block took the old name.
  const took = src(test(RT_OLD), RT_NEW_BLOCK, test('[AC-3] c'));
  expect(retitledOf(RT_BASE, took, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
});

it('[CT-06zzzzr] a rename whose new name already is a block at the base is not found', () => {
  expectPlainRetitleFound();
  // At the base a block has the new name; at the head it is renamed away and the declared block
  // takes its name.
  const base = src(test(RT_NEW, 'expect(0).toBe(0);'), RT_OLD_BLOCK, test('[AC-3] c'));
  const head = src(test('[AC-1] moved away', 'expect(0).toBe(0);'), RT_NEW_BLOCK, test('[AC-3] c'));
  expect(retitledOf(base, head, [RT_OLD], [RT_NEW])).not.toEqual(['found']);
});

it('[CT-06zzzzr] a rename of an .each / .for row, or between a plain block and a row, is not found (plain blocks only)', () => {
  expectPlainRetitleFound();
  const table = (title: string, call = 'it.each'): string =>
    `${call}(['14', '15'] as const)('${title}', async (code) => {\n  expect(code).toBeTruthy();\n});`;
  const base = src(test('[AC-1] a'), table('[AC-45] closed with %s, then succeeded'));
  const head = src(test('[AC-1] a'), table('[AC-45] closed with %s, then paid'));
  // Each row renamed with its table (every row declared).
  expect(
    retitledOf(base, head, ROWS_45, [
      '[AC-45] closed with 14, then paid',
      '[AC-45] closed with 15, then paid',
    ]),
  ).toEqual(expect.not.arrayContaining(['found']));
  // A .for table likewise.
  const forBase = src(test('[AC-1] a'), table('[AC-45] closed with %s, then succeeded', 'it.for'));
  const forHead = src(test('[AC-1] a'), table('[AC-45] closed with %s, then paid', 'it.for'));
  expect(
    retitledOf(forBase, forHead, ROWS_45, [
      '[AC-45] closed with 14, then paid',
      '[AC-45] closed with 15, then paid',
    ]),
  ).toEqual(expect.not.arrayContaining(['found']));
  // A plain block at the base renamed to a row at the head.
  const plainBase = src(test('[AC-1] a'), test('[AC-45] closed with 14, then succeeded'));
  expect(
    retitledOf(
      plainBase,
      head,
      ['[AC-45] closed with 14, then succeeded'],
      ['[AC-45] closed with 14, then paid'],
    ),
  ).not.toEqual(['found']);
});

it('[CT-06zzzzr] a rename of an .each / .for block whose title has no placeholder is not found either (the call decides, not the title; Codex r1 S1)', () => {
  expectPlainRetitleFound();
  const noPlaceholder = (title: string, call: string, check = 'toBeGreaterThan(0)'): string =>
    `${call}([1, 2])('${title}', (n) => {\n  expect(n).${check};\n});`;
  for (const call of ['it.each', 'it.for', 'test.each']) {
    const base = src(test('[AC-1] a'), noPlaceholder('[AC-7] every row is positive', call));
    const head = src(test('[AC-1] a'), noPlaceholder('[AC-7] every row is above zero', call));
    expect(
      retitledOf(base, head, ['[AC-7] every row is positive'], ['[AC-7] every row is above zero']),
      call,
    ).not.toEqual(['found']);
    // Without a rename the same block keeps today's reading (a change in place is still declarable).
    const tightened = src(
      test('[AC-1] a'),
      noPlaceholder('[AC-7] every row is positive', call, 'toBeGreaterThan(0.5)'),
    );
    expect(retitledOf(base, tightened, ['[AC-7] every row is positive']), call).toEqual(
      retitledOf(base, tightened, ['[AC-7] every row is positive'], [undefined]),
    );
  }
});

it('[CT-06zzzzr] a rename may not move the block or change its describe: outside is said', () => {
  expectPlainRetitleFound();
  // Moved to the front.
  const moved = src(RT_NEW_BLOCK, test('[AC-1] a'), test('[AC-3] c'));
  const m = compareRetitled(RT_BASE, moved, [RT_OLD], [RT_NEW]);
  expect(m.ok).toBe(true);
  expect(m.ok ? m.outside : null).not.toBeNull();
  // Moved to the end.
  const last = src(test('[AC-1] a'), test('[AC-3] c'), RT_NEW_BLOCK);
  const l = compareRetitled(RT_BASE, last, [RT_OLD], [RT_NEW]);
  expect(l.ok ? l.outside : null).not.toBeNull();
  // The describe title changed with the test title.
  const within = (describe: string, block: string): string =>
    src(`describe('${describe}', () => {\n  ${test('[AC-1] a')}\n  ${block}\n});`);
  const kept = compareRetitled(
    within('allowlist', RT_OLD_BLOCK),
    within('allowlist', RT_NEW_BLOCK),
    [`allowlist > ${RT_OLD}`],
    [`allowlist > ${RT_NEW}`],
  );
  expect(kept).toMatchObject({ ok: true, blocks: [{ found: true }], outside: null });
  const renamed = compareRetitled(
    within('allowlist', RT_OLD_BLOCK),
    within('agent allowlist', RT_NEW_BLOCK),
    [`allowlist > ${RT_OLD}`],
    [`agent allowlist > ${RT_NEW}`],
  );
  expect(renamed.ok).toBe(true);
  expect(renamed.ok ? renamed.outside : null).not.toBeNull();
  // Moved out of its describe into another one.
  const two = (first: string, second: string): string =>
    src(
      `describe('allowlist', () => {\n  ${test('[AC-1] a')}\n  ${first}\n});`,
      `describe('other', () => {\n  ${test('[AC-3] c')}\n  ${second}\n});`,
    );
  const across = compareRetitled(
    two(RT_OLD_BLOCK, ''),
    two('', RT_NEW_BLOCK),
    [`allowlist > ${RT_OLD}`],
    [`other > ${RT_NEW}`],
  );
  expect(across.ok).toBe(true);
  expect(across.ok ? across.outside : null).not.toBeNull();
});

it('[CT-06zzzzr] two entries on one block stay refused with headNames', () => {
  expectPlainRetitleFound();
  // The same block declared twice, once by its old name renamed, once by the new name.
  const got = retitledOf(RT_BASE, RT_HEAD, [RT_OLD, RT_OLD], [RT_NEW, RT_NEW]);
  expect(got[0]).toBe('found');
  expect(got[1]).not.toBe('found');
});

// CT-06zzzzzi (D10-1662): compareSupportFile, the reading of a file under a file-level support
// entry of modify_existing (code outside the it / test blocks may change, assertions may not).
const SUP_KIT = [
  "import { expect } from 'vitest';",
  '',
  'export function token(id: string) {',
  "  return { id, purpose: 'payout' };",
  '}',
  '',
  'export function expectSummary(t: { summary?: string }) {',
  '  expect(',
  '    t.summary,',
  "  ).toBe('withdraw:100');",
  '}',
  '',
].join('\n');
const SUP_TEST = [
  "import { expect, it } from 'vitest';",
  '',
  'function input(n: number) {',
  '  return { n };',
  '}',
  '',
  "it('[AC-1] a', () => {",
  '  expect(input(1).n).toBe(1);',
  '});',
  '',
  "it('[AC-2] b', () => {",
  '  expect(input(2).n).toBe(2);',
  '});',
  '',
].join('\n');

it('[CT-06zzzzzi] ASSERTION_CALL and ASSERTION_NAME: the assertion calls and names, not words that only look alike', () => {
  for (const line of [
    'expect(x)',
    'expect (x)',
    'expectTypeOf(x)',
    'assert(x)',
    'assert . equal (x, 1)',
    'expect.soft(x)',
    'x.toBe(1)',
    'x . toHaveBeenCalledWith (1)',
    'void x.rejects',
    'void x . resolves',
  ]) {
    expect(ASSERTION_CALL.test(line), line).toBe(true);
  }
  for (const line of [
    'const expected = 1;',
    'const asserted = toTotal(expected);',
    'x.total(1)',
    'x.rejectsCount',
    'const at = new Date(0).toISOString();',
    'const s = n.toString(16);',
  ]) {
    expect(ASSERTION_CALL.test(line), line).toBe(false);
    expect(ASSERTION_NAME.test(line), line).toBe(false);
  }
  expect(ASSERTION_NAME.test('const expect = (v: unknown) => v;')).toBe(true);
  expect(ASSERTION_NAME.test("import assert from 'node:assert';")).toBe(true);
});

it('[CT-06zzzzzi] compareSupportFile: tokens inserted outside the blocks pass; a removed or changed token is named by its base line, with the assertion wording on an assertion line (round 3, D10-1689)', () => {
  const plain = SUP_KIT.replace(
    "  return { id, purpose: 'payout' };",
    "  return { id, purpose: 'payout', summary: 'withdraw:100' };",
  );
  expect(compareSupportFile(SUP_KIT, plain)).toEqual({
    ok: true,
    changed: true,
    blocks: [],
    assertions: [],
    tokens: [],
  });
  expect(compareSupportFile(SUP_KIT, SUP_KIT)).toEqual({
    ok: true,
    changed: false,
    blocks: [],
    assertions: [],
    tokens: [],
  });
  // An argument of a multi-line assertion on a line of its own counts as an assertion line.
  const arg = SUP_KIT.replace('    t.summary,', '    t.purpose,');
  const r = compareSupportFile(SUP_KIT, arg);
  expect(r).toMatchObject({ ok: true, blocks: [] });
  expect(r.ok && r.assertions).toEqual([{ side: 'base', line: 9, text: '    t.summary,' }]);
  expect(r.ok && r.tokens).toEqual([
    {
      side: 'base',
      line: 9,
      reason: '`summary` removed or changed (the base tokens must stay, in order)',
    },
  ]);
  expect(supportLinesText(r.ok ? r.assertions : [])).toBe('base line 9: `t.summary,`');
  expect(supportTokensText(r.ok ? r.tokens : [])).toBe(
    'base line 9: `summary` removed or changed (the base tokens must stay, in order)',
  );
  // A local expect that shadows Vitest's: the import line is gone.
  const shadow = SUP_KIT.replace(
    "import { expect } from 'vitest';",
    'const expect = (v: unknown) => ({ toBe: () => v });',
  );
  const s = compareSupportFile(SUP_KIT, shadow);
  expect(s.ok && s.assertions.map((l) => `${l.side}:${l.line}`)).toEqual(['base:1']);
  expect(s.ok && s.tokens.map((l) => `${l.side}:${l.line}`)).toEqual(['base:1']);
  // A comment holding "expect(" changed: no token changed.
  const comment = SUP_KIT.replace(
    'export function token(',
    '// expect(x) elsewhere\nexport function token(',
  );
  expect(compareSupportFile(SUP_KIT, comment)).toMatchObject({ assertions: [], tokens: [] });
});

it('[CT-06zzzzzi] compareSupportFile: a block changed without a block entry, added, or moved under a branch or into a function is named; a declared block may change', () => {
  const helper = SUP_TEST.replace('  return { n };', "  return { n, summary: 'withdraw:100' };");
  expect(compareSupportFile(SUP_TEST, helper)).toMatchObject({
    ok: true,
    blocks: [],
    assertions: [],
    tokens: [],
  });
  const changed = helper.replace('toBe(2);', 'toBe(3);');
  const undeclared = compareSupportFile(SUP_TEST, changed);
  expect(undeclared.ok && undeclared.blocks).toEqual([
    'test block 2 ("[AC-2] b") is not declared and differs from the base (a file-level support entry never covers a changed block: declare it with a block entry)',
  ]);
  expect(compareSupportFile(SUP_TEST, changed, ['[AC-2] b'])).toMatchObject({
    ok: true,
    blocks: [],
    assertions: [],
  });
  const added = `${SUP_TEST}it('[AC-3] c', () => {});\n`;
  const a = compareSupportFile(SUP_TEST, added);
  expect(a.ok && a.blocks[0]).toMatch(/at the base 2: a test was added or removed/);
  const branch = SUP_TEST.replace("it('[AC-1] a'", "if (process.env['X']) it('[AC-1] a'");
  const b = compareSupportFile(SUP_TEST, branch);
  expect(b.ok && b.blocks[0]).toMatch(/^test block 1 \("\[AC-1\] a"\) moved/);
  const wrapped = SUP_TEST.replace("it('[AC-1] a'", "function later() {\nit('[AC-1] a'").replace(
    'toBe(1);\n});',
    'toBe(1);\n});\n}',
  );
  const w = compareSupportFile(SUP_TEST, wrapped);
  expect(w.ok && w.blocks[0]).toMatch(/^test block 1 \("\[AC-1\] a"\) moved/);
  // An assertion line inside a block is the block's (its entry judges it), not the file's.
  expect(compareSupportFile(SUP_TEST, changed, ['[AC-2] b'])).toMatchObject({ assertions: [] });
  expect(compareSupportFile('const x = (', SUP_TEST)).toMatchObject({ ok: false });
});

// CT-06zzzzzi / D10-1662 round 2 (review-claude-1 S1-2): a call of an assertion helper — an
// identifier starting with `expect` or `assert`, called — counts as an assertion line; names that
// are not called do not.
it('[CT-06zzzzzi] ASSERTION_HELPER_CALL: expect… / assert… helpers called, on their own or as members; not the same names uncalled', () => {
  for (const line of [
    "expectMentions(rows[0]!, { ids: ['a'] });",
    'await assertTable(db);',
    "await helpers.expectSchema('200', body);",
    'helpers.assertNoRows (db);',
    'obj?.expectX?.(1);',
    'expectRows<Row>(rows);',
    'assertOnlyReads();',
    'export function expectSummary(t: Token) {',
  ]) {
    expect(ASSERTION_HELPER_CALL.test(line), line).toBe(true);
  }
  for (const line of [
    'const expected = [1n, 2n];',
    "expectedRows.push({ id: 'a' });",
    'const asserted = rows.length;',
    'return { expectedRows, asserted };',
    'const total = toTotal(expected[0]);',
    'unexpected(1);',
    'reassert(1);',
  ]) {
    expect(ASSERTION_HELPER_CALL.test(line), line).toBe(false);
  }
});

it('[CT-06zzzzzi] compareSupportFile round 2 / 3: an assertion helper call removed or changed (an argument on a line of its own too) is named as an assertion line, one added as an inserted assertion call; an uncalled expected… name changed is a changed token', () => {
  const kit = [
    'export function check(rows: Row[], db: Db) {',
    '  const expected = [1n, 2n];',
    '  expectMentions(rows[0]!, {',
    "    ids: ['a'],",
    '  });',
    '  assertOnlyReads();',
    '  return expected;',
    '}',
    '',
  ].join('\n');
  const removed = compareSupportFile(kit, kit.replace('  assertOnlyReads();\n', ''));
  expect(removed.ok && removed.assertions).toEqual([
    { side: 'base', line: 6, text: '  assertOnlyReads();' },
  ]);
  const arg = compareSupportFile(kit, kit.replace("    ids: ['a'],", "    ids: ['b'],"));
  expect(arg.ok && arg.assertions.map((l) => `${l.side}:${l.line}`)).toEqual(['base:4']);
  const added = compareSupportFile(
    kit,
    kit.replace('  return expected;', '  await helpers.assertNoRows(db);\n  return expected;'),
  );
  expect(added.ok && added.assertions).toEqual([]);
  // Round 3 (D10-1689): only the base side is listed; the inserted helper call is a token problem.
  expect(added.ok && added.tokens.map((p) => `${p.side}:${p.line} ${p.reason}`)).toContain(
    'head:7 an assertion call inserted (`assertNoRows`)',
  );
  const plain = compareSupportFile(kit, kit.replace('[1n, 2n]', '[1n, 3n]'));
  expect(plain).toMatchObject({ ok: true, changed: true, blocks: [], assertions: [] });
  expect(plain.ok && plain.tokens.map((p) => `${p.side}:${p.line}`)).toEqual(['base:2']);
});

// CT-06zzzzzj (scan-1888 W-1): the alignment of a file under a support entry repairs a cluster of
// inserted tokens whose brackets do not nest by sliding the kept tokens between its runs.
/** Head tokens of space-separated texts (brackets and punctuation as punct, the rest as id). */
const toks = (text: string): { kind: string; text: string }[] =>
  text.split(' ').map((t) => ({ kind: /^[\w$]/.test(t) ? 'id' : 'punct', text: t }));

it('[CT-06zzzzzj] nestAlignment: a property appended before `},` aligned with the inner `}` / `,` slides to the outer ones; `body)` gaining `, f(body)` aligned from the end slides back; a nesting alignment stays', () => {
  // Base `N } ,`; head `N , k : f ( { a : b } ) , } ,`, aligned from the start.
  const w1 = toks('N , k : f ( { a : b } ) , } ,');
  const first = Int32Array.from([0, -1, -1, -1, -1, -1, -1, -1, -1, -1, 1, -1, 2, -1, -1]);
  expect(bracketsNest(w1, first)).toBe(false);
  const right = slideAlignment(w1, first, 1);
  expect([...right]).toEqual([0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, 1, 2]);
  expect(bracketsNest(w1, right)).toBe(true);
  expect([...nestAlignment(w1, first)]).toEqual([...right]);
  // Base `body )`; head `body , f ( body ) )`, aligned from the end: the inner body is kept.
  const arg = toks('body , f ( body ) )');
  const fromEnd = Int32Array.from([-1, -1, -1, -1, 0, -1, 1]);
  expect([...nestAlignment(arg, fromEnd)]).toEqual([0, -1, -1, -1, -1, -1, 1]);
  // An insertion that nests is left alone, and so is the rest of the file around a repair.
  const fine = Int32Array.from([0, -1, -1, -1, -1, -1, 1]);
  expect([...nestAlignment(arg, fine)]).toEqual([...fine]);
  // Base `x ( y ) ; N } ,`: the kept `x ( y ) ;` before the cluster stays where it is.
  const two = toks('x ( y ) ; N , k : f ( { a : b } ) , } ,');
  const gap = Array.from({ length: 9 }, () => -1);
  const m = Int32Array.from([0, 1, 2, 3, 4, 5, ...gap, 6, -1, 7, -1, -1]);
  expect([...nestAlignment(two, m)]).toEqual([0, 1, 2, 3, 4, 5, ...gap, -1, -1, -1, 6, 7]);
});

it('[CT-06zzzzzj] compareSupportFile: an object literal property appended before a method, re-wrapped with trailing commas (scan-1888 W-1), passes; wrapping existing code in a call stays refused', () => {
  const base = [
    'export function fixture() {',
    '  return {',
    '    client,',
    '    command: { appId, userId: uid, alipayLogonId: LOGIN, payeeName: NAME },',
    "    async get(mode = 'app') {",
    '      return mode;',
    '    },',
    '  };',
    '}',
    '',
  ].join('\n');
  const head = base.replace(
    '    command: { appId, userId: uid, alipayLogonId: LOGIN, payeeName: NAME },',
    [
      '    command: {',
      '      appId,',
      '      userId: uid,',
      '      alipayLogonId: LOGIN,',
      '      payeeName: NAME,',
      '      stepUpSummary: payoutSummary(kit.crypto, { alipayLogonId: LOGIN }),',
      '    },',
    ].join('\n'),
  );
  expect(compareSupportFile(base, head)).toMatchObject({ ok: true, tokens: [] });
  const wrapped = compareSupportFile(
    base,
    base.replace('      return mode;', '      return later(mode);'),
  );
  expect(wrapped.ok && wrapped.tokens.map((p) => `${p.side}:${p.line}`)).toContain('head:6');
});

// CT-06zzzzzr (D10-2125 (B)): compareModifiedBlocks with `modules` expands an `.each` table that
// is one name imported from a same-directory kit exporting `export const NAME = [ literals ]`,
// each side from its own kit; without `modules`, or for anything else, it cannot be expanded.
it('[CT-06zzzzzr] compareModifiedBlocks reads a same-directory kit table only with modules, the base from the base kit, the head from the head kit', () => {
  const FILE = 'test/spec/unit/zzkit/sms.test.ts';
  const KIT = 'test/spec/unit/zzkit/kit.ts';
  const ROWS = ['[AC-K#1] a needs a phone', '[AC-K#1] b needs a phone'];
  const file = (body: string, spec = './kit.ts'): string =>
    [
      "import { expect, it } from 'vitest';",
      `import { ACTIONS } from '${spec}';`,
      '',
      "it.each(ACTIONS)('[AC-K#1] %s needs a phone', (action) => {",
      `  ${body}`,
      '});',
      '',
    ].join('\n');
  const before = file('expect(action).toBeTruthy();');
  const after = file("expect(`${action}!`).toContain('!');");
  const kit = (decl: string): string => `${decl}\nexport const other = 1;\n`;
  const modules = (b: Record<string, string>, h: Record<string, string> = b) => ({
    file: FILE,
    base: (p: string) => b[p] ?? null,
    head: (p: string) => h[p] ?? null,
  });
  const ok = (m: ReturnType<typeof modules> | undefined, a = after, s = before) => {
    const c = compareModifiedBlocks(s, a, ROWS, undefined, m);
    return c.ok && c.outside === null && c.blocks.every((b) => b.found && b.changed);
  };
  const reasons = (m: ReturnType<typeof modules> | undefined, a = after, s = before): string[] => {
    const c = compareModifiedBlocks(s, a, ROWS, undefined, m);
    return c.ok ? c.blocks.map((b) => (b.found ? '' : b.reason)) : [c.reason];
  };
  const AS_CONST = "export const ACTIONS = ['a', 'b'] as const;";
  for (const decl of [AS_CONST, "export const ACTIONS = ['a', 'b'];"]) {
    expect(ok(modules({ [KIT]: kit(decl) })), decl).toBe(true);
    const c = compareModifiedBlocks(before, after, ROWS, undefined, modules({ [KIT]: kit(decl) }));
    expect(c.ok && c.blocks.map((b) => (b.found ? b.after.split('\n').at(-1) : ''))).toEqual([
      "// .each row 1 of 2: 'a'",
      "// .each row 2 of 2: 'b'",
    ]);
  }
  // Without modules: as before, cannot be expanded for certain.
  for (const r of reasons(undefined)) expect(r).toMatch(/cannot be expanded for certain/);
  // The base has no kit; another directory; a let; a re-export; a call; a name row.
  const refused: [string, ReturnType<typeof modules>, string?][] = [
    ['no kit at the base', modules({}, { [KIT]: kit(AS_CONST) })],
    [
      'another directory',
      modules({ 'test/spec/unit/other/kit.ts': kit(AS_CONST) }),
      '../other/kit.ts',
    ],
    ['a let', modules({ [KIT]: kit("export let ACTIONS = ['a', 'b'];") })],
    [
      'a re-export',
      modules({
        [KIT]: kit("export { ACTIONS } from './actions.ts';"),
        'test/spec/unit/zzkit/actions.ts': AS_CONST,
      }),
    ],
    ['a call', modules({ [KIT]: kit('export const ACTIONS = make();') })],
    ['a name row', modules({ [KIT]: kit("const A = 'a';\nexport const ACTIONS = [A, 'b'];") })],
  ];
  for (const [name, m, spec] of refused) {
    const s = spec === undefined ? before : file('expect(action).toBeTruthy();', spec);
    const a = spec === undefined ? after : file("expect(`${action}!`).toContain('!');", spec);
    const got = reasons(m, a, s);
    expect(got.length, name).toBeGreaterThan(0);
    for (const r of got) expect(r, name).toMatch(/cannot be expanded for certain/);
  }
  // A row added to the head's kit: the table is not the base's row by row.
  expect(
    reasons(
      modules(
        { [KIT]: kit(AS_CONST) },
        { [KIT]: kit("export const ACTIONS = ['a', 'b', 'c'] as const;") },
      ),
    ),
  ).toEqual(
    ROWS.map(
      () => 'the .each / .for table has 3 row(s) at the head, 2 at the base: rows added or removed',
    ),
  );
});

// CT-06zzzzzr r2 (B1-02zzzb's concurrency.int.test.ts): a changed `.each([…] as const)` block has
// no ComparedBlock.names (unchanged reading); compareOutsideChanged adds inlineEach, the names
// modify_existing expands for an inline table of literal rows, and nothing for a table by name.
it('[CT-06zzzzzr] compareOutsideChanged: inlineEach names an inline .each table with `as const`, names stays null; a table by name or a %o title has none', () => {
  const src = (body: string, extra: string): string =>
    [
      "import { expect, it } from 'vitest';",
      extra,
      "const MODES = ['x', 'y'] as const;",
      '',
      "it.each(['limit', 'same-account'] as const)(",
      "  '[AC-R2#30] mode %s',",
      '  async (mode) => {',
      `    ${body}`,
      '  },',
      '  20_000,',
      ');',
      '',
      "it.each(MODES)('[AC-R2#31] named %s', (mode) => {",
      `    ${body}`,
      '});',
      '',
      "it.each(['a'] as const)('[AC-R2#32] obj %o', (mode) => {",
      `    ${body}`,
      '});',
      '',
    ].join('\n');
  const base = src('expect(mode).toBeTruthy();', '');
  const head = src('expect(bound(mode)).toBeTruthy();', "import { bound } from './bound.ts';");
  const c = compareOutsideChanged(base, head);
  if (c.whole) throw new Error(c.reason);
  expect(c.blocks.map((b) => [b.changed, b.names, b.inlineEach])).toEqual([
    [true, null, ['[AC-R2#30] mode limit', '[AC-R2#30] mode same-account']],
    [true, null, null],
    [true, null, null],
  ]);
});

// CT-06zzzzzt (D10-2148; spec-test r1 S2): a kit table's top-level type annotation is skipped as
// tokens — an `=`, `>` or `[` in a string literal of the annotation or in a comment inside it does
// not end it; the expansion is the same, row by row, as the same table without the annotation.
it('[CT-06zzzzzt] exportedTable: an annotation holding strings and a comment with = > [ is skipped; let stays refused', () => {
  const ruleFile = (head: boolean): string =>
    [
      "import { expect, it } from 'vitest';",
      "import { ROWS, send } from './kit.ts';",
      '',
      "it.each(ROWS)('[AC-Z#1] %s sends', (row) => {",
      `  expect(send(row${head ? ", 'x'" : ''})).toBe(row);`,
      '});',
      '',
    ].join('\n');
  const names = ['[AC-Z#1] a=b sends', '[AC-Z#1] > sends'];
  const run = (decl: string): unknown => {
    const kitText = [
      decl,
      'export function send(a: string, b?: string) { return b ?? a; }',
      '',
    ].join('\n');
    const tree: Record<string, string> = { 'test/spec/z/kit.ts': kitText };
    return compareModifiedBlocks(ruleFile(false), ruleFile(true), names, undefined, {
      file: 'test/spec/z/a.test.ts',
      base: (p) => tree[p] ?? null,
      head: (p) => tree[p] ?? null,
    });
  };
  const bare = run("export const ROWS = ['a=b', '>'] as const;");
  expect(bare).toMatchObject({ ok: true, blocks: [{ found: true }, { found: true }] });
  const annotated = [
    "export const ROWS: ReadonlyArray<'a=b' | '>' | '[' /* = ] > [ */ | \"x = [\"> = ['a=b', '>'] as const;",
    "export const ROWS: Foo<'=', /* > = */ Array<'>' | ']'>>= ['a=b', '>'] as const;",
    "export const ROWS: Record<string, (x: `a=${string}>`) => string>[] = ['a=b', '>'] as const;",
  ];
  for (const decl of annotated) expect(run(decl), decl).toEqual(bare);
  // The control: the same annotation on a `let` is still refused.
  expect(JSON.stringify(run("export let ROWS: Array<'=' | '['> = ['a=b', '>'];"))).toMatch(
    /cannot be expanded for certain/,
  );
});

// CT-06zzzzzu (D10-2150): a kit table is read as compareEachRows reads an inline table (BigInt, a
// negative BigInt, a literal followed by `as const`); number and BigInt literals take `_`
// separators where the language allows them, valued without the `_`, their row texts as written.
const U_DIR = 'test/spec/zu';
const uRuleFile = (head: boolean, inline?: readonly string[]): string =>
  [
    "import { expect, it } from 'vitest';",
    inline === undefined
      ? "import { ROWS, send } from './kit.ts';"
      : "import { send } from './kit.ts';",
    '',
    `it.each(${inline === undefined ? 'ROWS' : `[${inline.join(', ')}]`})('[AC-U#1] %s pays %s', (label, amount) => {`,
    `  expect(send(label${head ? ", 'x'" : ''})).toBe(label);`,
    '  expect(amount).toBeDefined();',
    '});',
    '',
  ].join('\n');
const uKit = (rows: readonly string[]): Record<string, string> => ({
  [`${U_DIR}/kit.ts`]: [
    `export const ROWS = [${rows.join(', ')}];`,
    'export function send(a: string, b?: string) { return b ?? a; }',
    '',
  ].join('\n'),
});
const uModules = (base: Record<string, string>, head = base) => ({
  file: `${U_DIR}/a.test.ts`,
  base: (p: string) => base[p] ?? null,
  head: (p: string) => head[p] ?? null,
});
/** Per declared name: the row tag on both sides when found, else the reason. */
const uOutcome = (r: ReturnType<typeof compareModifiedBlocks>): unknown => {
  if (!r.ok) return r.reason;
  return r.blocks.map((b) =>
    b.found
      ? [
          b.test,
          b.changed,
          b.before.slice(b.before.lastIndexOf('\n// .each row ')),
          b.after.slice(b.after.lastIndexOf('\n// .each row ')),
        ]
      : [b.test, b.reason],
  );
};
/** The name and `changed` (or the reason) of each outcome. */
const uFound = (r: unknown): unknown =>
  Array.isArray(r) ? (r as unknown[][]).map((x) => x.slice(0, 2)) : r;
const uKitRun = (rows: readonly string[], names: readonly string[]): unknown =>
  uOutcome(
    compareModifiedBlocks(
      uRuleFile(false),
      uRuleFile(true),
      names,
      undefined,
      uModules(uKit(rows)),
    ),
  );
const uInlineRun = (rows: readonly string[], names: readonly string[]): unknown =>
  uOutcome(
    compareModifiedBlocks(
      uRuleFile(false, rows),
      uRuleFile(true, rows),
      names,
      undefined,
      uModules(uKit([])),
    ),
  );

it('[CT-06zzzzzu] a kit row whose items carry `as const` each (990n as const) expands as the same table inline', () => {
  const rows = ["['raise', 990n as const, 1234n]", "['flat', 7 as const, 'x' as const]"];
  const names = ['[AC-U#1] raise pays 990n', '[AC-U#1] flat pays 7'];
  const kit = uKitRun(rows, names);
  expect(kit).toEqual(uInlineRun(rows, names));
  expect(kit).toEqual([
    [names[0], true, `\n// .each row 1 of 2: ${rows[0]}`, `\n// .each row 1 of 2: ${rows[0]}`],
    [names[1], true, `\n// .each row 2 of 2: ${rows[1]}`, `\n// .each row 2 of 2: ${rows[1]}`],
  ]);
});

it('[CT-06zzzzzu] a separated BigInt above 2^53 (9_007_199_254_740_993n) is valued by BigInt, not through Number', () => {
  const rows = ["['big', 9_007_199_254_740_993n]"];
  const exact = ['[AC-U#1] big pays 9007199254740993n'];
  const kit = uKitRun(rows, exact);
  expect(kit).toEqual(uInlineRun(rows, exact));
  expect(uFound(kit)).toEqual([[exact[0], true]]);
  // The value Number would give (…992) is not a name of the table.
  const rounded = uKitRun(rows, ['[AC-U#1] big pays 9007199254740992n']);
  expect(JSON.stringify(rounded)).toMatch(
    /no row of the \.each \/ \.for table at the base expands/,
  );
  expect(uFound(rounded)).not.toEqual([['[AC-U#1] big pays 9007199254740992n', true]]);
});

it('[CT-06zzzzzu] a kit table with negative and separated BigInt expands as the same table inline', () => {
  const rows = [
    "['a', -1234n]",
    "['b', 0n]",
    "['c', 123_456n]",
    "['d', -2_000_000n]",
    "['e', 1_000.5]",
  ];
  const names = [
    '[AC-U#1] a pays -1234n',
    '[AC-U#1] b pays 0n',
    '[AC-U#1] c pays 123456n',
    '[AC-U#1] d pays -2000000n',
    '[AC-U#1] e pays 1000.5',
  ];
  const kit = uKitRun(rows, names);
  expect(kit).toEqual(uInlineRun(rows, names));
  expect((kit as unknown[][]).map((x) => x[1])).toEqual([true, true, true, true, true]);
  expect((kit as string[][])[2]?.[2]).toBe("\n// .each row 3 of 5: ['c', 123_456n]");
});

it('[CT-06zzzzzu] 1_000 has the value of 1000 (same name) but another row text (a changed row)', () => {
  const names = ['[AC-U#1] n pays 1000'];
  const plain = ["['n', 1000]"];
  const sep = ["['n', 1_000]"];
  expect(uFound(uKitRun(sep, names))).toEqual([[names[0], true]]);
  expect(uFound(uInlineRun(sep, names))).toEqual([[names[0], true]]);
  // Callbacks unchanged, only the row rewritten with `_`: the declared row is changed.
  const r = compareModifiedBlocks(
    uRuleFile(false, plain),
    uRuleFile(false, sep),
    names,
    undefined,
    uModules(uKit([])),
  );
  expect(uOutcome(r)).toEqual([
    [names[0], true, "\n// .each row 1 of 1: ['n', 1000]", "\n// .each row 1 of 1: ['n', 1_000]"],
  ]);
});

it('[CT-06zzzzzu] a misplaced separator (1__0, 0_1 after a leading 0) still is no literal', () => {
  for (const bad of ['1__0', '0_1', '1_n']) {
    const rows = ["['ok', 1n]", `['bad', ${bad}]`];
    const kit = JSON.stringify(uKitRun(rows, ['[AC-U#1] ok pays 1n']));
    expect(kit, bad).toMatch(/not literal/);
    expect(kit, bad).toMatch(/cannot be expanded for certain/);
    expect(JSON.stringify(uInlineRun(rows, ['[AC-U#1] ok pays 1n'])), bad).toMatch(
      /cannot be expanded for certain/,
    );
  }
});

// CT-06zzzzzv (D10-2152 / D10-2163): rows of a top-level for…of table over an inline array literal.
// The risk-state shape (B1-02zzzc's http.int.test.ts [AC-B1-03h#17]): 6 rows, the first with
// `path: SEARCH` from the kit, one path made with randomUUID(), the step-up row's body.action
// withdraw → phone_change, the title holding `${JSON.stringify(route.body)}`.
const RS_ROWS = [
  "{ method: 'GET', path: SEARCH, body: undefined }",
  "{ method: 'GET', path: '/v1/orders', body: {} }",
  "{ method: 'POST', path: '/v1/consents', body: { type: 'privacy', accepted: false } }",
  "{ method: 'POST', path: `/v1/links/${randomUUID()}/open`, body: {} }",
  "{ method: 'POST', path: '/v1/auth/step-up', body: { action: 'withdraw', code: '123456' } }",
  "{ method: 'DELETE', path: '/v1/me/sessions', body: {} }",
];
const RS_HEAD_ROWS = RS_ROWS.map((r) => r.replace("'withdraw'", "'phone_change'"));
const RS_TITLE =
  '[AC-B1-03h#17] banned ${route.method} ${route.path} ${JSON.stringify(route.body)} 10006';
const rsName = (method: string, path: string, body: unknown): string =>
  `[AC-B1-03h#17] banned ${method} ${path} ${JSON.stringify(body) ?? 'undefined'} 10006`;
const RS_STEP_BASE = rsName('POST', '/v1/auth/step-up', { action: 'withdraw', code: '123456' });
const RS_STEP_HEAD = rsName('POST', '/v1/auth/step-up', { action: 'phone_change', code: '123456' });
/** The rule-test file: a plain test, the loop (`loop` its head), a new test when `added`. */
function rsFile(
  rows: readonly string[],
  o: { loop?: string; imports?: string; added?: boolean } = {},
): string {
  return [
    "import { randomUUID } from 'node:crypto';",
    "import { expect, it } from 'vitest';",
    `import { ${o.imports ?? 'SEARCH, send'} } from './kit.ts';`,
    '',
    "it('[AC-B1-03h#16] a whitelisted search passes', async () => {",
    "  expect(await send('GET', SEARCH, undefined)).toBe(200);",
    '});',
    '',
    ...(o.loop === undefined
      ? ['for (const route of [', ...rows.map((r) => `  ${r},`), ']) {']
      : [o.loop]),
    `  it(\`${RS_TITLE}\`, async () => {`,
    '    expect(await send(route.method, route.path, route.body)).toBe(10006);',
    '  });',
    '}',
    '',
    ...(o.added === true
      ? [
          "it('[AC-B1-03h#18] a banned user cannot step up for a phone change', async () => {",
          "  expect(await send('POST', '/v1/auth/step-up', { action: 'phone_change' })).toBe(10006);",
          '});',
          '',
        ]
      : []),
  ].join('\n');
}

it('[CT-06zzzzzv] the risk-state shape: only the step-up row changed, its full name after the change told from the row; the others unchanged (SEARCH and randomUUID() rows included)', () => {
  const rows = forOfRows(rsFile(RS_ROWS), rsFile(RS_HEAD_ROWS));
  expect(rows).not.toBeNull();
  const loop = rows?.loops[0];
  expect(rows?.loops).toHaveLength(1);
  expect(loop?.rows.map((r) => r.changed)).toEqual([false, false, false, false, true, false]);
  expect(loop?.rows[4]?.segments.join('')).toBe(RS_STEP_HEAD);
  // The SEARCH and randomUUID() rows: their names are not told from the rows.
  expect(loop?.rows[0]?.segments).toContain(null);
  expect(loop?.rows[3]?.segments).toContain(null);
  // Compared by rows: the loop block carries them, the other blocks are the base's.
  const c = compareTestFileRows(rsFile(RS_ROWS), rsFile(RS_HEAD_ROWS, { added: true }));
  expect(c.whole).toBe(false);
  const blocks = c.whole ? [] : c.blocks;
  expect(blocks.map((b) => b.changed)).toEqual([false, true, true]);
  expect(blocks[1]?.forOf?.map((r) => r.changed)).toEqual([
    false,
    false,
    false,
    false,
    true,
    false,
  ]);
  // Without the rows the same file is judged as a whole, as before.
  expect(compareTestFile(rsFile(RS_ROWS), rsFile(RS_HEAD_ROWS)).whole).toBe(true);
});

it('[CT-06zzzzzv] the risk-state shape: compareModifiedBlocks finds the step-up row by its full name after the change (row text withdraw → phone_change, nothing else differs); by the base name it is not found', () => {
  const base = rsFile(RS_ROWS);
  const head = rsFile(RS_HEAD_ROWS);
  const r = compareModifiedBlocks(base, head, [RS_STEP_HEAD]);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.outside).toBeNull();
  const b = r.blocks[0];
  expect(b?.found).toBe(true);
  if (b?.found !== true) return;
  expect(b.changed).toBe(true);
  expect(b.before.endsWith(`\n// for…of row 5 of 6: ${RS_ROWS[4] ?? ''}`)).toBe(true);
  expect(b.after.endsWith(`\n// for…of row 5 of 6: ${RS_HEAD_ROWS[4] ?? ''}`)).toBe(true);
  const byBase = compareModifiedBlocks(base, head, [RS_STEP_BASE]);
  expect(byBase.ok && byBase.blocks[0]?.found).toBe(false);
  // Nothing declared: the changed row is a difference besides.
  const none = compareModifiedBlocks(base, head, []);
  expect(none.ok && none.outside).toMatch(/row 5 of the for…of table .* not declared/);
});

it('[CT-06zzzzzv] spec-test r2 S2 ①: the table imported from the same-directory kit at the head (the kit itself unchanged, only the import form) is no inline literal: not compared by rows', () => {
  const base = rsFile(RS_ROWS);
  const head = rsFile([], {
    loop: 'for (const route of ROUTES) {',
    imports: 'ROUTES, SEARCH, send',
  });
  expect(forOfRows(base, head)).toBeNull();
  expect(compareTestFileRows(base, head).whole).toBe(true);
  // The same kit form on both sides: no inline table at all.
  expect(forOfRows(head, head)).toBeNull();
});

it('[CT-06zzzzzv] spec-test r2 S2 ②: for…in with a title of field interpolations (`${route.path}`, not `${k}`) is not compared by rows because of `in` (the same text with `of` is)', () => {
  const forIn = (rows: readonly string[]): string =>
    rsFile(rows).replace('for (const route of [', 'for (const route in [');
  expect(forIn(RS_ROWS)).toContain('for (const route in [');
  expect(forOfRows(forIn(RS_ROWS), forIn(RS_HEAD_ROWS))).toBeNull();
  expect(compareTestFileRows(forIn(RS_ROWS), forIn(RS_HEAD_ROWS)).whole).toBe(true);
  // With `of` the same rows and title are compared by rows: the title is told from the row.
  const of = forOfRows(rsFile(RS_ROWS), rsFile(RS_HEAD_ROWS));
  expect(of?.loops[0]?.rows[4]?.segments.join('')).toBe(RS_STEP_HEAD);
});

it('[CT-06zzzzzv] the declared name of an unchanged row, a changed row of code, a changed row count, a changed loop body: not compared by rows', () => {
  const base = rsFile(RS_ROWS);
  const head = rsFile(RS_HEAD_ROWS);
  const orders = rsName('GET', '/v1/orders', {});
  expect(forOfRows(base, head, [RS_STEP_HEAD])).not.toBeNull();
  expect(forOfRows(base, head, [RS_STEP_HEAD, orders])).toBeNull();
  const searchChanged = RS_HEAD_ROWS.map((r, i) => (i === 0 ? r.replace('undefined', '{}') : r));
  expect(forOfRows(base, rsFile(searchChanged))).toBeNull();
  expect(
    forOfRows(base, rsFile([...RS_HEAD_ROWS, "{ method: 'PUT', path: '/v1/me', body: {} }"])),
  ).toBeNull();
  expect(forOfRows(base, head.replace('toBe(10006)', 'toBe(10007)'))).toBeNull();
});

it('[CT-06zzzzzv] forOfRowBlocks takes the rows by the report names in report order (the run-time name too); a count that differs keeps the loop changed as a whole', () => {
  const c = compareTestFileRows(rsFile(RS_ROWS), rsFile(RS_HEAD_ROWS, { added: true }));
  const blocks = c.whole ? [] : c.blocks;
  const names = [
    '[AC-B1-03h#16] a whitelisted search passes',
    rsName('GET', '/v1/search', undefined),
    rsName('GET', '/v1/orders', {}),
    rsName('POST', '/v1/consents', { type: 'privacy', accepted: false }),
    rsName('POST', '/v1/links/0193a6f2-5c1e-7d40-8b2a-3f9e1c7d4a01/open', {}),
    RS_STEP_HEAD,
    rsName('DELETE', '/v1/me/sessions', {}),
    '[AC-B1-03h#18] a banned user cannot step up for a phone change',
  ];
  const split = forOfRowBlocks(blocks, names);
  expect(split).toHaveLength(8);
  for (const n of names.slice(0, 5)) expect(unchangedTest(n, split), n).toBe(true);
  expect(unchangedTest(RS_STEP_HEAD, split)).toBe(false);
  expect(unchangedTest(names[6] as string, split)).toBe(true);
  expect(unchangedTest(names[7] as string, split)).toBe(false);
  // A row missing from the report: the whole table.
  const fewer = forOfRowBlocks(
    blocks,
    names.filter((n) => n !== names[2]),
  );
  expect(fewer).toHaveLength(3);
  expect(unchangedTest(names[3] as string, fewer)).toBe(false);
});

// CT-06zzzzzzzc r2 (money-codex r1 S1-1 / S1-3, claude r1 S2-1): whole-block entries.
const UNEXPANDABLE = "[...(['a', 'b'] as const).map((label) => ({ label }))]";
const wholeFile = (rows: string, value: number, other = 1): string =>
  [
    "import { expect, it } from 'vitest';",
    `it.each(${rows})('验证 $label', ({ label }) => {`,
    `  expect(label.length).toBe(${value});`,
    '});',
    `it.each(${UNEXPANDABLE})('验证 %s', (row) => {`,
    `  expect(row).toBeTruthy();`,
    `  expect(${other}).toBe(${other});`,
    '});',
    '',
  ].join('\n');

it('[CT-06zzzzzzzc] r2 S1-1: with the merge base ruling (wholeAt), a range that does not start at the merge base locates a whole entry by its template at both ends, though its start table can be expanded; without it the template is refused there as before', () => {
  // The rule-test commit made the table literal; the head changes only the block's assertion.
  const literal = "[{ label: 'a' }, { label: 'b' }]";
  const spec = wholeFile(literal, 1);
  const head = wholeFile(literal, 2);
  const ruled = compareModifiedBlocks(spec, head, ['验证 $label'], undefined, undefined, [true]);
  expect(ruled.ok).toBe(true);
  if (!ruled.ok) return;
  expect(ruled.outside).toBeNull();
  expect(ruled.blocks[0]).toMatchObject({ found: true, changed: true });
  expect(ruled.blocks[0]?.found === true && ruled.blocks[0].whole?.head).toBe(0);
  const judged = compareModifiedBlocks(spec, head, ['验证 $label']);
  expect(judged.ok && judged.blocks[0]).toMatchObject({
    found: false,
    reason: expect.stringContaining('can be expanded'),
  });
  // Ruled not whole at the merge base: the template is no whole block on either side.
  const base = wholeFile(UNEXPANDABLE, 1);
  const notWhole = compareModifiedBlocks(
    base,
    wholeFile(UNEXPANDABLE, 2),
    ['验证 $label'],
    undefined,
    undefined,
    [false],
  );
  expect(notWhole.ok && notWhole.blocks[0]).toMatchObject({ found: false });
  expect(notWhole.ok && notWhole.blocks[0]?.found === true && notWhole.blocks[0].whole).toBe(false);
});

it('[CT-06zzzzzzzc] r2 S2-1: a plain frozen test the head rewrites into an .each table that cannot be expanded under the same title is refused at the head as before (the template path is taken at the head only for a whole entry of the base)', () => {
  const name = '[AC-X#1] 费率 $x';
  const base = [
    "import { expect, it } from 'vitest';",
    `it('${name}', () => {`,
    '  expect(1).toBe(1);',
    '});',
    '',
  ].join('\n');
  const head = [
    "import { expect, it } from 'vitest';",
    `it.each([...(['a', 'b'] as const).map((x) => ({ x }))])('${name}', ({ x }) => {`,
    '  expect(x).toBeTruthy();',
    '});',
    '',
  ].join('\n');
  const got = compareModifiedBlocks(base, head, [name]);
  expect(got.ok).toBe(true);
  expect(got.ok && got.blocks[0]).toMatchObject({
    found: false,
    reason: expect.stringContaining('cannot be expanded for certain'),
  });
});

it('[CT-06zzzzzzzc] r2 S1-3: next to a whole-block entry the support check takes the block it was located at, by index: a changed block its template name merely matches (验证 %s) is not declared', () => {
  const base = wholeFile(UNEXPANDABLE, 1, 1);
  const head = wholeFile(UNEXPANDABLE, 2, 3);
  const names = ['验证 $label'];
  const compared = compareModifiedBlocks(base, head, names);
  expect(compared.ok).toBe(true);
  if (!compared.ok) return;
  const located = compared.blocks.map((b) => (b.found ? b.whole?.head : undefined));
  expect(located).toEqual([0]);
  const support = compareSupportFile(base, head, names, undefined, located);
  expect(support.ok).toBe(true);
  expect(support.ok && support.blocks).toEqual([
    expect.stringContaining('test block 2 ("验证 *") is not declared and differs from the base'),
  ]);
  // Only the whole block changed: nothing is refused.
  const own = compareSupportFile(base, wholeFile(UNEXPANDABLE, 2, 1), names, undefined, located);
  expect(own.ok && own.blocks).toEqual([]);
});

// CT-06zzzzzzzd (D10-2698 甲 / D10-2709): a whole-block entry named by the source text of an
// .each / .for title template with `${…}`.
const interpFile = (title: string, value: number, method = 'each', loops = 1): string =>
  [
    "import { expect, it } from 'vitest';",
    "const sources = ['a', 'b'] as const;",
    ...Array.from({ length: loops }, () =>
      [
        'for (const source of sources) {',
        `  it.${method}([0, 1])(\`${title}\`, (n) => {`,
        `    expect(n).toBeGreaterThanOrEqual(${value});`,
        '  });',
        '}',
      ].join('\n'),
    ),
    '',
  ].join('\n');

// Wrong implementation: titles with `${…}` kept null as before → namesWholeBlock false, not found.
it('[CT-06zzzzzzzd] an .each / .for title template with ${…} names its block whole by its source text: found, changed as its block body', () => {
  const title = '[AC-X#1] ${source} 值 %s';
  for (const method of ['each', 'for']) {
    const base = interpFile(title, -1, method);
    expect(namesWholeBlock(base, title), method).toBe(true);
    const changed = compareModifiedBlocks(base, interpFile(title, 0, method), [title]);
    expect(changed.ok && changed.blocks[0], method).toMatchObject({ found: true, changed: true });
    expect(changed.ok && changed.outside, method).toBeNull();
    expect(changed.ok && changed.blocks[0]?.found === true && changed.blocks[0].whole?.head).toBe(
      0,
    );
    const same = compareModifiedBlocks(base, base, [title]);
    expect(same.ok && same.blocks[0], method).toMatchObject({ found: true, changed: false });
  }
});

// Wrong implementation: matching the cooked static parts (escapes decoded) or the parts joined
// with an expansion → the cooked / expanded names would be accepted; trimming or normalising
// blanks → the doubled-blank name would be accepted.
it('[CT-06zzzzzzzd] the source text is matched verbatim: an escape decoded, a placeholder spelt otherwise or expanded, other blanks name no block', () => {
  const title = '[AC-X#2] ${ source } \\u0041 %s';
  const base = interpFile(title, -1);
  expect(namesWholeBlock(base, title)).toBe(true);
  for (const wrong of [
    '[AC-X#2] ${ source } A %s',
    '[AC-X#2] ${source} \\u0041 %s',
    '[AC-X#2] a \\u0041 %s',
    '[AC-X#2]  ${ source } \\u0041 %s',
    '[AC-X#2] ${ source } \\u0041 %s ',
  ]) {
    expect(namesWholeBlock(base, wrong), wrong).toBe(false);
    const got = compareModifiedBlocks(base, interpFile(title, 0), [wrong]);
    expect(got.ok && got.blocks[0], wrong).toMatchObject({ found: false });
  }
});

// Wrong implementation: taking the first of several blocks of one text, or locating the head by
// pattern when its template text changed → found where it must not be.
it('[CT-06zzzzzzzd] two blocks of one template text are refused on either side, and a head whose template text changed loses the block', () => {
  const title = '[AC-X#3] ${source} 值 %s';
  const base = interpFile(title, -1);
  const twice = interpFile(title, -1, 'each', 2);
  expect(namesWholeBlock(twice, title)).toBe(false);
  expect(compareModifiedBlocks(twice, base, [title])).toMatchObject({
    ok: true,
    blocks: [{ found: false }],
  });
  expect(compareModifiedBlocks(base, twice, [title])).toMatchObject({
    ok: true,
    blocks: [{ found: false }],
  });
  const respelt = interpFile('[AC-X#3] ${ source } 值 %s', 0);
  expect(compareModifiedBlocks(base, respelt, [title])).toMatchObject({
    ok: true,
    blocks: [{ found: false }],
  });
  // A plain it with the same interpolated title in a bare block is no whole block; inside a
  // top-level for…of loop it is since CT-06zzzzzzzj (D10-3107), and in a static describe since
  // CT-06zzzzzzzq (D10-3769; both tested below).
  const plain = (open: string, close: string): string =>
    [
      "import { describe, expect, it } from 'vitest';",
      "const sources = ['a', 'b'] as const;",
      open,
      `  it(\`${title}\`, () => {`,
      '    expect(sources).toBeTruthy();',
      '  });',
      close,
      '',
    ].join('\n');
  expect(namesWholeBlock(plain('{', '}'), title)).toBe(false);
  expect(namesWholeBlock(plain("describe('d', () => {", '});'), title)).toBe(true);
  expect(namesWholeBlock(plain('for (const source of sources) {', '}'), title)).toBe(true);
});

// CT-06zzzzzzzj (D10-3107 / D10-3143 甲): a plain it / test right in the body of a top-level
// `for (const <x> of <expression>) { … }` loop, its title one template with `${…}`, is named whole
// by its verbatim template text. The shapes after B1-18l's four files and B1-22zd's monitor.
const FO_IMPORTS = [
  "import { randomUUID } from 'node:crypto';",
  "import { expect, it, test } from 'vitest';",
  "import { WRITES, rejected, setup } from './kit.ts';",
];
const FO16 = '[AC-X#16] ${action} 成功消耗动态码，重放不再修改；不要求 Idempotency-Key';
const FO14 = '[AC-X#14] ${action} 先拒绝缺少权限，不能以动态码代替权限';
const FO15 = '[AC-X#15] ${action} 每次需要有效 totp token，超管=%s';
const FO17 = '[AC-X#17] ${action} 不接受另一后台会话的动态码';

/** After test/spec/union/admin-pids/access.int.test.ts:26-77 (WRITES from ./kit.ts, inner fors). */
const pidsLoop = (
  code16 = 10003,
  code17 = 10003,
  header = 'for (const action of WRITES) {',
): string =>
  [
    header,
    `  it(\`${FO14}\`, async () => {`,
    '    const s = await setup({ grants: [] });',
    '    for (const token of [null, await s.issue()]) {',
    '      await rejected(await s.write(action, { token }), 10403);',
    '    }',
    '  });',
    '',
    '  it.each([false, true])(',
    `    \`${FO15}\`,`,
    '    async (isSuper) => {',
    '      const s = await setup({ isSuper });',
    "      for (const token of [null, 'invalid-token']) {",
    '        await rejected(await s.write(action, { token }), 10003);',
    '      }',
    '    },',
    '  );',
    '',
    `  it(\`${FO16}\`, async () => {`,
    '    const s = await setup({});',
    '    const token = await s.issue();',
    `    await rejected(await s.write(action, { token }), ${code16});`,
    '  });',
    '',
    `  it(\`${FO17}\`, async () => {`,
    '    const s = await setup({});',
    `    await rejected(await s.write(action, { token: randomUUID() }), ${code17});`,
    '  });',
    '}',
  ].join('\n');

const foFile = (...parts: string[]): string =>
  [
    ...FO_IMPORTS,
    '',
    "it('[AC-X#13] 列表缺权限返回 10403', async () => {",
    '  expect(await setup({})).toBeTruthy();',
    '});',
    '',
    ...parts,
    '',
  ].join('\n');

// Wrong implementation: plain calls in a loop still never whole → namesWholeBlock false; any it
// of the loop taken → a sibling's change let through.
it('[CT-06zzzzzzzj] B1-18l admin-pids shape: each plain it of the loop is named whole by its template, the .each beside it as before; only the declared block may change', () => {
  const base = foFile(pidsLoop());
  const head = foFile(pidsLoop(10004));
  for (const t of [FO14, FO15, FO16, FO17]) expect(namesWholeBlock(base, t), t).toBe(true);
  const got = compareModifiedBlocks(base, head, [FO16]);
  expect(got).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ test: FO16, found: true, changed: true, whole: { head: 3 } }],
  });
  const block = got.ok ? got.blocks[0] : undefined;
  const whole = block?.found === true ? block.whole : undefined;
  for (const a of ['create', 'update', 'activate', 'retire']) {
    const own = `[AC-X#16] ${a} 成功消耗动态码，重放不再修改；不要求 Idempotency-Key`;
    expect(whole?.produces(own), a).toBe(true);
    expect(whole?.produces(`[AC-X#17] ${a} 不接受另一后台会话的动态码`), a).toBe(false);
  }
  // The undeclared sibling changed too: a difference besides.
  const both = compareModifiedBlocks(base, foFile(pidsLoop(10004, 10005)), [FO16]);
  expect(both.ok && both.outside).toEqual(expect.stringContaining('is not declared'));
  // Both declared: both found, nothing besides.
  const two = compareModifiedBlocks(base, foFile(pidsLoop(10004, 10005)), [FO16, FO17]);
  expect(two).toMatchObject({
    ok: true,
    outside: null,
    blocks: [
      { found: true, changed: true },
      { found: true, changed: true },
    ],
  });
  // The header changed (also to the `[…] as const` of :79): the shared rest differs.
  const header = "for (const action of ['update', 'activate', 'retire'] as const) {";
  expect(namesWholeBlock(foFile(pidsLoop(10003, 10003, header)), FO16)).toBe(true);
  const moved = compareModifiedBlocks(base, foFile(pidsLoop(10004, 10003, header)), [FO16]);
  expect(moved.ok && moved.outside).toEqual(expect.stringContaining('code outside the tests'));
});

// Wrong implementation: requiring the loop to be preceded by `;` → B1-18l admin-accounts (a
// function declaration's `}` before the loop) refused; JSON.stringify in the title, `test`, an
// aliased name or `as const` not read.
it('[CT-06zzzzzzzj] B1-18l / B1-22zd shapes: a loop after a function, JSON.stringify in the title, test(), an aliased it, an inline table with as const', () => {
  const accounts = (code: number) =>
    [
      "import { expect, it as spec } from 'vitest';",
      'async function targets() {',
      '  return { id: 1 };',
      '}',
      '',
      "for (const grants of [[], ['union.pid', 'union.binding_reset']]) {",
      '  spec(`[B1-22d] 缺权限（授予 ${JSON.stringify(grants)}）都是 10403`, async () => {',
      `    expect((await targets()).id + grants.length).toBeLessThan(${code});`,
      '  });',
      '}',
      '',
    ].join('\n');
  const accTitle = '[B1-22d] 缺权限（授予 ${JSON.stringify(grants)}）都是 10403';
  expect(namesWholeBlock(accounts(9), accTitle)).toBe(true);
  expect(compareModifiedBlocks(accounts(9), accounts(10), [accTitle])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ found: true, changed: true, whole: { head: 0 } }],
  });
  const monitor = (body: string) =>
    [
      "import { expect, test } from 'vitest';",
      "for (const expiresAt of ['2027-02-01T00:00:00Z', null] as const) {",
      '  test(`[AC-S1-65#1] 探测授权失效立即 expired（${expiresAt}）`, async () => {',
      `    ${body}`,
      '  });',
      '}',
      '',
    ].join('\n');
  const monTitle = '[AC-S1-65#1] 探测授权失效立即 expired（${expiresAt}）';
  const mb = monitor('expect(expiresAt).not.toBeUndefined();');
  expect(namesWholeBlock(mb, monTitle)).toBe(true);
  expect(compareModifiedBlocks(mb, monitor('expect(1).toBe(1);'), [monTitle])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ found: true, changed: true, whole: { head: 0 } }],
  });
});

/** A file with one loop around the call (`wrap`), the call's assertion `n`. */
const foShape = (wrap: (call: string) => string, n = 1, callee = 'it'): string =>
  [
    "import { describe, expect, it, test } from 'vitest';",
    "const ROWS = ['a', 'b'];",
    'const on = true;',
    wrap(`${callee}(\`[AC-X#20] \${row} 值\`, () => {\n    expect(${n}).toBe(${n});\n  })`),
    '',
  ].join('\n');
const FO20 = '[AC-X#20] ${row} 值';
const foLoop = (call: string, head = 'for (const row of ROWS)'): string =>
  `${head} {\n  ${call};\n}`;
/** Why the first name of a comparison is not found (null: found, or no comparison). */
const foReason = (c: ReturnType<typeof compareModifiedBlocks>): string | null => {
  const b = c.ok ? c.blocks[0] : undefined;
  return b !== undefined && !b.found ? b.reason : null;
};

// Wrong implementation: any it whose nearest loop is a for…of, or any for keyword, accepted →
// the shapes below would name a block; each is outside this task and must stay as before.
it('[CT-06zzzzzzzj] shapes not recognised name no whole block (the file is judged as before)', () => {
  const itLoop = foShape((c) => foLoop(c));
  const testLoop = foShape((c) => foLoop(c), 1, 'test');
  expect(namesWholeBlock(itLoop, FO20)).toBe(true);
  expect(namesWholeBlock(testLoop, FO20)).toBe(true);
  // A loop that holds nothing but the next loop: named whole since CT-06zzzzzzzs (D10-3908).
  const nestedLoop = (c: string): string => foLoop(`for (const i of [0]) {\n${c};\n}`);
  expect(namesWholeBlock(foShape(nestedLoop), FO20)).toBe(true);
  expect(compareModifiedBlocks(foShape(nestedLoop), foShape(nestedLoop, 2), [FO20])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ test: FO20, found: true, changed: true }],
  });
  const refused: [string, (c: string) => string][] = [
    ['let head', (c) => foLoop(c, 'for (let row of ROWS)')],
    ['destructuring head', (c) => foLoop(c, 'for (const [row] of [ROWS])')],
    ['for…in', (c) => foLoop(c, 'for (const row in ROWS)')],
    ['for await', (c) => foLoop(c, 'for await (const row of ROWS)')],
    ['classic for', (c) => foLoop(c, 'for (let row = 0; row < 2; row++)')],
    ['labelled loop', (c) => `outer: ${foLoop(c)}`],
    ['loop under if', (c) => `if (on) ${foLoop(c)}`],
    ['loop under else', (c) => `if (on) {} else ${foLoop(c)}`],
    ['loop inside a function', (c) => `function f() {\n${foLoop(c)}\n}`],
    ['loop inside a block', (c) => `{\n${foLoop(c)}\n}`],
    ['while around', (c) => `while (on) {\n  ${c};\n}`],
    ['loop with a describe', (c) => foLoop(`describe('d', () => {});\n  ${c}`)],
    ['describe in the loop', (c) => foLoop(`describe('d', () => {\n${c};\n})`)],
    ['another loop in the body', (c) => foLoop(`while (!on) {}\n  ${c}`)],
    ['a helper with a loop', (c) => foLoop(`const f = () => {\n    for (;;) break;\n  };\n  ${c}`)],
    ['call under if', (c) => foLoop(`if (on) ${c}`)],
    ['call after a block', (c) => foLoop(`{}\n  ${c}`)],
    ['call in an expression', (c) => foLoop(`void ${c}`)],
    ['call assigned', (c) => foLoop(`const t = ${c}`)],
    ['call without its ;', (c) => `for (const row of ROWS) {\n  ${c}\n}`],
    ['modifier', (c) => foLoop(c.replace(/^it\(/, ['it', 'skip('].join('.')))],
    ['concurrent', (c) => foLoop(c.replace(/^it\(/, 'it.concurrent('))],
    ['type arguments', (c) => foLoop(c.replace(/^it\(/, 'it<object>('))],
  ];
  for (const [name, wrap] of refused) {
    const base = foShape(wrap);
    expect(namesWholeBlock(base, FO20), name).toBe(false);
    const got = compareModifiedBlocks(base, foShape(wrap, 2), [FO20]);
    expect(got.ok && got.blocks[0]?.found, name).not.toBe(true);
  }
  // A title that is no template with `${…}`, or more than the one template, names nothing.
  for (const title of ['`[AC-X#20] 值`', "'[AC-X#20] ' + row", '`[AC-X#20] ${row}` + `值`']) {
    const base = foShape((c) => foLoop(c.replace('`[AC-X#20] ${row} 值`', title)));
    expect(namesWholeBlock(base, FO20), title).toBe(false);
    expect(namesWholeBlock(base, title.slice(1, -1)), title).toBe(false);
  }
});

// Wrong implementation: one kind locating the other at the head, a renamed whole block, or a
// template overriding the row-by-row reading of a changed inline table.
it('[CT-06zzzzzzzj] kinds stay apart, a whole block is not renamed, a merge-base ruling is kept, and a loop whose rows changed is declared row by row', () => {
  const plainBase = foShape((c) => foLoop(c));
  const eachHead = foShape((c) => foLoop(c.replace(/^it\(/, 'it.each([0])(')), 2);
  expect(namesWholeBlock(eachHead, FO20)).toBe(true);
  for (const [b, h] of [
    [plainBase, eachHead],
    [eachHead, plainBase],
  ] as const) {
    const got = compareModifiedBlocks(b, h, [FO20]);
    expect(got).toMatchObject({ ok: true, blocks: [{ found: false }] });
    expect(foReason(got)).toContain('not the same block');
  }
  // retitle_to of a whole for…of block: refused.
  const renamedHead = foShape((c) => foLoop(c.replace('值', '新值')), 2);
  const newName = '[AC-X#20] ${row} 新值';
  const renamed = compareModifiedBlocks(plainBase, renamedHead, [FO20], [newName]);
  expect(renamed).toMatchObject({ ok: true, blocks: [{ found: false }] });
  // The merge base ruled the entry whole (wholeAt): located by its template on both sides.
  const ruledHead = foShape((c) => foLoop(c), 2);
  const ruled = compareModifiedBlocks(plainBase, ruledHead, [FO20], undefined, undefined, [true]);
  expect(ruled).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ found: true, changed: true }],
  });
  // An inline table whose row changed (CT-06zzzzzv): the template does not name the block, even
  // when its cooked title does not match the template text (an escape).
  const inline = (rows: string, n = 1) =>
    [
      "import { expect, it } from 'vitest';",
      `for (const row of [${rows}]) {`,
      `  it(\`[AC-X#21] \\u0041 \${row}\`, () => {`,
      `    expect(${n}).toBe(${n});`,
      '  });',
      '}',
      '',
    ].join('\n');
  const t21 = '[AC-X#21] \\u0041 ${row}';
  expect(namesWholeBlock(inline("'a', 'b'"), t21)).toBe(true);
  const rowOnly = compareModifiedBlocks(inline("'a', 'b'"), inline("'a', 'c'"), [t21]);
  expect(rowOnly).toMatchObject({ ok: true, blocks: [{ found: false }] });
  expect(foReason(rowOnly)).toContain('row by its full name');
  expect(compareModifiedBlocks(inline("'a', 'c'"), inline("'a', 'c'", 2), [t21])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ found: true, changed: true }],
  });
});

// CT-06zzzzzzzj (money-codex r1 S1-1, after test/spec/union/auth-probe/monitor.int.test.ts:256 /
// :319): one inline loop whose body changed (declared whole by its template) does not stop another
// inline loop of the file from being compared row by row (a changed row declared by its full
// name). Wrong implementation: forOfRows null for the whole file once one loop's call changed →
// the row entry is not found and the row is a difference besides.
const MON64 = '[AC-S1-64#8] ${error} 30 分钟后重试一次，仍失败只后台告警';
const MON65 = '[AC-S1-65#1] 探测授权失效立即 expired（${expiresAt}）';
const monitor = (assertion: string, errors: string, expiry: string): string =>
  [
    "import { expect, it } from 'vitest';",
    '',
    `for (const error of [${errors}]) {`,
    `  it(\`${MON64}\`, async () => {`,
    `    ${assertion}`,
    '  });',
    '}',
    '',
    `for (const expiresAt of ['${expiry}', null]) {`,
    `  it(\`${MON65}\`, async () => {`,
    '    expect(expiresAt === null || expiresAt.length > 0).toBe(true);',
    '  });',
    '}',
    '',
  ].join('\n');
const MON_ERRORS = "'timeout', 'rate-limit'";
const MON_BASE = monitor('expect(error).toBeTruthy();', MON_ERRORS, '2027-02-01T00:00:00Z');
const MON_HEAD = monitor("expect(error).not.toBe('');", MON_ERRORS, '2027-03-01T00:00:00Z');
const MON_ROW = '[AC-S1-65#1] 探测授权失效立即 expired（2027-03-01T00:00:00Z）';

it('[CT-06zzzzzzzj] a loop whose body changed is left out of the row comparison alone: the other loop is still compared row by row', () => {
  const rows = forOfRows(MON_BASE, MON_HEAD);
  expect(rows).not.toBeNull();
  expect(rows?.loops).toHaveLength(1);
  expect(rows?.loops[0]?.rows.map((r) => r.changed)).toEqual([true, false]);
  const got = compareModifiedBlocks(MON_BASE, MON_HEAD, [MON64, MON_ROW]);
  expect(got).toMatchObject({
    ok: true,
    outside: null,
    blocks: [
      { test: MON64, found: true, changed: true },
      { test: MON_ROW, found: true, changed: true },
    ],
  });
  expect(got.ok && got.blocks[0]?.found === true && got.blocks[0].whole).toBeTruthy();
  // Either entry alone: the other change is a difference besides.
  for (const names of [[MON64], [MON_ROW]]) {
    const one = compareModifiedBlocks(MON_BASE, MON_HEAD, names);
    expect(one.ok && one.outside, names[0]).toEqual(expect.any(String));
  }
  // The body-changed loop with its own rows changed too: its rows are not masked, so the
  // template entry is no cover for them (a difference besides), whatever the other loop does.
  const bothHead = monitor(
    "expect(error).not.toBe('');",
    "'timeout', 'busy'",
    '2027-03-01T00:00:00Z',
  );
  const both = compareModifiedBlocks(MON_BASE, bothHead, [MON64, MON_ROW]);
  expect(both.ok && both.outside).toEqual(expect.any(String));
});

// CT-06zzzzzzzj (money-codex r2 S1): a row declared by its full name whose change lies before the
// range (spec_commit → head) is still located there, unchanged, while the loop whose body changed
// is declared whole by its template; and the reverse (the template entry's loop unchanged in the
// range, the row changed). Wrong implementation: forOfRows null when no row changed in the range
// (the row entry not found: a merge refused), or every loop of forOfRows taken as a loop whose
// rows changed (the template entry not found).
const MON_A1 = 'expect(error).toBeTruthy();';
const MON_A2 = "expect(error).not.toBe('');";
const MON_A3 = 'expect(error.length).toBeGreaterThan(0);';
const MON_OLD = '2027-02-01T00:00:00Z';
const MON_NEW = '2027-03-01T00:00:00Z';

it('[CT-06zzzzzzzj] spec_commit → head: a row changed only before it is found unchanged, the whole loop next to it found changed', () => {
  const mBase = monitor(MON_A1, MON_ERRORS, MON_OLD);
  const mSpec = monitor(MON_A2, MON_ERRORS, MON_NEW);
  const mHead = monitor(MON_A3, MON_ERRORS, MON_NEW);
  const names = [MON64, MON_ROW];
  const both = (changed64: boolean, changedRow: boolean) => ({
    ok: true,
    outside: null,
    blocks: [
      { test: MON64, found: true, changed: changed64 },
      { test: MON_ROW, found: true, changed: changedRow },
    ],
  });
  expect(compareModifiedBlocks(mBase, mSpec, names)).toMatchObject(both(true, true));
  expect(compareModifiedBlocks(mBase, mHead, names)).toMatchObject(both(true, true));
  const range = compareModifiedBlocks(mSpec, mHead, names);
  expect(range).toMatchObject(both(true, false));
  expect(range.ok && range.blocks[0]?.found === true && range.blocks[0].whole).toBeTruthy();
  expect(range.ok && range.blocks[1]?.found === true && range.blocks[1].whole).toBeFalsy();
  // As evidence-check calls it for spec_commit → head (the merge base ruled the template whole).
  expect(
    compareModifiedBlocks(mSpec, mHead, names, undefined, undefined, [true, false]),
  ).toMatchObject(both(true, false));
  // Nothing of the loops changed in the range: still found, both unchanged.
  expect(compareModifiedBlocks(mHead, mHead, names)).toMatchObject(both(false, false));
  // The undeclared row change is still a difference besides in the range.
  const rowAfter = monitor(MON_A3, MON_ERRORS, '2027-04-01T00:00:00Z');
  const extra = compareModifiedBlocks(mSpec, rowAfter, [MON64]);
  expect(extra.ok && extra.outside).toEqual(expect.any(String));
});

it('[CT-06zzzzzzzj] spec_commit → head: a template entry whose loop is unchanged in the range is found while a row of the other loop changed', () => {
  const mBase = monitor(MON_A1, MON_ERRORS, MON_OLD);
  const mSpec = monitor(MON_A2, MON_ERRORS, MON_OLD);
  const mHead = monitor(MON_A2, MON_ERRORS, MON_NEW);
  const names = [MON64, MON_ROW];
  expect(compareModifiedBlocks(mBase, mHead, names)).toMatchObject({
    ok: true,
    outside: null,
    blocks: [
      { test: MON64, found: true, changed: true },
      { test: MON_ROW, found: true, changed: true },
    ],
  });
  for (const wholeAt of [undefined, [true, false]]) {
    const range = compareModifiedBlocks(mSpec, mHead, names, undefined, undefined, wholeAt);
    expect(range, String(wholeAt)).toMatchObject({
      ok: true,
      outside: null,
      blocks: [
        { test: MON64, found: true, changed: false },
        { test: MON_ROW, found: true, changed: true },
      ],
    });
    expect(range.ok && range.blocks[0]?.found === true && range.blocks[0].whole).toBeTruthy();
  }
  // A template entry of a loop whose own rows changed is still not found (rows by full name).
  const ownRows = monitor(MON_A2, "'timeout', 'busy'", MON_OLD);
  expect(compareModifiedBlocks(mSpec, ownRows, [MON64])).toMatchObject({
    ok: true,
    blocks: [{ test: MON64, found: false }],
  });
});

it('[CT-06zzzzzzzj] merge base → head: a declared row that did not change is found unchanged (redundant), not changed', () => {
  // Not loosened: evidence-check and red-check want every declared block changed from the merge
  // base; a declared row the range leaves alone is found with changed false (an entry too many).
  const mBase = monitor(MON_A1, MON_ERRORS, MON_OLD);
  const mHead = monitor(MON_A2, MON_ERRORS, MON_OLD);
  const oldRow = `[AC-S1-65#1] 探测授权失效立即 expired（${MON_OLD}）`;
  expect(compareModifiedBlocks(mBase, mHead, [MON64, oldRow])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [
      { test: MON64, found: true, changed: true },
      { test: oldRow, found: true, changed: false },
    ],
  });
  // A row name no row gives is not found.
  expect(compareModifiedBlocks(mBase, mHead, [MON64, MON_ROW])).toMatchObject({
    ok: true,
    blocks: [{ found: true }, { test: MON_ROW, found: false }],
  });
  // forOfRows without `unchanged` (compareTestFileRows, compareOutsideChangedRows) is as before:
  // null when no row changed, and when a declared name is an unchanged row's.
  expect(forOfRows(mBase, mBase)).toBeNull();
  expect(forOfRows(mBase, mHead)).toBeNull();
  const rowHead = monitor(MON_A1, MON_ERRORS, MON_NEW);
  expect(forOfRows(mBase, rowHead)).not.toBeNull();
  expect(
    forOfRows(mBase, rowHead, ['[AC-S1-64#8] timeout 30 分钟后重试一次，仍失败只后台告警']),
  ).toBeNull();
});

// CT-06zzzzzzzs (D10-3817 / D10-3908, after B1-08zzg's open-pid-before-requote and pids-by-account):
// a chain of for…of loops, each outer body the next loop alone, whose innermost body holds the one
// plain it / test with a template title.
const NL = '[AC-N#1] ${scene} 的 ${mode}';
const nlCall = (n: number, callee = 'it'): string =>
  `${callee}(\`${NL}\`, () => {\n  expect(scene.length + mode.length).toBeGreaterThan(${n});\n});`;
const NL_HEADS = ['const scene of SCENES', 'const locale of [0]', "const mode of ['a', 'b']"];
/** The loops of `heads` around `body`, the outermost first; `pad` around the body of each but the last. */
const nlChain = (heads: readonly string[], body: string, pad = ''): string =>
  heads.reduceRight(
    (inner, head, i) =>
      i === heads.length - 1
        ? `for (${head}) {\n${inner}\n}`
        : `for (${head}) {\n${pad}${inner}${pad}\n}`,
    body,
  );
const nlFile = (...statements: string[]): string =>
  [
    "import { describe, expect, it, test } from 'vitest';",
    "const SCENES = ['x', 'y'];",
    "it('[AC-N#0] 静态', () => {\n  expect(1).toBe(1);\n});",
    ...statements,
    '',
  ].join('\n');
const nlFound = (base: string, head: string) => {
  const got = compareModifiedBlocks(base, head, [NL]);
  return { whole: namesWholeBlock(base, NL), found: got.ok && got.blocks[0]?.found === true };
};

// Wrong implementation: only two layers walked, or `;` next to an inner loop taken for a statement.
it('[CT-06zzzzzzzs] a chain of two, three or four for…of loops names its innermost it / test whole, empty statements aside', () => {
  const four = ['const z of [1]', ...NL_HEADS];
  for (const heads of [NL_HEADS.slice(1), NL_HEADS, four]) {
    for (const pad of ['', ';']) {
      for (const callee of ['it', 'test']) {
        const at = (n: number) => nlFile(nlChain(heads, nlCall(n, callee), pad));
        const label = at(0);
        expect(namesWholeBlock(at(0), NL), label).toBe(true);
        expect(compareModifiedBlocks(at(0), at(1), [NL]), label).toMatchObject({
          ok: true,
          outside: null,
          blocks: [{ test: NL, found: true, changed: true, whole: { head: 1 } }],
        });
      }
    }
  }
  // A statement of the innermost body besides the test: as in a loop alone (in the shared rest).
  const local = (n: number) =>
    nlFile(nlChain(NL_HEADS, `const k = scene + mode;\n${nlCall(n)}\nvoid k;`));
  expect(nlFound(local(0), local(1))).toEqual({ whole: true, found: true });
});

// Wrong implementation: the binding checked on the outermost (or innermost) layer only.
it('[CT-06zzzzzzzs] every layer takes one identifier, { a, b } or [a, b]; a head of any other form on any layer names nothing', () => {
  const good = [
    'const { a, b } of [{ a: 1, b: 2 }]',
    'const { a } of [{ a: 1 }]',
    'const {\n  a,\n  b,\n} of [{ a: 1, b: 2 }]',
    'const [a, b] of [[1, 2]]',
    'const row of [1].map((x) => [x])',
  ];
  const bad = [
    'let a of [1]',
    'var a of [1]',
    'a of [1]',
    'const a in [1]',
    'let a = 0; a < 2; a++',
    'const { a = 1 } of [{ a: 1 }]',
    'const { a: b } of [{ a: 1 }]',
    'const { a: { b } } of [{ a: { b: 1 } }]',
    "const { ['a']: b } of [{ a: 1 }]",
    'const { a, ...b } of [{ a: 1 }]',
    'const {} of [{}]',
    'const [] of [[]]',
    'const [a = 1] of [[1]]',
    'const [[a]] of [[[1]]]',
    'const [{ a }] of [[{ a: 1 }]]',
    'const [a, ...b] of [[1]]',
    'const [, a] of [[1, 2]]',
    'const [a, , b] of [[1, 2, 3]]',
  ];
  const withHead = (depth: number, head: string, n: number) =>
    nlFile(
      nlChain(
        NL_HEADS.map((h, i) => (i === depth ? head : h)),
        nlCall(n),
      ),
    );
  for (const depth of NL_HEADS.keys()) {
    for (const [heads, want] of [
      [good, true],
      [bad, false],
    ] as const) {
      for (const head of heads) {
        const got = nlFound(withHead(depth, head, 0), withHead(depth, head, 1));
        expect(got, `${depth}: ${head}`).toEqual({ whole: want, found: want });
      }
    }
    // `for await` on that layer.
    const awaited = (n: number) =>
      withHead(depth, '@', n).replace('for (@)', 'for await (const a of [1])');
    expect(nlFound(awaited(0), awaited(1)), `${depth}: for await`).toEqual({
      whole: false,
      found: false,
    });
  }
  // A loop alone keeps the one identifier.
  for (const head of good.slice(0, 4)) {
    const alone = (n: number) => nlFile(nlChain([head], nlCall(n)));
    expect(nlFound(alone(0), alone(1)), head).toEqual({ whole: false, found: false });
  }
});

// Wrong implementation: only the innermost body looked at (a statement, a test, a describe or a
// loop of an outer body let through).
it('[CT-06zzzzzzzs] a chain of any other shape names nothing', () => {
  const [outer, middle, inner] = NL_HEADS as [string, string, string];
  const loop = (head: string, body: string) => `for (${head}) {\n${body}\n}`;
  const plain = "it('[AC-N#8] 静态', () => {});";
  const group = `${'describe'}('组', () => {});`;
  const twoLayers = (wrap: (c: string) => string) => (c: string) => loop(outer, wrap(c));
  const skipped = ['it', 'skip('].join('.');
  const refused: [string, (c: string) => string][] = [];
  for (const [what, extra] of [
    ['a statement', 'void 0;'],
    ['a declaration', 'const k = 1;'],
    ['a block', '{}'],
    ['a test', plain],
    ['a describe', group],
    ['a loop', 'while (false) {}'],
  ] as const) {
    refused.push(
      [`${what} before the inner loop`, (c) => loop(outer, `${extra}\n${loop(inner, c)}`)],
      [`${what} after the inner loop`, (c) => loop(outer, `${loop(inner, c)}\n${extra}`)],
      [
        `${what} in the middle body`,
        (c) => loop(outer, loop(middle, `${loop(inner, c)}\n${extra}`)),
      ],
    );
  }
  refused.push(
    ['another test in the innermost body', (c) => nlChain(NL_HEADS, `${c}\n${plain}`)],
    ['a describe in the innermost body', (c) => nlChain(NL_HEADS, `${group}\n${c}`)],
    ['a loop in the innermost body', (c) => nlChain(NL_HEADS, `while (false) {}\n${c}`)],
    [
      'a loop in an inner head',
      (c) => loop(outer, loop('const mode of (() => { for (;;) break; return [1]; })()', c)),
    ],
    ['an inner loop without braces', (c) => loop(outer, `for (${inner}) ${c}`)],
    ['an outer loop without braces', (c) => `for (${outer}) ${loop(inner, c)}`],
    ['a labelled inner loop', twoLayers((c) => `here: ${loop(inner, c)}`)],
    ['an inner loop under if', twoLayers((c) => `if (true) ${loop(inner, c)}`)],
    ['an inner loop in a block', twoLayers((c) => `{\n${loop(inner, c)}\n}`)],
    ['an inner loop in a function', twoLayers((c) => `function f() {\n${loop(inner, c)}\n}`)],
    ['a while between', twoLayers((c) => `while (true) {\n${loop(inner, c)}\n}`)],
    ['a chain under if', (c) => `if (true) ${nlChain(NL_HEADS, c)}`],
    ['a labelled chain', (c) => `here: ${nlChain(NL_HEADS, c)}`],
    ['a chain in a block', (c) => `{\n${nlChain(NL_HEADS, c)}\n}`],
    ['a chain in a describe', (c) => `${'describe'}('组', () => {\n${nlChain(NL_HEADS, c)}\n});`],
    ['a call without its ;', (c) => nlChain(NL_HEADS, c.slice(0, -1))],
    ['a call under if', (c) => nlChain(NL_HEADS, `if (true) ${c}`)],
    ['a modifier', (c) => nlChain(NL_HEADS, c.replace(/^it\(/, skipped))],
  );
  for (const [name, wrap] of refused) {
    const got = nlFound(nlFile(wrap(nlCall(0))), nlFile(wrap(nlCall(1))));
    expect(got, name).toEqual({ whole: false, found: false });
  }
});

// Wrong implementation: a chain counted apart from the other kinds (the first hit taken).
it('[CT-06zzzzzzzs] one text names one block: a second chain, a loop alone, a table or a plain call with it, or one character off, is refused', () => {
  const chain = (n: number) => nlChain(NL_HEADS, nlCall(n));
  const base = nlFile(chain(0));
  const head = nlFile(chain(1));
  for (const other of [
    chain(1),
    nlChain(NL_HEADS.slice(2), nlCall(1)),
    nlCall(1, 'it.each([1])'),
    nlCall(1, 'test.for([1])'),
    nlCall(1),
  ]) {
    expect(nlFound(nlFile(chain(0), other), head), other).toEqual({ whole: false, found: false });
    const got = compareModifiedBlocks(base, nlFile(chain(1), other), [NL]);
    expect(foReason(got), other).toContain('2 test blocks');
  }
  const off = NL.replace('${scene}', '${ scene }');
  expect(namesWholeBlock(base, off)).toBe(false);
  expect(compareModifiedBlocks(base, head, [off])).toMatchObject({ blocks: [{ found: false }] });
  expect(compareModifiedBlocks(base, head.replace(NL, off), [NL])).toMatchObject({
    blocks: [{ found: false }],
  });
});

// Wrong implementation: the inner loop's inline table compared row by row (a row entry accepted),
// or a head's change let through with the block's.
it('[CT-06zzzzzzzs] a chain is never compared row by row: forOfRows is null, and a head or a table by name changed is a difference besides', () => {
  const at = (n: number) =>
    nlFile(nlChain(["const scene of ['x', 'y']", NL_HEADS[2] ?? ''], nlCall(n)));
  const base = at(0);
  for (const [from, to] of [
    // The heads (not `const SCENES`).
    ["'b']) {", "'c']) {"],
    ["'y']) {", "'z']) {"],
  ] as const) {
    const rowHead = base.replace(from, to);
    expect(rowHead, from).not.toBe(base);
    expect(forOfRows(base, rowHead), from).toBeNull();
    const row = compareModifiedBlocks(base, rowHead, ['[AC-N#1] x 的 c']);
    expect(row, from).toMatchObject({ ok: true, blocks: [{ found: false }] });
    const whole = compareModifiedBlocks(base, at(1).replace(from, to), [NL]);
    expect(whole.ok && whole.outside, from).toEqual(
      expect.stringContaining('code outside the tests'),
    );
  }
  expect(forOfRows(base, base, [], true)).toBeNull();
  // Next to a loop alone, which is still compared row by row: the chain is none of its loops.
  const beside = (row: string) =>
    `${base}for (const row of ['p', '${row}']) {\n  it(\`[AC-N#2] \${row}\`, () => {\n    expect(row).toBeTruthy();\n  });\n}\n`;
  const rows = forOfRows(beside('q'), beside('r'));
  expect(rows?.loops.map((l) => l.headTest)).toEqual([2]);
  // A table by name.
  const named = (n: number) => nlFile(nlChain(NL_HEADS, nlCall(n)));
  const table = compareModifiedBlocks(named(0), named(1).replace("'y'", "'z'"), [NL]);
  expect(table.ok && table.outside).toEqual(expect.stringContaining('code outside the tests'));
});

// CT-06zzzzzzzq (D10-3624 / D10-3769, after CT-26zs's card-bridge-diagnostic-fields:98): a plain
// it / test whose title is one template with `${…}`, a statement of its own at the top level or
// in a static describe, is named whole by its verbatim template text.
const PT = '[AC-Q#4] ${ path } 的版本大于 ${String(version)}';
const PT_NAME = '[AC-Q#4] specs/e.yaml 的版本大于 2';
const ptCall = (n: number, callee = 'it', title = `\`${PT}\``): string =>
  `${callee}(${title}, () => {\n  expect(version).toBeGreaterThan(${n});\n});`;
const ptFile = (...statements: string[]): string =>
  [
    "import { describe, expect, it, test } from 'vitest';",
    "const path = 'specs/e.yaml';",
    'const version = 2;',
    'const on = true;',
    "it('[AC-Q#1] 静态', () => {\n  expect(1).toBe(1);\n});",
    ...statements,
    "test('[AC-Q#5] 静态', () => {\n  expect(5).toBe(5);\n});",
    '',
  ].join('\n');

// Wrong implementation: a template title of a plain call kept null as before → namesWholeBlock
// false and the block not found; the expanded or cooked text accepted → found where it must not.
it('[CT-06zzzzzzzq] a top-level plain it / test with a template title is named whole by its verbatim text: found, changed, its siblings unchanged', () => {
  for (const callee of ['it', 'test']) {
    const base = ptFile(ptCall(0, callee));
    const head = ptFile(ptCall(1, callee));
    expect(namesWholeBlock(base, PT), callee).toBe(true);
    const got = compareModifiedBlocks(base, head, [PT]);
    expect(got, callee).toMatchObject({
      ok: true,
      outside: null,
      blocks: [{ test: PT, found: true, changed: true, whole: { head: 1 } }],
    });
    const whole = got.ok && got.blocks[0]?.found === true ? got.blocks[0].whole : undefined;
    expect(whole?.produces(PT_NAME), callee).toBe(true);
    expect(whole?.produces('[AC-Q#1] 静态'), callee).toBe(false);
    expect(compareModifiedBlocks(base, base, [PT]), callee).toMatchObject({
      ok: true,
      outside: null,
      blocks: [{ found: true, changed: false }],
    });
    expect(compareTestFileRows(base, head, [PT]), callee).toMatchObject({
      whole: false,
      blocks: [{ changed: false }, { changed: true }, { changed: false }],
    });
    // Not the template text: the expanded name, a blank or escape spelt otherwise.
    for (const wrong of [PT_NAME, PT.replace('${ path }', '${path}'), `${PT} `]) {
      expect(namesWholeBlock(base, wrong), wrong).toBe(false);
      const miss = compareModifiedBlocks(base, head, [wrong]);
      expect(miss.ok && miss.blocks[0]?.found, wrong).toBe(false);
    }
    // A merge-base ruling (wholeAt) locates it the same way.
    expect(compareModifiedBlocks(base, head, [PT], undefined, undefined, [true])).toMatchObject({
      ok: true,
      blocks: [{ found: true, changed: true }],
    });
  }
});

// Wrong implementation: only the top level accepted → a block in a static describe refused; the
// describe titles left out of `produces` → a name of the same title outside the describe taken.
it('[CT-06zzzzzzzq] in a static describe (arrow or function callback, nested) the block is whole, produced under its describes only', () => {
  const shapes: [string, (b: string) => string, string][] = [
    ['arrow', (b) => `describe('组', () => {\n${b}\n});`, '组 > '],
    ['function', (b) => `describe('组', function () {\n${b}\n});`, '组 > '],
    ['template without ${}', (b) => `describe(\`组\`, () => {\n${b}\n});`, '组 > '],
    [
      'nested',
      (b) => `describe('外', () => {\n  describe('内', () => {\n${b}\n  });\n});`,
      '外 > 内 > ',
    ],
    [
      'after a sibling',
      (b) => `describe('组', () => {\n  it('[AC-Q#2] 同组', () => {});\n${b}\n});`,
      '组 > ',
    ],
  ];
  for (const [name, wrap, prefix] of shapes) {
    const base = ptFile(wrap(ptCall(0)));
    expect(namesWholeBlock(base, PT), name).toBe(true);
    const got = compareModifiedBlocks(base, ptFile(wrap(ptCall(1))), [PT]);
    expect(got, name).toMatchObject({
      ok: true,
      outside: null,
      blocks: [{ found: true, changed: true }],
    });
    const whole = got.ok && got.blocks[0]?.found === true ? got.blocks[0].whole : undefined;
    expect(whole?.produces(`${prefix}${PT_NAME}`), name).toBe(true);
    expect(whole?.produces(PT_NAME), name).toBe(false);
  }
});

// Wrong implementation: any call with a template title accepted wherever it is → the shapes
// below would name a block; each is outside this task and must stay as before.
it('[CT-06zzzzzzzq] shapes not recognised name no whole block (the file is judged as before)', () => {
  const refused: [string, (b: string) => string][] = [
    ...['skip', 'only', 'concurrent', 'todo', 'fails'].map((m): [string, (b: string) => string] => [
      m,
      (b) => b.replace(/^it\(/, `it.${m}(`),
    ]),
    ['type arguments', (b) => b.replace(/^it\(/, 'it<object>(')],
    ['template describe', (b) => `describe(\`组 \${version}\`, () => {\n${b}\n});`],
    ['describe with a modifier', (b) => `describe.${'sk' + 'ip'}('组', () => {\n${b}\n});`],
    ['describe with options', (b) => `describe('组', { retry: 0 }, () => {\n${b}\n});`],
    ['describe title by name', (b) => `describe(path, () => {\n${b}\n});`],
    ['describe under if', (b) => `if (on) describe('组', () => {\n${b}\n});`],
    ['describe in a function', (b) => `function f() {\n  describe('组', () => {\n${b}\n  });\n}`],
    ['describe without its ;', (b) => `describe('组', () => {\n${b}\n})\nvoid 0;`],
    ['describe callback with a parameter', (b) => `describe('组', (x) => {\n${b}\n});`],
    [
      'a statement before the call in a describe',
      (b) => `describe('组', () => {\n  if (on) ${b}\n});`,
    ],
    ['in a function', (b) => `function register() {\n${b}\n}\nregister();`],
    ['in an arrow', (b) => `const register = () => {\n${b}\n};`],
    ['under if', (b) => `if (on) ${b}`],
    ['under else', (b) => `if (on) {} else ${b}`],
    ['in a bare block', (b) => `{\n${b}\n}`],
    ['in a classic for', (b) => `for (let n = 0; n < 1; n++) {\n${b}\n}`],
    ['in a for…of with let', (b) => `for (let row of [1]) {\n${b}\n}`],
    ['in a while', (b) => `while (!on) {\n${b}\n}`],
    ['labelled', (b) => `label: ${b}`],
    ['in an expression', (b) => `void ${b}`],
    ['assigned', (b) => `const t = ${b}`],
    ['without its ;', (b) => `${b.slice(0, -1)}\nvoid 0;`],
    ['title by name', (b) => `const title = \`${PT}\`;\n${b.replace(`\`${PT}\``, 'title')}`],
    ['title by a call', (b) => b.replace(`\`${PT}\``, `String(\`${PT}\`)`)],
    ['title concatenated', (b) => b.replace(`\`${PT}\``, `\`${PT}\` + ''`)],
  ];
  for (const [name, wrap] of refused) {
    const base = ptFile(wrap(ptCall(0)));
    expect(namesWholeBlock(base, PT), name).toBe(false);
    const got = compareModifiedBlocks(base, ptFile(wrap(ptCall(1))), [PT]);
    expect(got.ok && got.blocks[0]?.found, name).not.toBe(true);
  }
});

// Wrong implementation: the new kind counted apart from the others, or the head located by any
// kind → two blocks of one text, or a block that became another kind, would be taken.
it('[CT-06zzzzzzzq] one text names one block of any kind, the head keeps the base kind, a whole block is not renamed, a change besides is outside', () => {
  const base = ptFile(ptCall(0));
  const head = ptFile(ptCall(1));
  const others = [
    ptCall(1, 'test'),
    ptCall(1, 'it.each([1, 2])'),
    ptCall(1, 'test.for([1, 2])'),
    `for (const row of [1, 2]) {\n${ptCall(1)}\n}`,
    `describe('组', () => {\n${ptCall(1)}\n});`,
  ];
  for (const other of others) {
    const twiceBase = ptFile(ptCall(0), other);
    expect(namesWholeBlock(twiceBase, PT), other).toBe(false);
    expect(compareModifiedBlocks(twiceBase, head, [PT]), other).toMatchObject({
      ok: true,
      blocks: [{ found: false }],
    });
    expect(compareModifiedBlocks(base, ptFile(ptCall(1), other), [PT]), other).toMatchObject({
      ok: true,
      blocks: [{ found: false }],
    });
  }
  // The block turned into a for…of plain call or an .each table at the head: not the same block.
  for (const moved of [
    `for (const row of [1, 2]) {\n${ptCall(1)}\n}`,
    ptCall(1, 'it.each([1, 2])'),
  ]) {
    const got = compareModifiedBlocks(base, ptFile(moved), [PT]);
    expect(got.ok && got.blocks[0]?.found, moved).toBe(false);
  }
  // Renamed (retitle_to): refused as any whole block.
  const renamed = ptFile(ptCall(1, 'it', `\`[AC-Q#9] \${path}\``));
  const got = compareModifiedBlocks(base, renamed, [PT], ['[AC-Q#9] ${path}']);
  expect(got.ok && got.blocks[0]?.found).toBe(false);
  // A declaration `${…}` reads changed (outside the blocks), or a sibling changed: outside.
  const setup = compareModifiedBlocks(base, head.replace('version = 2', 'version = 3'), [PT]);
  expect(setup).toMatchObject({ ok: true, blocks: [{ found: true, changed: true }] });
  expect(setup.ok && setup.outside).toEqual(expect.stringContaining('code outside the tests'));
  const sibling = compareModifiedBlocks(base, head.replace('toBe(5)', 'toBe(6)'), [PT]);
  expect(sibling.ok && sibling.outside).toEqual(expect.stringContaining('is not declared'));
  // Next to a static entry: both found.
  const both = compareModifiedBlocks(base, head.replace('toBe(5)', 'toBe(6)'), [
    PT,
    '[AC-Q#5] 静态',
  ]);
  expect(both).toMatchObject({
    ok: true,
    outside: null,
    blocks: [
      { found: true, changed: true },
      { found: true, changed: true },
    ],
  });
});
