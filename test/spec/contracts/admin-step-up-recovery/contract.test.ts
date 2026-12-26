import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ADMIN_STEP_UP } from '../../../../apps/api/src/modules/admin/domain/step-up.gen.ts';
import { CONTRACT_ROUTE_SCHEMAS } from '../../../../apps/api/src/modules/platform/validation/route-schemas.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

const strictOperations = [
  'adminChangeMyVerifyPhone',
  'adminResetAdminTotp',
  'adminRegenerateAdminInitialPassword',
] as const;
const noneOperations = [
  'adminSendMyVerifyPhoneCode',
  'adminSendAdminVerifyPhoneCode',
  'adminCreateAdmin',
  'adminDisableAdmin',
  'adminEnableAdmin',
  'adminUpdateAdminDisplayName',
  'adminChangeAdminVerifyPhone',
] as const;
const tokenRef = '#/components/parameters/AdminStepUpToken';
const root = new URL('../../../../', import.meta.url);
type Obj = Record<string, unknown>;

function object(value: unknown): Obj {
  return value !== null && typeof value === 'object' ? (value as Obj) : {};
}

function yaml(path: string) {
  return object(parseYamlLite(readFileSync(new URL(path, root), 'utf8')));
}

const contract = yaml('contracts/openapi.yaml');
const catalog = yaml('specs/step-up.yaml');

// 保留参数原始引用，只在读取路径、响应和示例时展开本地引用。
function resolve(value: unknown): Obj {
  let node = object(value);
  const seen = new Set<string>();
  while (typeof node.$ref === 'string') {
    const ref = node.$ref;
    expect(ref).toMatch(/^#\//);
    expect(seen.has(ref), ref).toBe(false);
    seen.add(ref);
    node = contract;
    for (const key of ref.slice(2).split('/')) {
      node = object(node[key.replaceAll('~1', '/').replaceAll('~0', '~')]);
    }
  }
  return node;
}

function parameters(node: Obj) {
  return Array.isArray(node.parameters) ? node.parameters.map(object) : [];
}

function adminOperations() {
  const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
  return Object.entries(object(contract.paths)).flatMap(([path, item]) => {
    if (!path.startsWith('/admin/v1/')) return [];
    const pathItem = resolve(item);
    return methods.flatMap((method) => {
      if (!Object.hasOwn(pathItem, method)) return [];
      const operation = object(pathItem[method]);
      const refs = [...parameters(pathItem), ...parameters(operation)].map((p) => p.$ref);
      return [{ id: operation.operationId, operation, refs }];
    });
  });
}

function stepUpExamples(operation: Obj) {
  return Object.values(object(operation.responses)).flatMap((response) => {
    const media = object(object(resolve(response).content)['application/json']);
    const named = Object.values(object(media.examples)).map((entry) => resolve(entry).value);
    return [media.example, ...named].map(object).filter((example) => example.code === 10003);
  });
}

it.each(strictOperations)('[AC-CT-24zzz#1] %s 声明 strict 和 10003 的严格档示例', (id) => {
  const entry = adminOperations().find((item) => item.id === id);
  expect(entry?.operation['x-step-up']).toBe('strict');
  expect(entry?.operation['x-error-codes']).toContain(10003);
  const examples = stepUpExamples(entry?.operation ?? {});
  expect(examples.length).toBeGreaterThan(0);
  for (const example of examples) expect(example.data).toStrictEqual({ tier: 'strict' });
});

it('[AC-CT-24zzz#2] 三项变更声明令牌，另七个账号操作不声明档位和令牌', () => {
  const operations = adminOperations();
  for (const id of strictOperations) {
    const matches = operations.filter((item) => item.id === id);
    expect(matches, id).toHaveLength(1);
    expect(matches[0]?.refs, id).toContain(tokenRef);
  }
  for (const id of noneOperations) {
    const matches = operations.filter((item) => item.id === id);
    expect(matches, id).toHaveLength(1);
    expect(matches[0]?.operation, id).not.toHaveProperty('x-step-up');
    expect(matches[0]?.refs, id).not.toContain(tokenRef);
  }
});

it('[AC-CT-24zzz#3] 清单升级并无条件登记三项变更，全部 strict 操作与后台契约双向一致', () => {
  expect(Number(catalog.version)).toBeGreaterThan(1);
  const rules = Array.isArray(catalog.operations) ? catalog.operations.map(object) : [];
  for (const id of strictOperations) {
    const rule = rules.find((item) => item.operation_id === id);
    expect(rule?.tier, id).toBe('strict');
    expect(rule?.category, id).toBe('变更后台账号的验证方式');
    expect(rule?.permissions, id).toStrictEqual([]);
    expect(rule, id).not.toHaveProperty('when');
  }
  const marked = adminOperations().filter(({ operation }) => operation['x-step-up'] === 'strict');
  const listed = rules.filter((rule) => rule.tier === 'strict');
  expect(listed.map((rule) => rule.operation_id).sort()).toEqual(marked.map(({ id }) => id).sort());
});

it('[AC-CT-24zzz#4] 生成的档位表和请求头只为三项变更登记 strict 和二次验证令牌', () => {
  const tiers = new Map<string, string>(
    ADMIN_STEP_UP.operations.map((rule) => [rule.operation_id, rule.tier]),
  );
  for (const id of strictOperations) {
    expect(tiers.get(id), id).toBe('strict');
    expect(CONTRACT_ROUTE_SCHEMAS[id]?.headers?.properties, id).toHaveProperty('x-step-up-token');
  }
  for (const id of noneOperations) {
    expect(tiers.has(id), id).toBe(false);
    const headers = CONTRACT_ROUTE_SCHEMAS[id]?.headers?.properties;
    expect(headers, id).toBeDefined();
    expect(headers, id).not.toHaveProperty('x-step-up-token');
  }
});
