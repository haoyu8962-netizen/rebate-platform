import { expect, it } from 'vitest';
import {
  compareModifiedBlocks,
  compareTestFileRows,
  forOfRows,
  namesWholeBlock,
} from '../../../../tools/guard/lib/test-blocks.ts';
import type { ModifyExistingBlockDeclaration } from '../../../../tools/lib/task-file.ts';
import {
  judge,
  ledger,
  modifiedOnlyFiles,
  modifyOf,
  reader,
  ruleTestsLeftOut,
} from '../red-check-mixed-leave-out/kit.ts';

const FILE = 'test/spec/demo/nested-loop.test.ts';
const TITLE = '[AC-DEMO#2] ${ scene } 的 \\u67e5询模式 ${mode}';
const SCENES = "['admin', 'reader']";
const MODES = "['direct', 'cached']";
const OUTER = `const scene of ${SCENES}`;
const INNER = `const mode of ${MODES}`;
const STABLE = '[AC-DEMO#1] 原有静态用例';
const NEW = '[AC-DEMO#3] 新增静态用例';
const REPORT_NAMES = [
  '[AC-DEMO#2] admin 的 查询模式 direct',
  '[AC-DEMO#2] admin 的 查询模式 cached',
  '[AC-DEMO#2] reader 的 查询模式 direct',
  '[AC-DEMO#2] reader 的 查询模式 cached',
];
const ENTRY = {
  ...modifyOf(FILE, TITLE),
  ruling: 'D10-3817',
  note: '提高查询模式断言的下限，场景和模式表沿用原值。',
};
const DESCRIBE = 'desc' + 'ribe';

function call(title: string, minimum: number, callee = 'it', value = 'mode.length'): string {
  return `${callee}(${title}, () => { expect(${value}).toBeGreaterThan(${minimum}); });`;
}

function template(title: string): string {
  return `\`${title}\``;
}

function loop(header: string, ...body: string[]): string {
  return `for (${header}) {\n${body.join('\n')}\n}`;
}

function nested(block: string): string {
  return loop(OUTER, loop(INNER, block));
}

function source(...body: string[]): string {
  return [`import { ${DESCRIBE}, expect, it, test } from 'vitest';`, ...body, ''].join('\n');
}

const before = call(template(TITLE), 0);
const after = call(template(TITLE), 1);
const stable = call(JSON.stringify(STABLE), 0, 'it', '1');
const added = call(JSON.stringify(NEW), 0, 'it', '2');
const base = source(stable, nested(before));
const head = source(stable, nested(after));

function leftOut(
  beforeSource: string,
  afterSource: string,
  declaration: ModifyExistingBlockDeclaration = ENTRY,
) {
  const read = reader({ [FILE]: beforeSource }, { [FILE]: afterSource });
  return ruleTestsLeftOut([FILE], read, ledger({ modify_existing: [declaration] }));
}

function expectNestedLeftOut(beforeSource = base, afterSource = head, title = TITLE) {
  expect(leftOut(beforeSource, afterSource, { ...ENTRY, test: title })).toMatchObject({
    expected: [],
    modifiedLeftOut: [FILE],
  });
}

it('[AC-CT-06zzzzzzzs#1] 两层内联表只改最内层 it 时按模板原文登记并移出文件', () => {
  expect(namesWholeBlock(base, TITLE)).toBe(true);
  const compared = compareModifiedBlocks(base, head, [TITLE]);
  expect(compared).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ test: TITLE, found: true, before, after, changed: true, whole: { head: 1 } }],
  });
  const block = compared.ok ? compared.blocks[0] : undefined;
  const whole = block?.found === true ? block.whole : undefined;
  for (const name of REPORT_NAMES) expect(whole?.produces(name), name).toBe(true);
  expect(whole?.produces(STABLE)).toBe(false);
  expect(compareModifiedBlocks(base, base, [TITLE])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ test: TITLE, found: true, changed: false, whole: { head: 1 } }],
  });
  expect(leftOut(base, base).expected).toEqual([FILE]);
  expectNestedLeftOut();
});

const NAMED_SCENES = "const SCENES = [{ scene: 'admin', opener: true }];";
const NAMED_MODES = `const MODES = ${MODES};`;
const NAMED_LOCALES = "const LOCALES = [['zh', 'CN'], ['en', 'US']];";
const OBJECT = 'const { scene, opener } of SCENES';
const NAMED_INNER = 'const mode of MODES';
const TUPLE = 'const [locale, region] of LOCALES';

function namedChain(block: string, threeLayers: boolean): string {
  const inner = threeLayers ? loop(NAMED_INNER, loop(TUPLE, block)) : loop(NAMED_INNER, block);
  return source(NAMED_SCENES, NAMED_MODES, NAMED_LOCALES, loop(OBJECT, ';', inner, ';'));
}

it('[AC-CT-06zzzzzzzs#2] 两层具名表接受对象解构，三层链也接受只含标识符的数组解构', () => {
  for (const threeLayers of [false, true]) {
    const title = threeLayers ? TITLE + ' ${locale}-${region}' : TITLE;
    const value = threeLayers ? '`${opener}-${locale}-${region}`.length' : 'String(opener).length';
    const oldBlock = call(template(title), 0, 'test', value);
    const newBlock = call(template(title), 1, 'test', value);
    const oldSource = namedChain(oldBlock, threeLayers);
    const newSource = namedChain(newBlock, threeLayers);
    expect(namesWholeBlock(oldSource, title), title).toBe(true);
    expect(compareModifiedBlocks(oldSource, newSource, [title]), title).toMatchObject({
      ok: true,
      outside: null,
      blocks: [
        {
          test: title,
          found: true,
          before: oldBlock,
          after: newBlock,
          changed: true,
          whole: { head: 0 },
        },
      ],
    });
    expectNestedLeftOut(oldSource, newSource, title);
  }
});

it('[AC-CT-06zzzzzzzs#3] 每层循环头和具名表声明的改动仍使整文件重判', () => {
  const title = TITLE + ' ${locale}-${region}';
  const headers = [OBJECT, NAMED_INNER, TUPLE];
  const withSlices = (body: string) =>
    headers.reduce((text, header) => text.replace(header, `${header}.slice(0)`), body);
  const oldSource = withSlices(namedChain(call(template(title), 0), true));
  const newSource = withSlices(namedChain(call(template(title), 1), true));
  const declaration = { ...ENTRY, test: title };
  const edits: Array<readonly [string, string]> = [
    ...headers.map((header) => [`${header}.slice(0)`, `${header}.slice(1)`] as const),
    [NAMED_SCENES, NAMED_SCENES.replace('admin', 'admiN')],
    [NAMED_MODES, NAMED_MODES.replace('direct', 'direcT')],
    [NAMED_LOCALES, NAMED_LOCALES.replace('CN', 'Cn')],
  ];
  for (const [original, replacement] of edits) {
    const changed = newSource.replace(original, replacement);
    expect(compareTestFileRows(oldSource, changed, [title]), original).toMatchObject({
      whole: true,
      outside: true,
    });
    expect(compareModifiedBlocks(oldSource, changed, [title]), original).toMatchObject({
      ok: true,
      outside: expect.any(String),
    });
    expect(leftOut(oldSource, changed, declaration), original).toMatchObject({
      expected: [FILE],
      modifiedLeftOut: [],
    });
  }
  expectNestedLeftOut(oldSource, newSource, title);
});

const INVALID_BINDINGS = [
  'const { scene = "admin" } of SCENES',
  'const { scene: { label } } of SCENES',
  'const { scene: label } of SCENES',
  'const { scene, ...rest } of SCENES',
  'const { ["scene"]: label } of SCENES',
  'const [locale = "zh", region] of LOCALES',
  'const [[locale], region] of LOCALES',
  'const [locale, ...rest] of LOCALES',
];

it('[AC-CT-06zzzzzzzs#4] 拒绝不合形的循环链、末层调用和解构绑定', () => {
  const modifier = 'sk' + 'ip';
  const suite = (body: string) => `${DESCRIBE}('分组', () => {\n${body}\n});`;
  const invalid = [
    (block: string) => loop(OUTER, 'void scene;', loop(INNER, block)),
    (block: string) => loop(OUTER, loop(INNER, block), 'void scene;'),
    (block: string) => loop(OUTER, loop(INNER, block), loop(INNER, 'void mode;')),
    (block: string) => loop(OUTER, loop(INNER, suite(block))),
    (block: string) => loop(OUTER, loop(INNER, suite(''), block)),
    (block: string) => suite(nested(block)),
    (block: string) => `if (true) ${nested(block)}`,
    (block: string) => loop(OUTER, loop(INNER.replace('const', 'let'), block)),
    (block: string) => loop(OUTER, loop(INNER, block, 'while (false) {}')),
    (block: string) => loop(OUTER, loop(INNER, block, stable)),
    (block: string) => loop(OUTER, loop(INNER, block.slice(0, -1))),
    (block: string) => loop(OUTER, loop(INNER, `it.${modifier}(${block.slice(3)}`)),
    ...INVALID_BINDINGS.map(
      (binding) => (block: string) => loop(OUTER, loop(binding, loop(INNER, block))),
    ),
  ];
  for (const wrap of invalid) {
    const oldSource = source(NAMED_SCENES, NAMED_LOCALES, wrap(before));
    const newSource = source(NAMED_SCENES, NAMED_LOCALES, wrap(after));
    expect(namesWholeBlock(oldSource, TITLE), oldSource).toBe(false);
    expect(compareModifiedBlocks(oldSource, newSource, [TITLE]), oldSource).toMatchObject({
      ok: true,
      blocks: [{ test: TITLE, found: false }],
    });
    expect(leftOut(oldSource, newSource).expected, oldSource).toEqual([FILE]);
  }
  expectNestedLeftOut();
});

it('[AC-CT-06zzzzzzzs#5] 模板原文差一个字符或在基线及头提交命中多个块时拒绝', () => {
  const mismatch = TITLE.replace('${ scene }', '${ scene}');
  expect(namesWholeBlock(base, mismatch)).toBe(false);
  expect(compareModifiedBlocks(base, head, [mismatch])).toMatchObject({
    ok: true,
    blocks: [{ test: mismatch, found: false }],
  });
  const missing = { ok: true, blocks: [{ test: TITLE, found: false }] };
  const retitled = head.replace(TITLE, mismatch);
  expect(compareModifiedBlocks(base, retitled, [TITLE])).toMatchObject(missing);
  const duplicates = [
    nested(after),
    loop(INNER, after),
    call(template(TITLE), 1, "it.each(['direct'])"),
    call(template(TITLE), 1, "test.for(['direct'])"),
    call(template(TITLE), 1, 'test'),
  ];
  for (const duplicate of duplicates) {
    expect(namesWholeBlock(base + duplicate, TITLE), duplicate).toBe(false);
    for (const [oldSource, newSource] of [
      [base + duplicate, head],
      [base, head + duplicate],
    ] as const) {
      expect(compareModifiedBlocks(oldSource, newSource, [TITLE]), duplicate).toMatchObject({
        ok: true,
        blocks: [{ test: TITLE, found: false, reason: expect.stringMatching(/2 test blocks/) }],
      });
      expect(leftOut(oldSource, newSource).expected, duplicate).toEqual([FILE]);
    }
  }
  expectNestedLeftOut();
});

it('[AC-CT-06zzzzzzzs#6] 嵌套模板登记只接受 rule_change 与非空 note', () => {
  const { note, ...withoutNote } = ENTRY;
  const invalid = [
    [{ ...ENTRY, reason: 'flake_fix' }, /rule_change/],
    [{ ...ENTRY, reason: 'tighten_only' }, /rule_change/],
    [
      { ...ENTRY, reason: 'ruling_correction', overturned: 'D10-3814', basis: '规划/11 §4.3' },
      /rule_change/,
    ],
    [withoutNote as ModifyExistingBlockDeclaration, /note/],
    [{ ...ENTRY, note: ' \t ' }, /note/],
  ] as const satisfies readonly (readonly [ModifyExistingBlockDeclaration, RegExp])[];
  for (const [declaration, reason] of invalid) {
    expect(leftOut(base, head, declaration).expected).toEqual([FILE]);
    const outcome = judge(
      [FILE],
      reader({ [FILE]: base }, { [FILE]: head }),
      ledger({ modify_existing: [declaration] }),
      { [FILE]: [[STABLE, 'passed'], ...REPORT_NAMES.map((name) => [name, 'failed'] as const)] },
    );
    expect(outcome.result.problems).toContainEqual({
      file: FILE,
      test: TITLE,
      reason: expect.stringMatching(reason),
    });
  }
  expect(leftOut(base, head, { ...withoutNote, note })).toMatchObject({
    expected: [],
    modifiedLeftOut: [FILE],
  });
});

it('[AC-CT-06zzzzzzzs#7] 嵌套链只按模板整块登记，表中一行变化也不能按展开名登记', () => {
  const rowChanged = base.replace('cached', 'buffered');
  const rowName = '[AC-DEMO#2] admin 的 查询模式 buffered';
  expect(forOfRows(base, rowChanged)).toBeNull();
  expect(forOfRows(base, base, [], true)).toBeNull();
  expect(compareModifiedBlocks(base, rowChanged, [rowName])).toMatchObject({
    ok: true,
    blocks: [{ test: rowName, found: false }],
  });
  expectNestedLeftOut();
});

it('[AC-CT-06zzzzzzzs#8] 原有单层循环、普通模板、参数表和静态标题的登记继续适用', () => {
  const single = '[AC-DEMO#4] 断言模式 ${mode}';
  const plain = '[AC-DEMO#5] 普通模板 ${mode}';
  const eachRow = '[AC-DEMO#6] each direct';
  const eachWhole = '[AC-DEMO#7] each %o';
  const forRow = '[AC-DEMO#8] for direct';
  const forWhole = '[AC-DEMO#9] for %j';
  function parameterized(title: string, callee: string) {
    return (n: number) => source(call(JSON.stringify(title), n, callee, '1'));
  }
  const named = (n: number) => source(NAMED_MODES, loop(NAMED_INNER, call(template(single), n)));
  const routes = [
    [single, true, named],
    [single, true, (n: number) => source(loop(INNER, call(template(single), n)))],
    [plain, true, (n: number) => source("const mode = 'direct';", call(template(plain), n))],
    [eachRow, false, parameterized('[AC-DEMO#6] each %s', "it.each(['direct'])")],
    [eachWhole, true, parameterized(eachWhole, 'it.each([{ value: 1 }])')],
    [forRow, false, parameterized('[AC-DEMO#8] for %s', "test.for(['direct'])")],
    [forWhole, true, parameterized(forWhole, 'test.for([{ value: 1 }])')],
    [STABLE, false, (n: number) => source(call(JSON.stringify(STABLE), n, 'it', '1'))],
  ] as const;
  for (const [title, whole, makeSource] of routes) {
    const oldSource = makeSource(0);
    const newSource = makeSource(1);
    const read = reader({ [FILE]: oldSource }, { [FILE]: newSource });
    expect(namesWholeBlock(oldSource, title), title).toBe(whole);
    expect(modifiedOnlyFiles([FILE], read, [{ ...ENTRY, test: title }]), title).toEqual([
      { file: FILE, tests: [title] },
    ]);
  }
  const oldRow = source(loop(INNER, call(template(single), 0)));
  const newRow = oldRow.replace('cached', 'buffered');
  const rowTitle = '[AC-DEMO#4] 断言模式 buffered';
  expect(compareModifiedBlocks(oldRow, newRow, [rowTitle])).toMatchObject({
    ok: true,
    outside: null,
    blocks: [{ test: rowTitle, found: true, changed: true }],
  });
  expectNestedLeftOut();
});

it('[AC-CT-06zzzzzzzs#9] 登记不合形的链时仍逐条判，未改用例沿用 CT-06p 豁免', () => {
  const run = (wrap: (block: string) => string) =>
    judge(
      [FILE],
      reader(
        { [FILE]: source(stable, wrap(before)) },
        { [FILE]: source(stable, wrap(after), added) },
      ),
      ledger({ modify_existing: [ENTRY] }),
      {
        [FILE]: [
          [STABLE, 'passed'],
          ...REPORT_NAMES.map((name) => [name, 'passed'] as const),
          [NEW, 'failed'],
        ],
      },
    );

  const { expected, result } = run((block) => loop(OUTER, 'void scene;', loop(INNER, block)));
  expect(expected).toEqual([FILE]);
  expect(result.ok).toBe(false);
  expect(result.red).toEqual([`${FILE} > ${NEW}`]);
  expect(result.exempt?.map((entry) => entry.test)).toEqual([STABLE]);
  expect(result.problems).toEqual([
    { file: FILE, test: TITLE, reason: expect.stringMatching(/does not apply/) },
    ...REPORT_NAMES.map((name) => ({
      file: FILE,
      test: name,
      reason: expect.stringMatching(/green on the skeleton/),
    })),
  ]);

  const valid = run(nested);
  expect(valid.expected).toEqual([FILE]);
  expect(valid.result.problems).toEqual([]);
  expect(valid.result.ok).toBe(true);
  expect(valid.result.red).toEqual([`${FILE} > ${NEW}`]);
  const modified = valid.result.exempt?.filter((entry) => entry.modified);
  expect(modified?.map((entry) => entry.test)).toEqual(REPORT_NAMES);
});

it('[AC-CT-06zzzzzzzs#10] 三层链逐层检查循环头并允许外层和中间层的空语句', () => {
  const title = '[AC-DEMO#10] 三层循环 ${name}';
  const declaration = { ...ENTRY, test: title };
  const oldBlock = call(template(title), 0, 'it', '2');
  const newBlock = call(template(title), 1, 'it', '2');
  const headers = [OUTER, 'const index of [0]', INNER];
  const invalidHeaders = [
    'let item of [0]',
    'var item of [0]',
    'const item in [0]',
    ...INVALID_BINDINGS,
  ];
  const validBindings = ['const { a, b } of [{ a: 1, b: 2 }]', 'const [a, b] of [[1, 2]]'];

  function threeLayerSource(
    block: string,
    depth: number,
    wrap: (header: string, body: string) => string,
  ): string {
    const chain = headers.reduceRight(
      (body, header, index) => (index === depth ? wrap(header, body) : loop(header, body)),
      block,
    );
    return source('const name = "三层";', NAMED_SCENES, NAMED_LOCALES, chain);
  }

  function expectAccepted(depth: number, wrap: (header: string, body: string) => string) {
    const oldSource = threeLayerSource(oldBlock, depth, wrap);
    const newSource = threeLayerSource(newBlock, depth, wrap);
    expect(namesWholeBlock(oldSource, title), oldSource).toBe(true);
    expect(compareModifiedBlocks(oldSource, newSource, [title]), oldSource).toMatchObject({
      ok: true,
      outside: null,
      blocks: [{ test: title, found: true, changed: true, whole: { head: 0 } }],
    });
    expect(leftOut(oldSource, newSource, declaration), oldSource).toMatchObject({
      expected: [],
      modifiedLeftOut: [FILE],
    });
  }

  for (const [depth] of headers.entries()) {
    for (const header of invalidHeaders) {
      const wrap = (_header: string, body: string) => loop(header, body);
      const oldSource = threeLayerSource(oldBlock, depth, wrap);
      const newSource = threeLayerSource(newBlock, depth, wrap);
      expect(namesWholeBlock(oldSource, title), oldSource).toBe(false);
      expect(compareModifiedBlocks(oldSource, newSource, [title]), oldSource).toMatchObject({
        ok: true,
        blocks: [{ test: title, found: false }],
      });
      expect(leftOut(oldSource, newSource, declaration), oldSource).toMatchObject({
        expected: [FILE],
        modifiedLeftOut: [],
      });
    }
    for (const header of validBindings) {
      expectAccepted(depth, (_header, body) => loop(header, body));
    }
  }

  for (const depth of [0, 1]) {
    expectAccepted(depth, (header, body) => loop(header, ';', body, ';'));
  }
});
