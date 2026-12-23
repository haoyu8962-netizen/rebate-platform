import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import { expect, it } from 'vitest';

interface Exception {
  file: string;
  path: string[];
  labels: Record<string, string>;
  group: string;
}

const exceptions: Exception[] = [
  {
    // 筛选框的栏目名，不是导入类型。
    file: 'pay-orders.ts',
    path: ['anomalies', 'filter'],
    labels: { channel: '渠道' },
    group: 'rights_imports.kind',
  },
  {
    // 契约有枚举 payout_batch_kind，后台字典还没收录，收录后删除本例外。
    file: 'withdrawals.ts',
    path: ['batchKinds'],
    labels: { manual: '手动批次', auto: '自动批次' },
    group: 'withdrawals.review_mode',
  },
  {
    // 契约有枚举 buy_type，后台字典还没收录，收录后删除本例外。
    file: 'commission-rules.ts',
    path: ['orderTypes'],
    labels: { self: '自购', share: '分享' },
    group: 'beneficiary_role',
  },
];

function groupsOf(keys: string[]) {
  const groups = new Map<string, Set<string>>();
  const prefix = 'admin_dict.';
  for (const key of keys) {
    const dot = key.lastIndexOf('.');
    if (!key.startsWith(prefix) || dot <= prefix.length) continue;
    const group = key.slice(prefix.length, dot);
    const codes = groups.get(group) ?? new Set<string>();
    codes.add(key.slice(dot + 1));
    groups.set(group, codes);
  }
  return groups;
}

function staticKey(name: ts.PropertyName) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
}

type Wrapper = ts.ParenthesizedExpression | ts.AssertionExpression | ts.SatisfiesExpression;

function isWrapper(node: ts.Node): node is Wrapper {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

// 只沿直接包含该对象的属性往外找，数组、调用等不能借用外层的例外路径。
function propertyPath(object: ts.ObjectLiteralExpression) {
  const path: string[] = [];
  let node: ts.Node = object;
  while (node.parent) {
    const parent: ts.Node = node.parent;
    if (isWrapper(parent)) {
      node = parent;
    } else if (ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)) {
      const key = staticKey(parent.name);
      if (key === undefined) return;
      path.unshift(key);
      node = parent.parent;
    } else {
      if (ts.isVariableDeclaration(parent) || ts.isExportAssignment(parent)) return path;
      return;
    }
  }
}

function stringEntries(object: ts.ObjectLiteralExpression) {
  const entries: [string, string][] = [];
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) return;
    const key = staticKey(property.name);
    let value = property.initializer;
    while (isWrapper(value)) value = value.expression;
    if (key === undefined || !ts.isStringLiteralLike(value)) return;
    entries.push([key, value.text]);
  }
  return entries;
}

function inspect(file: string, source: string, groups: Map<string, Set<string>>) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const tables: string[] = [];
  // 只在读到对应文件时核对，每条例外最多匹配一次。
  const pending = new Set(exceptions.filter((item) => item.file === file));
  function check(object: ts.ObjectLiteralExpression) {
    const entries = stringEntries(object);
    if (!entries?.length) return;
    const exception = [...pending].find(
      (item) =>
        isDeepStrictEqual(propertyPath(object), item.path) &&
        entries.length === Object.keys(item.labels).length &&
        isDeepStrictEqual(Object.fromEntries(entries), item.labels),
    );
    if (exception) pending.delete(exception);
    for (const [group, codes] of groups) {
      if (group === exception?.group || !entries.every(([key]) => codes.has(key))) continue;
      const { line } = parsed.getLineAndCharacterOfPosition(object.getStart(parsed));
      tables.push(`${file}:${line + 1} ${group}`);
    }
  }
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) check(node);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  const stale = [...pending].map((item) => `${file} ${item.path.join('.')} ${item.group}`);
  return { tables, stale };
}

function checkException({ file, path, labels, group }: Exception) {
  const name = `${file} ${path.join('.')} ${group}`;
  const entries = Object.entries(labels);
  const [key, value] = entries[0]!;
  const keys = entries.map(([code]) => `admin_dict.${group}.${code}`);
  const groups = groupsOf(keys);
  function sample(data = labels, location = path) {
    const body = location.reduceRight(
      (text, part) => `{ ${part}: ${text} }`,
      `(${JSON.stringify(data)} as Readonly<Record<string, string>>)`,
    );
    return `const texts = ${body} as const;`;
  }
  expect(inspect(file, sample(), groups), `${name} 原样`).toEqual({ tables: [], stale: [] });
  const changes = [
    ['改一个值', file, sample({ ...labels, [key]: value + '改' })],
    ['改一个键', file, sample({ ...Object.fromEntries(entries.slice(1)), outside: value })],
    ['多一个键', file, sample({ ...labels, outside: '新增' })],
    ['换文件', `other/${file}`, sample()],
    ['换属性路径', file, sample(labels, ['other', ...path])],
  ] as const;
  for (const [change, target, source] of changes) {
    const { tables, stale } = inspect(target, source, groups);
    expect([...tables, ...stale], `${name} ${change}`).not.toEqual([]);
  }
  const extra = entries.map(([code]) => `admin_dict.new.group.${code}`);
  expect(inspect(file, sample(), groupsOf([...keys, ...extra])), `${name} 新组收录`).toEqual({
    tables: [`${file}:1 new.group`],
    stale: [],
  });
  expect(inspect(file, 'const texts = {};', groups).stale, `${name} 对象消失`).toEqual([name]);
}

it('[AC-F1-08czi#1] 后台页面文案中没有同一字典组的编码名字表，逐项核对例外', () => {
  const groups = groupsOf([
    'admin_dict.demo.status.normal',
    'admin_dict.demo.status.frozen',
    'admin_dict.demo.status.7',
    'admin_dict.other.outside',
  ]);
  const sample = `const texts = {
    nested: { risk: ({ 'normal': '不同的名字' } as const) },
    numbers: ({ 7: (\`七\` as const), frozen: '冰' } satisfies Record<string, string>),
    mixed: { normal: '正常', outside: '另一组' },
    functions: { normal: '正常', frozen: () => '冻结' },
    objects: { normal: { unknown: '正常' } },
    empty: {},
  };`;
  expect(inspect('sample.ts', sample, groups)).toEqual({
    tables: ['sample.ts:2 demo.status', 'sample.ts:3 demo.status'],
    stale: [],
  });
  for (const item of exceptions) checkException(item);

  const dictionary = new URL('../../../../contracts/texts.admin.default.json', import.meta.url);
  const { texts } = JSON.parse(readFileSync(dictionary, 'utf8')) as {
    texts: Record<string, string>;
  };
  const actual = groupsOf(Object.keys(texts));
  const root = fileURLToPath(new URL('../../../../apps/admin/src/texts/', import.meta.url));
  const tables: string[] = [];
  const stale: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
    const path = join(entry.parentPath, entry.name);
    const result = inspect(relative(root, path), readFileSync(path, 'utf8'), actual);
    tables.push(...result.tables);
    stale.push(...result.stale);
  }
  expect({ tables, stale }).toEqual({ tables: [], stale: [] });
});
