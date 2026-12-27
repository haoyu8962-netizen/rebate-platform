import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ADMIN_STEP_UP } from '../../../../apps/api/src/modules/admin/domain/step-up.gen.ts';
import { CONTRACT_AUTH_ROUTES } from '../../../../apps/api/src/modules/platform/http/auth-routes.gen.ts';
import { plannedOperations } from '../../../../packages/contracts-ts/src/planned-operations.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

const strict = [
  { id: 'adminDisableMyTwoFactor', path: '/admin/v1/me/two-factor/disable', auth: 'admin' },
  {
    id: 'adminDisableAdminTwoFactor',
    path: '/admin/v1/admins/{admin_id}/two-factor/disable',
    auth: 'super',
  },
];
const unmarked = [
  { id: 'adminOpenSession', path: '/admin/v1/auth/session', auth: 'none' },
  { id: 'adminEnableMyTwoFactor', path: '/admin/v1/me/two-factor/enable', auth: 'admin' },
  {
    id: 'adminEnableAdminTwoFactor',
    path: '/admin/v1/admins/{admin_id}/two-factor/enable',
    auth: 'super',
  },
];
const routes = [...strict, ...unmarked];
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
const rules = Array.isArray(catalog.operations) ? catalog.operations.map(object) : [];

// 路径、响应和示例可引用本地组件，参数保留原始引用供核对。
function resolve(value: unknown): Obj {
  let node = object(value);
  const seen = new Set<string>();
  while (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (!ref.startsWith('#/') || seen.has(ref)) return {};
    seen.add(ref);
    node = contract;
    for (const key of ref.slice(2).split('/')) {
      node = object(node[key.replaceAll('~1', '/').replaceAll('~0', '~')]);
    }
  }
  return node;
}

function parameterRefs(node: Obj) {
  return Array.isArray(node.parameters) ? node.parameters.map((item) => object(item).$ref) : [];
}

const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];
const operations = Object.entries(object(contract.paths)).flatMap(([path, item]) => {
  if (!path.startsWith('/admin/v1/')) return [];
  const pathItem = resolve(item);
  return methods.flatMap((method) => {
    if (!Object.hasOwn(pathItem, method)) return [];
    const op = object(pathItem[method]);
    const refs = [...parameterRefs(pathItem), ...parameterRefs(op)];
    return [{ id: op.operationId, path, method, op, refs }];
  });
});

function stepUpExamples(op: Obj) {
  return Object.values(object(op.responses)).flatMap((response) => {
    const media = object(object(resolve(response).content)['application/json']);
    const named = Object.values(object(media.examples)).map((entry) => resolve(entry).value);
    return [media.example, ...named].map(object).filter((example) => example.code === 10003);
  });
}

it('[AC-CT-24zzzz#1] 核对五个 POST 的路径、鉴权与超管目标账号参数', () => {
  for (const { id, path, auth } of routes) {
    const matches = operations.filter((entry) => entry.id === id);
    expect(matches, id).toHaveLength(1);
    expect(matches[0], id).toMatchObject({ path, method: 'post', op: { 'x-auth': auth } });
    if (auth === 'super') {
      expect(matches[0]?.refs, id).toContain('#/components/parameters/AdminIdPath');
    }
  }
});

it.each(strict)('[AC-CT-24zzzz#2] $id 要求 strict 并声明 10003 和 50301', ({ id }) => {
  const entry = operations.find((item) => item.id === id);
  expect(entry?.op['x-step-up']).toBe('strict');
  expect(entry?.refs).toContain(tokenRef);
  expect(entry?.op['x-error-codes']).toEqual(expect.arrayContaining([10003, 50301]));
  const examples = stepUpExamples(entry?.op ?? {});
  expect(examples.length).toBeGreaterThan(0);
  for (const example of examples) expect(example.data).toStrictEqual({ tier: 'strict' });
});

it.each(unmarked)('[AC-CT-24zzzz#3] $id 无档位、令牌和 10003', ({ id }) => {
  const entry = operations.find((item) => item.id === id);
  expect(entry).toBeDefined();
  expect(entry?.op).not.toHaveProperty('x-step-up');
  expect(entry?.refs).not.toContain(tokenRef);
  expect(entry?.op['x-error-codes'] ?? []).not.toContain(10003);
});

it('[AC-CT-24zzzz#4] 清单升级，五项中仅两项关闭操作无条件列入 strict', () => {
  expect(Number(catalog.version)).toBeGreaterThan(2);
  for (const { id } of strict) {
    const rule = rules.find((item) => item.operation_id === id);
    expect(rule?.tier, id).toBe('strict');
    expect(rule?.category, id).toBe('变更后台账号的验证方式');
    expect(rule?.permissions, id).toStrictEqual([]);
    expect(rule, id).not.toHaveProperty('when');
  }
  const listed = rules.map((rule) => rule.operation_id);
  for (const { id } of unmarked) expect(listed).not.toContain(id);
});

it('[AC-CT-24zzzz#5] AdminLoginStep 在原有三个登录步骤之外增加 session', () => {
  const steps = ['totp', 'change_password', 'bind_totp', 'session'];
  const enums = object(yaml('contracts/enums/admin.yaml').enums);
  const values = object(object(enums.admin_login_step).values);
  const schemas = object(object(contract.components).schemas);
  expect(Object.keys(values)).toEqual(expect.arrayContaining(steps));
  expect(object(schemas.AdminLoginStep).enum).toEqual(expect.arrayContaining(steps));
});

it('[AC-CT-24zzzz#6] 生成的档位表只为两项关闭操作登记 strict', () => {
  const tiers = new Map<string, string>(
    ADMIN_STEP_UP.operations.map((rule) => [rule.operation_id, rule.tier]),
  );
  for (const { id } of strict) expect(tiers.get(id), id).toBe('strict');
  for (const { id } of unmarked) expect(tiers.has(id), id).toBe(false);
});

it('[AC-CT-24zzzz#7] 生成的五条 POST 路由分别使用约定的鉴权级别', () => {
  for (const { id, path, auth } of routes) {
    const template = path.replace('{admin_id}', ':admin_id');
    const matches = CONTRACT_AUTH_ROUTES.filter((route) => route.path === template);
    expect(matches, id).toContainEqual({ method: 'POST', path: template, auth });
  }
});

it('[AC-CT-24zzzz#8] 五个操作已由 B1-34x 实现：不再登记为 planned，也不在生成的 planned 清单', () => {
  for (const { id } of routes) {
    const entry = operations.find((item) => item.id === id);
    expect(entry, id).toBeDefined();
    expect(entry?.op, id).not.toHaveProperty('x-implementation');
    expect(plannedOperations.has(id), id).toBe(false);
  }
});

it('[AC-CT-24zzzz#9] 后台共 29 项带档位，14 项 strict 与清单双向一致', () => {
  const marked = operations.filter(({ op }) => Object.hasOwn(op, 'x-step-up'));
  const ids = marked.filter(({ op }) => op['x-step-up'] === 'strict').map(({ id }) => id);
  const listed = rules.filter((rule) => rule.tier === 'strict').map((rule) => rule.operation_id);
  expect(ids).toHaveLength(14);
  expect(new Set(ids).size).toBe(14);
  expect(listed.sort()).toEqual(ids.sort());
  expect(marked).toHaveLength(29);
});

function jsonSchema(message: Obj) {
  const media = object(object(message.content)['application/json']);
  return object(media.schema);
}

it.each(routes.filter(({ auth }) => auth === 'super'))(
  '[AC-CT-24zzzz#10] $id 要求超管在请求体中填写原因',
  ({ id }) => {
    const op = operations.find((entry) => entry.id === id)?.op;
    const body = resolve(op?.requestBody);
    expect(body.required).toBe(true);
    const schema = resolve(jsonSchema(body));
    expect(schema.required).toEqual(expect.arrayContaining(['reason']));
    expect(object(schema.properties)).toHaveProperty('reason');
    const reason = resolve(object(schema.properties).reason);
    expect(reason.type).toBe('string');
    expect(reason.minLength).toBeTypeOf('number');
    expect(reason.minLength).toBeGreaterThanOrEqual(1);
  },
);

it('[AC-CT-24zzzz#11] adminOpenSession 必须凭 login_ticket 换取登录会话', () => {
  const op = operations.find((entry) => entry.id === 'adminOpenSession')?.op;
  const body = resolve(op?.requestBody);
  expect(body.required).toBe(true);
  const schema = resolve(jsonSchema(body));
  expect(schema.required).toStrictEqual(['login_ticket']);
  expect(Object.keys(object(schema.properties))).toStrictEqual(['login_ticket']);
  expect(op?.['x-error-codes']).toEqual(expect.arrayContaining([10001]));
  const response = resolve(object(op?.responses)['200']);
  expect(jsonSchema(response).$ref).toBe('#/components/schemas/AdminSessionResponse');
  expect(op?.['x-error-codes']).toContain(10009);
  expect(schema.additionalProperties).toBe(false);
});

it.each([
  { name: 'AdminAccount', field: 'two_factor_off' },
  { name: 'AdminMe', field: 'two_factor_off' },
  { name: 'AdminMe', field: 'step_up_waived' },
])('[AC-CT-24zzzz#12] $name 的 $field 为可选布尔字段', ({ name, field }) => {
  const schemas = object(object(contract.components).schemas);
  const schema = resolve(schemas[name]);
  const property = resolve(object(schema.properties)[field]);
  expect(property.type).toBe('boolean');
  expect(schema.required ?? []).not.toContain(field);
  expect(property.enum).toStrictEqual([true]);
});

it('[AC-CT-24zzzz#13] 50301 的含义涵盖当前环境不允许关闭两步验证', async () => {
  const { codes } = yaml('contracts/error-codes.yaml');
  const entries = Array.isArray(codes) ? codes.map(object) : [];
  const entry = entries.find((item) => item.code === 50301);
  expect(entry?.meaning).toEqual(expect.stringContaining('两步验证'));
  expect(entry?.retry_kind).toBe('later');
  expect(entry?.retry_kind_by_operation).toStrictEqual({
    adminDisableMyTwoFactor: 'never',
    adminDisableAdminTwoFactor: 'never',
  });
  const { errorCodes, errorRetryKindByOperation } =
    await import('../../../../packages/contracts-ts/src/error-codes.gen.ts');
  expect(errorCodes[50301].retry_kind).toBe(entry?.retry_kind);
  expect(errorRetryKindByOperation[50301]).toStrictEqual(entry?.retry_kind_by_operation);

  for (const { id } of strict) {
    const op = operations.find((item) => item.id === id)?.op;
    const examples = Object.values(object(op?.responses)).flatMap((response) => {
      const media = object(object(resolve(response).content)['application/json']);
      const named = Object.values(object(media.examples)).map((item) => resolve(item).value);
      return [media.example, ...named].map(object).filter((example) => example.code === 50301);
    });
    expect(examples.length, id).toBeGreaterThan(0);
    for (const example of examples) expect(example, id).not.toHaveProperty('data');
  }

  for (const { id } of unmarked) {
    const op = operations.find((item) => item.id === id)?.op;
    expect(op?.['x-error-codes'], id).toBeInstanceOf(Array);
    expect(op?.['x-error-codes'], id).not.toContain(50301);
  }
});
