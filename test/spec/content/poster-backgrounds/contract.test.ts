import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CONTRACT_ROUTE_SCHEMAS } from '../../../../apps/api/src/modules/platform/validation/route-schemas.gen.ts';
import {
  createValidatorCompiler,
  type JsonSchema,
} from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { contract, PREFIX, ROUTES, type Operation } from './kit.ts';

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

async function operationOf(op: Operation) {
  const { method, path } = ROUTES[op];
  const operation = (await contract()).paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path}`).toBeDefined();
  return operation as NonNullable<typeof operation> & {
    requestBody?: { content: Record<string, { schema: JsonSchema }> };
  };
}

it('[AC-B1-15zg#1] 契约登记四个接口：已实现、后台鉴权、不要二次验证，这个前缀下没有别的操作', async () => {
  const operations = Object.entries((await contract()).paths)
    .filter(([path]) => path === PREFIX || path.startsWith(`${PREFIX}/`))
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => METHODS.includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );
  const expected = Object.values(ROUTES).map(({ method, path }) => `${method} ${path}`);
  expect(operations.sort()).toEqual(expected.sort());
  for (const op of Object.keys(ROUTES) as Operation[]) {
    const operation = await operationOf(op);
    expect(operation, op).toMatchObject({
      operationId: ROUTES[op].id,
      'x-auth': 'admin',
      security: [{ adminBearerAuth: [] }],
    });
    expect(operation, op).not.toHaveProperty('x-implementation');
    expect(operation, op).not.toHaveProperty('x-step-up');
    const parameters = (operation.parameters ?? []).map(({ name }) => name.toLowerCase());
    expect(parameters, op).not.toContain('x-step-up-token');
    expect(CONTRACT_ROUTE_SCHEMAS).toHaveProperty(ROUTES[op].id);
  }
});

it('[AC-B1-15zg#2] 请求体：上传只有 file 一个分段，审核只收 approved / rejected，停用没有请求体', async () => {
  const uploadBody = (await operationOf('upload')).requestBody;
  expect(Object.keys(uploadBody?.content ?? {})).toEqual(['multipart/form-data']);
  const form = uploadBody!.content['multipart/form-data']!.schema as { properties?: object };
  expect(Object.keys(form.properties ?? {})).toEqual(['file']);

  const reviewBody = (await operationOf('review')).requestBody;
  expect(Object.keys(reviewBody?.content ?? {})).toEqual(['application/json']);
  const { schema } = reviewBody!.content['application/json']!;
  const check = createValidatorCompiler()({ schema, httpPart: 'body' });
  expect(check({ result: 'approved' })).toBe(true);
  expect(check({ result: 'approved', note: '可以上线' })).toBe(true);
  expect(check({ result: 'rejected', note: '画面文字太小' })).toBe(true);
  expect(check({ note: '画面文字太小' })).toBe(false);
  expect(check({ result: 'active' })).toBe(false);
  expect(check({ result: 'disabled', note: '画面文字太小' })).toBe(false);

  expect((await operationOf('disable')).requestBody).toBeUndefined();
});

it('[AC-B1-15zg#3] 错误码 20902 的 data.resource 登记了 poster_background', () => {
  const file = new URL('../../../../contracts/error-codes.yaml', import.meta.url);
  const { codes } = parseYamlLite(readFileSync(file, 'utf8')) as {
    codes: { code: number; data?: { resource?: string[] } }[];
  };
  const conflict = codes.find(({ code }) => code === 20902);
  expect(conflict?.data?.resource ?? []).toContain('poster_background');
});
