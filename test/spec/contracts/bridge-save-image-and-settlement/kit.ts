import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { expect } from 'vitest';

// CT-18d 契约部分（规划/04 §9 media.saveImage 行，架构评估 RA-05；编排 D10-3748 定 reason 取值）。
// 独立预期只来自任务书 9.1 与 04 §9 原文；契约按仓库现有做法用 Ajv2020 strict 校验样例，生成物只解析
// AST，不 import 被测生成物，也不从它们推导预期。
export type Obj = Record<string, unknown>;
type Validator = ((value: unknown) => boolean) & { errors?: unknown };
interface AjvInstance {
  compile(schema: object): Validator;
}

const root = new URL('../../../../', import.meta.url);
const apiRequire = createRequire(new URL('apps/api/package.json', root));
const { Ajv2020 } = apiRequire('ajv/dist/2020.js') as {
  Ajv2020: new (options: { strict: true; allErrors: true }) => AjvInstance;
};

export const METHOD = 'media.saveImage';
export const BRIDGE_SCHEMA = 'contracts/bridge.schema.json';
export const BRIDGE_GEN = 'packages/contracts-ts/src/bridge.gen.ts';

export function read(path: string): string {
  const file = new URL(path, root);
  // 文件不存在时在测试体内断言失败，不能让 ENOENT 冒充先红。
  expect(existsSync(file), `缺少文件 ${path}`).toBe(true);
  return readFileSync(file, 'utf8');
}

// 先断言再访问，字段缺失必须报断言失败，不能以 TypeError 冒充先红。
export function object(value: unknown, label = '值'): Obj {
  expect(value, `${label} 不能为 null`).not.toBeNull();
  expect(typeof value, `${label} 必须是对象`).toBe('object');
  expect(Array.isArray(value), `${label} 不能是数组`).toBe(false);
  return value as Obj;
}

export function list(value: unknown, label = '值'): unknown[] {
  expect(Array.isArray(value), `${label} 必须是数组`).toBe(true);
  return value as unknown[];
}

export function bridgeSchema(): Obj {
  return object(JSON.parse(read(BRIDGE_SCHEMA)), BRIDGE_SCHEMA);
}

export function methodEntry(name: string): Obj {
  const methods = object(bridgeSchema()['methods'], 'methods');
  expect(Object.hasOwn(methods, name), `契约缺少方法 ${name}`).toBe(true);
  return object(methods[name], `methods.${name}`);
}

function defs(): Obj {
  const value = bridgeSchema()['$defs'];
  return value === undefined ? {} : object(value, '$defs');
}

/** 方法的 params / result 片段：顶层 $ref（#/$defs/…）先解开一层，便于看字段。 */
export function fragment(part: 'params' | 'result'): Obj {
  const value = object(methodEntry(METHOD)[part], `${METHOD}.${part}`);
  const ref = value['$ref'];
  if (typeof ref !== 'string') return value;
  const name = ref.replace('#/$defs/', '');
  const all = defs();
  expect(Object.hasOwn(all, name), `未解析的 ${ref}`).toBe(true);
  return object(all[name], ref);
}

/** 用 Ajv2020 strict 编译方法的 params / result 片段；片段里的 #/$defs/… 引用契约顶层 $defs。 */
export function validator(part: 'params' | 'result'): Validator {
  const value = object(methodEntry(METHOD)[part], `${METHOD}.${part}`);
  const own = value['$defs'] === undefined ? {} : object(value['$defs'], `${part}.$defs`);
  const schema = { ...value, $defs: { ...defs(), ...own } };
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  let validate: Validator | undefined;
  expect(() => {
    validate = ajv.compile(schema);
  }, `${METHOD}.${part} 必须能由 Ajv2020 strict 编译`).not.toThrow();
  expect(validate).toBeTypeOf('function');
  return validate!;
}

export function check(validate: Validator, value: unknown, expected: boolean): void {
  expect(validate(value), JSON.stringify({ value, errors: validate.errors })).toBe(expected);
}

export function without(value: Obj, key: string): Obj {
  const copy: Obj = { ...value };
  delete copy[key];
  return copy;
}

/** 测试用图片地址（不是真实域名）。 */
export function imageUrl(index: number): string {
  return `https://media.example.invalid/posters/p-${index}.png`;
}

// ---- 生成物（只解析 AST） ----

export function generatedSource(): ts.SourceFile {
  return ts.createSourceFile(
    BRIDGE_GEN,
    read(BRIDGE_GEN),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
}

function memberName(member: ts.TypeElement): string | null {
  const name = member.name;
  if (name === undefined) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

export function namedInterface(file: ts.SourceFile, name: string): ts.InterfaceDeclaration {
  const matches = file.statements.filter(
    (node): node is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(node) && node.name.text === name,
  );
  expect(matches, `${BRIDGE_GEN} 必须唯一声明 interface ${name}`).toHaveLength(1);
  return matches[0]!;
}

/** 接口或类型字面量的直接属性（不下钻）。 */
export function directMember(
  node: ts.InterfaceDeclaration | ts.TypeLiteralNode,
  name: string,
): ts.PropertySignature {
  const matches = node.members.filter(
    (member): member is ts.PropertySignature =>
      ts.isPropertySignature(member) && memberName(member) === name,
  );
  expect(matches, `生成类型缺少或重复属性 ${name}`).toHaveLength(1);
  return matches[0]!;
}

export function typeLiteral(member: ts.PropertySignature, label: string): ts.TypeLiteralNode {
  const type = member.type;
  const literal = type !== undefined && ts.isTypeLiteralNode(type);
  expect(literal, `${label} 必须是对象类型字面量`).toBe(true);
  return type as ts.TypeLiteralNode;
}

export function memberNames(node: ts.TypeLiteralNode): string[] {
  return node.members.map(memberName).filter((name): name is string => name !== null);
}

/** BridgeMethods['media.saveImage']['result'] 指向的 components.schemas 类型字面量。 */
export function generatedResult(file: ts.SourceFile): ts.TypeLiteralNode {
  const methods = namedInterface(file, 'BridgeMethods');
  const entry = typeLiteral(directMember(methods, METHOD), `BridgeMethods['${METHOD}']`);
  const result = directMember(entry, 'result');
  const text = result.type?.getText(file) ?? '';
  const name = /\[\s*["'](\w+)["']\s*\]\s*$/.exec(text)?.[1];
  const label = `BridgeMethods['${METHOD}'].result 应引用 components.schemas：${text}`;
  expect(name, label).toBeTypeOf('string');
  const schemas = typeLiteral(
    directMember(namedInterface(file, 'components'), 'schemas'),
    'components.schemas',
  );
  return typeLiteral(directMember(schemas, name!), `components.schemas.${name}`);
}
