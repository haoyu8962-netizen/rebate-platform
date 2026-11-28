import { expect, it } from 'vitest';
import { compareOutsideChanged } from '../../../../tools/guard/lib/test-blocks.ts';
import {
  ACTIONS_BARE,
  NEW,
  NEW_HEAD,
  exemptOf,
  expectedRedFiles,
  ledger,
  mixedOf,
  modifyOf,
  outsideOf,
  reader,
  ruleTestsLeftOut,
  supportOf,
  type Ledger,
} from '../red-check-mixed-leave-out/kit.ts';

const FILE = 'test/spec/demo/wiring/app.int.test.ts';
const KIT = 'test/spec/demo/wiring/kit.ts';
const CONTROL = '[AC-DEMO#1] 启动校验';
const AS_CONST_TITLE = '[AC-DEMO#2] 绑定 %s';
const BARE_TITLE = '[AC-DEMO#3] 重查 %s';
const EXTRA_TITLE = '[AC-DEMO#4] 额外用例';
const INLINE_ROWS = "['direct', 'cached']";
const AS_CONST_ROWS = ['[AC-DEMO#2] 绑定 direct', '[AC-DEMO#2] 绑定 cached'];
const BARE_ROWS = ['[AC-DEMO#3] 重查 direct', '[AC-DEMO#3] 重查 cached'];
const ALL_ROWS = [...AS_CONST_ROWS, ...BARE_ROWS];

function inlineEach(table: string, title: string, minimum = '0'): string {
  return `it.each(${table})(${JSON.stringify(title)}, (mode) => { expect(String(mode).length).toBeGreaterThan(${minimum}); });`;
}

function plain(title: string, minimum = '0'): string {
  return `it(${JSON.stringify(title)}, () => { expect(2).toBeGreaterThan(${minimum}); });`;
}

function source(blocks: readonly string[], atHead = false, prelude = ''): string {
  return [
    "import { expect, it } from 'vitest';",
    ...(atHead ? ["import { minimum } from './threshold.ts';"] : []),
    prelude,
    ...blocks,
    '',
  ].join('\n');
}

const oldControl = plain(CONTROL);
const newControl = plain(CONTROL, 'minimum');
const asConst = inlineEach(`${INLINE_ROWS} as const`, AS_CONST_TITLE);
const bare = inlineEach(INLINE_ROWS, BARE_TITLE);
const base = source([oldControl, asConst, bare]);
const head = source([newControl, asConst, bare], true);
const readMain = reader({ [FILE]: base }, { [FILE]: head });

function declarations(rows: readonly string[] = ALL_ROWS): Ledger {
  return ledger({
    red_exempt_outside: [outsideOf(FILE)],
    modify_existing: [modifyOf(FILE, CONTROL)],
    red_exempt: rows.map((title) => exemptOf(FILE, title)),
  });
}

function expectMixedOut(read = readMain, task = declarations()) {
  expect(mixedOf([FILE], read, task)).toEqual([
    { file: FILE, tests: [CONTROL], exempt: ALL_ROWS.length, lines: expect.any(String) },
  ]);
  expect(ruleTestsLeftOut([FILE], read, task)).toMatchObject({
    expected: [],
    modifiedLeftOut: [FILE],
  });
}

function expectKept(read: ReturnType<typeof reader>, task: Ledger, context: string) {
  expect(mixedOf([FILE], read, task), context).toEqual([]);
  expect(ruleTestsLeftOut([FILE], read, task), context).toMatchObject({
    expected: [FILE],
    modifiedLeftOut: [],
  });
}

it('[AC-CT-06zzzzzzzs#10] 内联参数表各行均登记时，有无 as const 都可移出混合文件', () => {
  expect(compareOutsideChanged(base, head)).toMatchObject({
    whole: false,
    blocks: [
      { changed: true, names: [CONTROL] },
      { changed: false, inlineEach: AS_CONST_ROWS },
      { changed: false, inlineEach: BARE_ROWS },
    ],
  });
  expectMixedOut();
  expectMixedOut(
    readMain,
    ledger({
      ...declarations(),
      red_exempt_outside: [],
      modify_existing: [supportOf(FILE), modifyOf(FILE, CONTROL)],
    }),
  );
});

it('[AC-CT-06zzzzzzzs#11] 缺任一行豁免、覆盖指错文件或有用例增删挪时保留混合文件', () => {
  for (const name of ALL_ROWS) {
    expectKept(readMain, declarations(ALL_ROWS.filter((row) => row !== name)), name);
  }
  expectKept(readMain, declarations([AS_CONST_TITLE, ...BARE_ROWS]), '只登记表标题');
  expectKept(
    readMain,
    ledger({ ...declarations(), red_exempt_outside: [outsideOf(NEW)] }),
    '块外覆盖指向另一个文件',
  );
  expectKept(
    readMain,
    ledger({
      ...declarations(),
      red_exempt_outside: [],
      modify_existing: [supportOf(NEW), modifyOf(FILE, CONTROL)],
    }),
    'support 指向另一个文件',
  );
  const undeclared = ledger({ ...declarations(), modify_existing: [] });
  expectKept(readMain, undeclared, '改过的块未登记');
  const changedEach = inlineEach(INLINE_ROWS, BARE_TITLE, '1');
  const edits = [
    ['新增用例', [newControl, asConst, bare, plain(EXTRA_TITLE)], [...ALL_ROWS, EXTRA_TITLE]],
    ['删除一块', [newControl, asConst], AS_CONST_ROWS],
    ['调换两个未改的块', [newControl, bare, asConst], ALL_ROWS],
    ['未登记的参数表改了断言', [newControl, asConst, changedEach], ALL_ROWS],
  ] as const;
  for (const [label, blocks, rows] of edits) {
    const edited = reader({ [FILE]: base }, { [FILE]: source(blocks, true) });
    expectKept(edited, declarations(rows), label);
  }
  const overlapping = inlineEach("['cached', 'other']", AS_CONST_TITLE);
  const overlap = reader(
    { [FILE]: source([oldControl, asConst, overlapping]) },
    { [FILE]: source([newControl, asConst, overlapping], true) },
  );
  expectKept(overlap, declarations([...AS_CONST_ROWS, '[AC-DEMO#2] 绑定 other']), '运行全名重复');
  expectMixedOut();
});

it('[AC-CT-06zzzzzzzs#12] 未改的参数表展不开时，即使申报所有运行名也保留文件', () => {
  const templateRows = "[`dir${SUFFIX}`, 'cached'] as const";
  const uncertain = [
    ['TABLE', `const TABLE = ${INLINE_ROWS};`, AS_CONST_TITLE, AS_CONST_ROWS],
    ["[MODE, 'cached'] as const", "const MODE = 'direct';", AS_CONST_TITLE, AS_CONST_ROWS],
    [templateRows, "const SUFFIX = 'ect';", AS_CONST_TITLE, AS_CONST_ROWS],
    [
      "[{ label: 'direct' }, { label: 'cached' }]",
      '',
      '[AC-DEMO#2] 绑定 %o',
      ["[AC-DEMO#2] 绑定 { label: 'direct' }", "[AC-DEMO#2] 绑定 { label: 'cached' }"],
    ],
    [
      "[{ label: 'direct' }, { label: 'cached' }] as const",
      '',
      '[AC-DEMO#2] 绑定 %j',
      ['[AC-DEMO#2] 绑定 {"label":"direct"}', '[AC-DEMO#2] 绑定 {"label":"cached"}'],
    ],
  ] as const;
  for (const [table, prelude, title, names] of uncertain) {
    const block = inlineEach(table, title);
    const oldSource = source([oldControl, block, bare], false, prelude);
    const newSource = source([newControl, block, bare], true, prelude);
    expect(compareOutsideChanged(oldSource, newSource), table).toMatchObject({
      whole: false,
      blocks: [
        { changed: true, names: [CONTROL] },
        { changed: false, names: null, inlineEach: null },
        { changed: false, inlineEach: BARE_ROWS },
      ],
    });
    const read = reader({ [FILE]: oldSource }, { [FILE]: newSource });
    expectKept(read, declarations([...names, ...BARE_ROWS]), table);
  }
  expectMixedOut();
});

it('[AC-CT-06zzzzzzzs#13] 已有混合路径继续适用，证据与先红门禁的应跑清单一致', () => {
  const regressions = [
    [`${INLINE_ROWS} as const`, AS_CONST_TITLE, AS_CONST_ROWS, ''],
    [
      'ACTIONS',
      '[AC-DEMO#2] 绑定 %s',
      ['[AC-DEMO#2] 绑定 payout_account_change', '[AC-DEMO#2] 绑定 phone_change'],
      "import { ACTIONS } from './kit.ts';",
    ],
  ] as const;
  const files = [FILE, NEW];
  for (const [table, title, rows, prelude] of regressions) {
    const oldSource = source([oldControl, inlineEach(table, title)], false, prelude);
    const newSource = source([oldControl, inlineEach(table, title, 'minimum')], true, prelude);
    const baseTree = { [FILE]: oldSource, [KIT]: ACTIONS_BARE };
    const headTree = { [FILE]: newSource, [KIT]: ACTIONS_BARE, [NEW]: NEW_HEAD };
    const read = reader(baseTree, headTree);
    const task = ledger({
      red_exempt_outside: [outsideOf(FILE)],
      modify_existing: rows.map((name) => modifyOf(FILE, name)),
      red_exempt: [exemptOf(FILE, CONTROL)],
    });
    const mixedFiles = mixedOf(files, read, task).map((entry) => entry.file);
    const evidence = expectedRedFiles(files, read, task, task.modify_existing);
    const red = ruleTestsLeftOut(files, read, task);
    expect(mixedFiles, table).toEqual([FILE]);
    expect(evidence, table).toEqual([NEW]);
    expect(red.expected, table).toEqual(evidence);
  }

  const read = reader({ [FILE]: base }, { [FILE]: head, [NEW]: NEW_HEAD });
  const lacksOneRow = declarations(ALL_ROWS.slice(1));
  const cases = [
    [lacksOneRow, files],
    [declarations(), [NEW]],
  ] as const;
  for (const [task, wanted] of cases) {
    const evidence = expectedRedFiles(files, read, task, task.modify_existing);
    expect(evidence).toEqual(wanted);
    expect(ruleTestsLeftOut(files, read, task).expected).toEqual(evidence);
  }
});
