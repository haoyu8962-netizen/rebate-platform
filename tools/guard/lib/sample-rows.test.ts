// Unit tests of sample-rows.ts (CT-06samples): the implementer's own cases next to the rule tests
// in test/spec/ci/modify-existing-support/samples.test.ts. A refused addition is one that stays in
// the text, so that the unchanged rules judge it.
import { expect, it } from 'vitest';
import { withoutAddedSamples } from './sample-rows.ts';
import { compareSupportFile, tokenize } from './test-blocks.ts';

const FILE = 'test/spec/content/switch-read/kit.ts';

const GROUPS = [
  "import { expect, it } from 'vitest';",
  "const platforms = ['jd', 'pdd', 'taobao'];",
  'const groups: readonly Group[] = [',
  '  {',
  "    prefix: 'convert.off_reason',",
  '    suffixes: platforms,',
  "    options: ['not_launched', 'maintenance'],",
  '  },',
  "  { prefix: 'payout.channel_enabled', suffixes: channels, permission: 'switch.payout' },",
  "  { prefix: 'credit.enabled', suffixes: platforms, default: false },",
  "  { prefix: 'watch.enabled', suffixes: platforms, default: false },",
  '];',
  "it('[AC-T9-01#1] lists', () => {",
  '  expect(render()).toEqual(groups);',
  '});',
  '',
].join('\n');
const WATCH = "  { prefix: 'watch.enabled'";
const GROUP = "  { prefix: 'campaign.open.enabled', suffixes: platforms, default: false },\n";

const PAIRS =
  "const rows = [\n  ['credit.enabled', false],\n  ['watch.enabled', false],\n] as const;\n";
const PAIR = "  ['campaign.open.enabled', false],\n";
const addPair = (row: string, base = PAIRS): string =>
  base.replace('] as const', `${row}] as const`);

const REGISTRY = [
  'function entry(pattern: string, sample: string, type: Type, extra: { a?: boolean } = {}): Row {',
  '  return { pattern, sample, type, a: extra.a ?? true, ...unset(pattern) };',
  '}',
  'export const EXPECTED: readonly Row[] = [',
  "  entry('convert.off_reason.<platform>', 'convert.off_reason.pdd', { kind: 'enum' }, ALL),",
  "  entry('agent.model_route', 'agent.model_route', BOOL, ALL, { a: false }),",
  "  entry('credit.enabled.<platform>', 'credit.enabled.taobao', BOOL, ALL),",
  '];',
  '',
].join('\n');
const ENTRY =
  "  entry('campaign.open.enabled.<platform>', 'campaign.open.enabled.jd', BOOL, ALL),\n";
const addEntry = (row: string, base = REGISTRY): string => base.replace('\n];', `\n${row}];`);

const texts = (source: string): string[] => tokenize(source).map((t) => t.text);

/** The addition is proven: what is left is the base, and the unchanged rules take it. */
function taken(before: string, after: string, file = FILE): void {
  expect(after).not.toBe(before);
  const rest = withoutAddedSamples(file, before, after);
  expect(texts(rest)).toEqual(texts(before));
  expect(compareSupportFile(before, rest)).toMatchObject({
    ok: true,
    blocks: [],
    assertions: [],
    tokens: [],
  });
}

/** The addition is not proven: the text is left as it is. */
function left(before: string, after: string, file = FILE): void {
  expect(after).not.toBe(before);
  expect(withoutAddedSamples(file, before, after), after).toBe(after);
}

it('[AC-CT-06samples-UNIT#1] rows in the form of an existing object, tuple or constructor row are taken out, several at once and with comments', () => {
  taken(GROUPS, GROUPS.replace(WATCH, GROUP + WATCH));
  const two = GROUP + GROUP.replace('open', 'collect');
  taken(GROUPS, GROUPS.replace(WATCH, `  // new samples: ], 'x'\n${two}${WATCH}`));
  taken(PAIRS, addPair(PAIR));
  taken(PAIRS, PAIRS.replace("  ['credit", `${PAIR}  ['credit`));
  taken(REGISTRY, addEntry(ENTRY));
  const long =
    "  entry(\n    'campaign.open.enabled.<platform>',\n    'campaign.open.enabled.jd',\n    BOOL,\n    ALL,\n  ),\n";
  taken(REGISTRY, addEntry(long));
  const short = "const rows = [['a.on', x]] as const;\n";
  taken(short, addPair(", ['b.on', x]", short));
});

it('[AC-CT-06samples-UNIT#2] an existing row removed, changed or moved, or another name, type or ending, leaves the text as it is', () => {
  const more = addPair(PAIR);
  left(PAIRS, more.replace("  ['credit.enabled', false],\n", ''));
  left(PAIRS, more.replace("['credit.enabled', false]", "['credit.enabled', true]"));
  const first = "  ['credit.enabled', false],\n";
  left(PAIRS, addPair(first + PAIR, PAIRS.replace(first, '')));
  left(PAIRS, more.replace('const rows', 'const others'));
  left(PAIRS, more.replace(' as const', ''));
  const groups = GROUPS.replace(WATCH, GROUP + WATCH);
  left(GROUPS, groups.replace('readonly Group[]', 'readonly Other[]'));
});

it('[AC-CT-06samples-UNIT#3] another value, field, key or number of values, a repeated key and a key that is no plain name are not samples', () => {
  for (const row of [
    "  ['campaign.open.enabled', true],\n",
    "  ['campaign.open.enabled'],\n",
    "  ['campaign.open.enabled', false, false],\n",
    "  ['watch.enabled', false],\n",
    PAIR + PAIR,
    "  ['Campaign open', false],\n",
    "  ['campaign\\x2eopen', false],\n",
    '  [name, false],\n',
    "  'campaign.open.enabled',\n",
    "  { key: 'campaign.open.enabled', value: false },\n",
  ]) {
    left(PAIRS, addPair(row));
  }
  for (const row of [
    GROUP.replace('prefix', 'name'),
    GROUP.replace('false', 'false, extra: true'),
    GROUP.replace('platforms', 'channels'),
  ]) {
    left(GROUPS, GROUPS.replace(WATCH, row + WATCH));
  }
  // The second string follows the first one, or stays.
  for (const sample of ['campaign.shut.enabled.jd', 'credit.enabled.jd']) {
    left(REGISTRY, addEntry(ENTRY.replace('campaign.open.enabled.jd', sample)));
  }
  const noted = "const rows = [\n  ['a.on', 'config item'],\n] as const;\n";
  left(noted, addPair("  ['b.on', 'other item'],\n", noted));
  taken(noted, addPair("  ['b.on', 'config item'],\n", noted));
});

it('[AC-CT-06samples-UNIT#4] expressions, spreads, templates and calls are no data, even when an existing row has them', () => {
  const values = ['pick()', '!on', 'on || off', '() => on', 'a.b', 'list[0]', '`x`', '...on', '1'];
  for (const value of values) {
    const base = `const rows = [\n  ['a.on', ${value}],\n] as const;\n`;
    left(base, addPair(`  ['b.on', ${value}],\n`, base));
  }
  left(PAIRS, addPair('  ...extra,\n'));
  left(PAIRS, addPair("  ['b.on', false].concat(x),\n"));
  left(PAIRS, addPair("  ,['b.on', false],\n"));
  // A row whose key is not known hides a repeated key.
  const spread = "const rows = [\n  ...extra,\n  ['a.on', false],\n] as const;\n";
  left(spread, addPair(PAIR, spread));
});

it('[AC-CT-06samples-UNIT#5] a constructor row needs the one function of the file that only returns an object', () => {
  for (const [from, to] of [
    ['  return {', '  run();\n  return {'],
    ['function entry', 'async function entry'],
    ['function entry', 'function other'],
    ['a: extra.a ?? true', 'a: expect(extra.a)'],
  ] as const) {
    const base = REGISTRY.replace(from, to);
    expect(base).not.toBe(REGISTRY);
    left(base, addEntry(ENTRY, base));
  }
  left(REGISTRY, addEntry(ENTRY.replace('entry(', 'other(')));
  left(REGISTRY, addEntry(ENTRY.replace('BOOL, ALL', 'ALL, BOOL')));
});

it('[AC-CT-06samples-UNIT#6] only a read-only top-level list counts: no nested, mutable, indexed or .each list, no call argument', () => {
  const bodies: ((rows: string) => string)[] = [
    (rows) => `const rows = [\n${rows}];\n`,
    (rows) => `let rows = [\n${rows}] as const;\n`,
    (rows) => `function f() {\n  const rows = [\n${rows}] as const;\n}\n`,
    (rows) => `check([\n${rows}] as const);\n`,
    (rows) => `const rows = [\n${rows}] as const;\nconst last = rows[1];\n`,
    (rows) => `const rows = [\n${rows}] as const;\nit.each(rows)('%# %s', run);\n`,
    (rows) => `const rows = [\n${rows}] as const;\nit.each<Row>([...rows])('%# %s', run);\n`,
    (rows) => `const text = \`const rows = [\n${rows}] as const;\`;\n`,
    (rows) => `/* const rows = [\n${rows}] as const; */\n`,
  ];
  for (const body of bodies) {
    left(body("  ['a.on', off],\n"), body("  ['a.on', off],\n  ['b.on', off],\n"));
  }
});

it('[AC-CT-06samples-UNIT#7] money and attribution files, lists and rows, and paths outside test/spec, keep the old rules', () => {
  for (const file of [
    'test/spec/commission/calc/kit.ts',
    'test/spec/orders/match/kit.ts',
    'test/spec/content/payout.test.ts',
    'test/spec/content/refund-list.test.ts',
    'test/properties/catalog/kit.ts',
    'test/replay/campaign/kit.ts',
    'test/acceptance/content/list.test.ts',
    'tools/guard/lib/kit.ts',
    'test/spec/content/kit.tsx',
  ]) {
    left(PAIRS, addPair(PAIR), file);
  }
  for (const key of ['payout.enabled', 'order_sync.mode', 'pay.enabled', 'x.amount_fen', 'x.fee']) {
    left(PAIRS, addPair(`  ['${key}', false],\n`));
  }
  taken(PAIRS, addPair("  ['feedback.enabled', false],\n"));
  // The row's other values and the list's name count too.
  const row = "  { prefix: 'x.enabled', suffixes: channels, permission: 'switch.payout' },\n";
  left(GROUPS, GROUPS.replace(WATCH, row + WATCH));
  const named = PAIRS.replace('rows', 'payoutRows');
  left(named, addPair(PAIR, named));
});

it('[AC-CT-06samples-UNIT#11] a plain .ts rule test is in scope too, but no attribution row, .tsx, funds, order, permission or unknown path', () => {
  for (const file of [
    'test/spec/frontend/admin-messages/fixtures.ts',
    'test/spec/frontend/h5-help/fixtures.ts',
  ]) {
    taken(PAIRS, addPair(PAIR), file);
    left(PAIRS, addPair(PAIR.replace('campaign.open.enabled', 'order.attribution')), file);
  }
  for (const file of [
    'test/spec/frontend/admin-messages/fixtures.tsx',
    'test/spec/frontend/admin-messages/refund.ts',
    'test/spec/frontend/admin-messages-permission/fixtures.ts',
    'test/spec/frontend/admin-orders/fixtures.ts',
    'test/spec/frontend/admin-unknown/fixtures.ts',
    'apps/admin/src/pages/messages/model.test.ts',
    'ops/tasks/CT-06samples.yaml',
  ]) {
    left(PAIRS, addPair(PAIR), file);
  }
});

it('[AC-CT-06samples-UNIT#9] beside the switch lists an unknown, new or neighbouring path keeps the old rules', () => {
  for (const file of [
    'test/spec/content/kill-switches/list.int.test.ts',
    'test/spec/content/kill-switches-unset/list.int.test.ts',
    'test/spec/content/agent-switch-unset/registry.test.ts',
    'test/spec/frontend/admin-kill-switches/fixtures.ts',
    'test/spec/frontend/admin-kill-switches-unset/list.test.ts',
  ]) {
    taken(PAIRS, addPair(PAIR), file);
  }
  for (const file of [
    'test/spec/growth/backfill-claims/kit.ts',
    'test/spec/contracts/pay-admin-http/kit.ts',
    'test/spec/unknown-module/kit.ts',
    'test/spec/unknown-module/kill-switches/kit.ts',
    'test/spec/content/new-list/kit.ts',
    'test/spec/content/config/kit.ts',
    'test/spec/content/kill-switches-grants/kit.ts',
    'test/spec/content/kill-switches/nested/kit.ts',
    'test/spec/frontend/admin-kill-switches/permission.test.ts',
    'test/spec/frontend/h5-account-switch/kit.ts',
    'test/replay/content/kill-switches/kit.ts',
  ]) {
    left(PAIRS, addPair(PAIR), file);
  }
});

it('[AC-CT-06samples-UNIT#10] in scope, a new money or attribution row is refused in every form, and existing ones do not block an ordinary row', () => {
  for (const key of ['payout.new', 'order.attribution']) {
    left(PAIRS, addPair(PAIR.replace('campaign.open.enabled', key)));
    left(GROUPS, GROUPS.replace(WATCH, GROUP.replace('campaign.open.enabled', key) + WATCH));
    left(REGISTRY, addEntry(ENTRY.replaceAll('campaign.open.enabled', key)));
  }
  const old = addPair("  ['payout.new', false],\n  ['order.attribution', false],\n");
  taken(old, addPair(PAIR, old));
});

it('[AC-CT-06samples-UNIT#12] a new credit, attribution, invitation or permission row is refused in every form', () => {
  for (const key of [
    'credit.enabled.jd',
    'credit.batch',
    'attr_code',
    'relation_id',
    'growth.invite_bind.enabled',
    'invite.enabled',
    'permission.grant',
  ]) {
    left(PAIRS, addPair(PAIR.replace('campaign.open.enabled', key)));
    left(GROUPS, GROUPS.replace(WATCH, GROUP.replace('campaign.open.enabled', key) + WATCH));
    left(REGISTRY, addEntry(`  entry('${key}', '${key}', BOOL, ALL),\n`));
  }
  const old = addPair("  ['attr_code', false],\n  ['growth.invite_bind.enabled', false],\n");
  taken(old, addPair(PAIR, old));
});

it('[AC-CT-06samples-UNIT#13] a list whose rows are read by position keeps the old rules, one read row by row does not', () => {
  for (const use of [
    'const first = rows.at(0);',
    'const pairs = Array.from(rows.entries());',
    'const pairs = Object.entries(rows);',
    'const lines = rows.map((row, index) => [index, row]);',
    'const lines = rows.map(([key], index) => ({ key, count: [1, 2][index] }));',
    'const lines = rows.map((...args) => args);',
    'const lines = rows.map(numbered);',
    'const first = rows.map((row) => row)[0];',
    'const first = rows.filter((row) => row).at(0);',
    'const first = [...rows][0];',
    'const [first] = rows;',
    'const [first] = rows.map(([key]) => key);',
    'const [first]: string[] = rows.map(([key]) => key);',
    'const [first] = rows.flatMap(([key]) => [key]);',
    'const [first] = rows.filter((row) => row);',
    'const [first] = [...rows].map(([key]) => key);',
    'let first;\n[first] = rows.map(([key]) => key);',
    'const alias = rows;',
    'const text = `${rows.at(0)}`;',
    'it.each(rows.map((row) => row))("%# %s", run);',
  ]) {
    const base = `${PAIRS}${use}\n`;
    left(base, addPair(PAIR, base));
  }
  for (const use of [
    'const keys = rows.flatMap(([key, off]) => platforms.map((name) => [key, name, off]));',
    'const keys = rows.map((row) => row).filter((row) => row);',
    'const keys = rows.map(row => row);',
    'const keys = rows.map(([key]) => key);',
    'const keys: string[] = rows.map(([key]) => key);',
    'const [key] = rows.find(([name]) => name === wanted);',
    'function all() {\n  return [...rows, ...others];\n}',
    'for (const row of rows) run(row);',
    'type Pair = (typeof rows)[number];',
    'type Pair = typeof rows[number];',
  ]) {
    const base = `${PAIRS}${use}\n`;
    taken(base, addPair(PAIR, base));
  }
});

it('[AC-CT-06samples-UNIT#14] an object row counts only when its first field is its one key field', () => {
  const list = (row: string): string => `const rows = [\n${row}] as const;\n`;
  for (const [old, added] of [
    ["{ label: 'old', key: 'a' }", "{ label: 'new', key: 'a' }"],
    ["{ prefix: 'a', key: 'x' }", "{ prefix: 'b', key: 'x' }"],
    ["{ prefix: 'a', 'key': 'x' }", "{ prefix: 'b', 'key': 'x' }"],
  ] as const) {
    const base = list(`  ${old},\n`);
    left(base, addPair(`  ${added},\n`, base));
  }
  for (const field of ['key', 'prefix']) {
    const base = list(`  { ${field}: 'a', label: 'old' },\n`);
    taken(base, addPair(`  { ${field}: 'b', label: 'old' },\n`, base));
  }
});

it('[AC-CT-06samples-UNIT#15] a constructor with a visible side effect takes no new row; the default `= {}` is none', () => {
  for (const [from, to] of [
    ['return { pattern', 'return { n: ++sequence, pattern'],
    ['return { pattern', 'return { n: sequence--, pattern'],
    ['return { pattern', 'return { n: (last = pattern), pattern'],
    ['return { pattern', 'return { n: sequence += step, pattern'],
    ['return { pattern', 'return { n: last = {}, pattern'],
    ['return { pattern', 'return { n: log.push(pattern), pattern'],
    ['return { pattern', 'return { n: next(), pattern'],
    ['return { pattern', 'return { n: `${++sequence}`, pattern'],
    ['= {})', '= {}, n = ++sequence)'],
    ['= {})', '= (last = {}))'],
  ] as const) {
    const base = REGISTRY.replace(from, to);
    expect(base).not.toBe(REGISTRY);
    left(base, addEntry(ENTRY, base));
  }
  taken(REGISTRY, addEntry(ENTRY));
});

it('[AC-CT-06samples-UNIT#8] other changes beside a sample row stay in the text, on their lines, and are refused by the unchanged rules', () => {
  const more = GROUPS.replace(WATCH, GROUP + WATCH);
  const assertion = more.replace('toEqual(groups)', 'toEqual(render())');
  const rest = withoutAddedSamples(FILE, GROUPS, assertion);
  expect(rest).not.toContain('campaign.open.enabled');
  expect(rest.split('\n').indexOf('  expect(render()).toEqual(render());')).toBe(
    assertion.split('\n').indexOf('  expect(render()).toEqual(render());'),
  );
  const compared = compareSupportFile(GROUPS, rest);
  expect(compared.ok && compared.blocks.join(' ')).toContain('is not declared and differs');
  const helper = more.replace("['jd', 'pdd', 'taobao']", "['jd', 'pdd']");
  const removed = compareSupportFile(GROUPS, withoutAddedSamples(FILE, GROUPS, helper));
  expect(removed.ok && removed.tokens.length).toBeGreaterThan(0);
  left(PAIRS, `${addPair(PAIR)}const open = [;\n`);
});
