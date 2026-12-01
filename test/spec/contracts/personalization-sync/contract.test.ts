import { expect, it } from 'vitest';
import {
  at,
  check,
  closed,
  compile,
  contract,
  examples,
  list,
  object,
  resolve,
  text,
} from '../order-claims/kit.ts';
import { generated, namedInterface, property, source } from '../order-claims/source-kit.ts';

const privacyPath = '/v1/me/privacy-settings';
const switchedAt = '2026-10-02T09:30:00+08:00';
const boolean = { type: 'boolean' };
const dateTime = { type: 'string', format: 'date-time' };
const attempt = { attempt_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a71' };
const logins = [
  { name: 'sms', id: 'loginBySms', credentials: { phone: '13800138000', code: '123456' } },
  { name: 'wechat', id: 'loginByWechat', credentials: { ...attempt, code: 'example-wechat' } },
  {
    name: 'apple',
    id: 'loginByApple',
    credentials: {
      ...attempt,
      identity_token: 'example-apple',
      authorization_code: 'example-code',
    },
  },
  {
    name: 'huawei',
    id: 'loginByHuawei',
    credentials: { ...attempt, authorization_code: 'example-code' },
  },
] as const;
const loginResponses = [
  ...logins.map(({ name }) => ({ path: `/v1/auth/login/${name}` })),
  { path: '/v1/auth/merge' },
];

function successMedia(doc: ReturnType<typeof contract>, operation: ReturnType<typeof at>) {
  const response = resolve(doc, at(operation, 'responses', '200'));
  return at(response, 'content', 'application/json');
}

it('[AC-CT-02ze#1] 隐私设置仅支持登录后 GET，返回开关和可空时间', () => {
  const doc = contract();
  const path = at(doc, 'paths', privacyPath);
  const methods = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options', 'trace'];
  expect(methods.filter((method) => Object.hasOwn(path, method))).toEqual(['get']);
  const get = at(path, 'get');
  expect(get).toMatchObject({ 'x-auth': 'login', security: [{ bearerAuth: [] }] });
  expect(get).not.toHaveProperty('requestBody');

  const media = successMedia(doc, get);
  const schema = resolve(doc, at(media, 'schema'));
  expect(list(schema['required'])).toEqual(
    expect.arrayContaining(['code', 'msg', 'data', 'trace_id']),
  );
  const data = resolve(doc, at(schema, 'properties', 'data'));
  closed(data, ['personalization_off', 'personalization_switched_at']);
  expect(resolve(doc, at(data, 'properties', 'personalization_off'))).toMatchObject(boolean);

  const validate = compile(doc, data);
  const result = (off: unknown, timestamp: unknown) => ({
    personalization_off: off,
    personalization_switched_at: timestamp,
  });
  check(validate, result(true, switchedAt), true);
  check(validate, result(false, null), true);
  check(validate, { personalization_off: false }, false);
  check(validate, { personalization_switched_at: switchedAt }, false);
  check(validate, result('false', switchedAt), false);
  check(validate, result(null, null), false);
  check(validate, result(false, 1790890000), false);
  check(validate, result(false, '2026-10-02'), false);
  check(validate, result(false, '2026-10-02T09:30:00'), false);

  const validateResponse = compile(doc, schema);
  for (const example of examples(doc, media)) check(validateResponse, example, true);
});

it.each(logins)(
  '[AC-CT-02ze#2] $name 登录接受可省略的 personalization，存在时只接受完整的开关和时间',
  ({ name, credentials }) => {
    const doc = contract();
    const post = at(doc, 'paths', `/v1/auth/login/${name}`, 'post');
    const body = resolve(doc, at(post, 'requestBody'));
    const media = at(body, 'content', 'application/json');
    const schema = resolve(doc, at(media, 'schema'));
    const personalization = resolve(doc, at(schema, 'properties', 'personalization'));
    closed(personalization, ['off', 'switched_at']);
    expect(resolve(doc, at(personalization, 'properties', 'off'))).toMatchObject(boolean);
    expect(resolve(doc, at(personalization, 'properties', 'switched_at'))).toMatchObject(dateTime);
    expect(list(schema['required'])).not.toContain('personalization');

    const validate = compile(doc, schema);
    const base = {
      ...credentials,
      legal_versions: { privacy: 3, agreement: 2 },
      consent_at: switchedAt,
    };
    const local = { off: true, switched_at: switchedAt };
    check(validate, base, true);
    check(validate, { ...base, personalization: local }, true);
    check(
      validate,
      { ...base, personalization: { off: false, switched_at: '2026-10-02T01:30:00Z' } },
      true,
    );
    for (const invalid of [
      null,
      {},
      { off: true },
      { switched_at: switchedAt },
      { ...local, server_at: switchedAt },
      { ...local, off: 'false' },
      { ...local, switched_at: null },
      { ...local, switched_at: '2026-10-02' },
    ]) {
      check(validate, { ...base, personalization: invalid }, false);
    }
    check(validate, { ...base, personalization: local, personalization_off: true }, false);
    for (const example of examples(doc, media)) check(validate, example, true);
  },
);

it.each(loginResponses)(
  '[AC-CT-02ze#3] $path 成功示例返回布尔开关，旧响应仍可省略该字段',
  ({ path }) => {
    const doc = contract();
    const media = successMedia(doc, at(doc, 'paths', path, 'post'));
    const schema = resolve(doc, at(media, 'schema'));
    const data = resolve(doc, at(schema, 'properties', 'data'));
    const field = resolve(doc, at(data, 'properties', 'personalization_off'));
    expect(field).toMatchObject(boolean);
    expect(list(data['required'])).not.toContain('personalization_off');

    const validate = compile(doc, schema);
    for (const example of examples(doc, media)) {
      const response = object(example);
      const { personalization_off: off, ...oldData } = at(response, 'data');
      expect(off).toBeTypeOf('boolean');
      check(validate, response, true);
      check(validate, { ...response, data: oldData }, true);
      for (const value of [true, false, null, 'false']) {
        check(
          validate,
          { ...response, data: { ...oldData, personalization_off: value } },
          typeof value === 'boolean',
        );
      }
    }
  },
);

it('[AC-CT-02ze#4] 个性化同步的登录契约引用 BR-ID-13', () => {
  const doc = contract();
  const data = at(doc, 'components', 'schemas', 'LoginData');
  const result = resolve(doc, at(data, 'properties', 'personalization_off'));
  const descriptions = [data['description'], result['description']];
  for (const { name } of logins) {
    const post = at(doc, 'paths', `/v1/auth/login/${name}`, 'post');
    const body = resolve(doc, at(post, 'requestBody'));
    const schema = resolve(doc, at(body, 'content', 'application/json', 'schema'));
    const local = resolve(doc, at(schema, 'properties', 'personalization'));
    descriptions.push(post['description'], schema['description'], local['description']);
  }
  expect(descriptions).toContainEqual(expect.stringMatching(/\bBR-ID-13\b/u));
});

it('[AC-CT-02ze#5] 生成类型包含隐私读取、可选登录参数及返回开关', () => {
  const doc = contract();
  const id = text(at(doc, 'paths', privacyPath, 'get')['operationId']);
  const file = source('packages/contracts-ts/src/openapi.gen.ts');
  const get = property(property(namedInterface(file, 'paths'), privacyPath), 'get');
  expect(get.questionToken).toBeUndefined();
  expect(get.type?.getText(file)).toBe(`operations["${id}"]`);
  const operations = namedInterface(file, 'operations');
  expect(property(property(operations, id), '200').questionToken).toBeUndefined();
  const schemas = property(namedInterface(file, 'components'), 'schemas');
  const off = property(property(schemas, 'LoginData'), 'personalization_off');
  expect(off.questionToken).toBeDefined();
  expect(off.type?.getText(file)).toBe('boolean');
  for (const login of logins) {
    const request = property(schemas, `Login${login.id.slice('login'.length)}Request`);
    expect(property(request, 'personalization').questionToken).toBeDefined();
  }
});

it('[AC-CT-02ze#6] 生成的路由策略和登录请求校验同步个性化契约', () => {
  const platform = 'apps/api/src/modules/platform';
  const doc = contract();
  const paths = at(doc, 'paths');
  const get = at(paths, privacyPath, 'get');
  const id = text(get['operationId']);
  const tables = [
    [`${platform}/http/auth-routes.gen.ts`, 'CONTRACT_AUTH_ROUTES', { auth: 'login' }],
    [
      `${platform}/validation/signing-routes.gen.ts`,
      'CONTRACT_SIGNING_ROUTES',
      { signed: get['x-signed'] },
    ],
    [
      'apps/api/src/modules/risk/application/min-version-routes.gen.ts',
      'CONTRACT_MIN_VERSION_ROUTES',
      { operationId: id, gate: null, sessionScopes: ['full'] },
    ],
  ] as const;
  for (const [file, name, policy] of tables) {
    const rows = list(generated(file, name))
      .map(object)
      .filter((row) => row['path'] === privacyPath);
    expect(rows, name).toMatchObject([{ method: 'GET', ...policy }]);
  }

  const runtime = object(
    generated(`${platform}/validation/route-schemas.gen.ts`, 'CONTRACT_ROUTE_SCHEMAS'),
  );
  expect(Object.hasOwn(runtime, id)).toBe(get['x-implementation'] !== 'planned');
  for (const login of logins) {
    const post = at(paths, `/v1/auth/login/${login.name}`, 'post');
    if (post['x-implementation'] === 'planned') {
      expect(runtime).not.toHaveProperty(login.id);
      continue;
    }
    const body = at(runtime, login.id, 'body');
    const local = at(body, 'properties', 'personalization');
    closed(local, ['off', 'switched_at']);
    expect(at(local, 'properties', 'off')).toMatchObject(boolean);
    expect(at(local, 'properties', 'switched_at')).toMatchObject(dateTime);
    expect(list(body['required'])).not.toContain('personalization');
  }
});
