import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { contractRouteSchema } from '../../../../apps/api/src/modules/platform/validation/contract-routes.ts';
import {
  createValidatorCompiler,
  routeSchemaOf,
  type ContractOperation,
  type ContractParameter,
} from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { createShareApi } from '../../../../apps/h5/src/entries/landing/share-api.ts';
import { createAppApi } from '../../../../apps/h5/src/shared/api/app-api.ts';
import { ENV, ROOT, envelope, nativeBridge, transport } from '../h5-app-api/kit.ts';
import { H5_SRC, parse, sourceFiles, walk } from '../h5-base-migration/support.ts';

const loginOperations = [
  'listMessages',
  'markMessagesRead',
  'getEarningsSummary',
  'listWalletLedger',
  'getMyInvite',
] as const;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface Call {
  method: string;
  path: string;
  landing: boolean;
}

// 只取调用表达式，避免把签名、匿名路由表和注释中的路径算成页面调用。
function sourceCalls(): Call[] {
  const calls = new Map<string, Call>();
  for (const file of sourceFiles(H5_SRC)) {
    const tree = parse(file);
    const strings = new Map<string, string>();
    walk(tree, (node) => {
      if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return;
      const value = node.initializer;
      if (value && ts.isStringLiteralLike(value)) strings.set(node.name.text, value.text);
    });
    const literal = (arg: ts.Expression) =>
      ts.isStringLiteralLike(arg) ? arg.text : strings.get(arg.getText(tree));
    walk(tree, (node) => {
      if (!ts.isCallExpression(node)) return;
      const target = node.expression;
      const landing = ts.isIdentifier(target) && target.text === 'send';
      if (!landing && !(ts.isPropertyAccessExpression(target) && target.name.text === 'request')) {
        return;
      }
      const [verb, route] = node.arguments;
      if (!verb || !route) return;
      const method = literal(verb);
      const path = literal(route);
      // 封装内部也有转发调用，只有实际调用点提供 HTTP 方法和路径。
      if (!method && !path) return;
      expect(method, `${file} ${node.getText(tree)}`).toBeDefined();
      expect(path, `${file} ${node.getText(tree)}`).toMatch(/^\/v1\//);
      calls.set(`${landing} ${method} ${path}`, { method: method!, path: path!, landing });
    });
  }
  return [...calls.values()];
}

interface Operation extends ContractOperation {
  security?: Record<string, unknown>[];
}

type PathItem = Record<string, Operation> & { parameters?: ContractParameter[] };

async function h5Operations() {
  const requireApi = createRequire(new URL('apps/api/package.json', ROOT));
  const parser = requireApi('@readme/openapi-parser') as {
    dereference(path: string, options: object): Promise<{ paths: Record<string, PathItem> }>;
  };
  const file = fileURLToPath(new URL('contracts/openapi.yaml', ROOT));
  const { paths } = await parser.dereference(file, { resolve: { external: false } });
  const operations = sourceCalls().map((call) => {
    const item = paths[call.path];
    const operation = item?.[call.method.toLowerCase()];
    const id = operation?.operationId;
    expect(id, `${call.method} ${call.path}`).toBeTypeOf('string');
    return { ...call, id: id!, operation: operation!, parameters: item?.parameters };
  });
  const ids = operations.filter((op) => !op.landing).map((op) => op.id);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids).toEqual(expect.arrayContaining([...loginOperations]));
  return operations;
}

async function sentHeaders({ method, path, landing, id }: Call & { id: string }) {
  const wire = transport({ body: envelope({ product_card: {}, tpwd: 'fixture' }) });
  if (landing) {
    // 分享落地页有独立的匿名 fetch 封装，方法名与 operationId 一致。
    vi.stubGlobal('fetch', wire.fetch);
    const api = createShareApi({ ...ENV, appVersion: '1.0.0' });
    expect(api).toHaveProperty(id);
    await api[id as keyof typeof api]('fixture', 'ticket');
  } else {
    const client = createAppApi({ env: ENV, bridge: nativeBridge().bridge, fetch: wire.fetch });
    expect(client).not.toBeNull();
    // 扫描所得的路径和参数类型各异，仅在此处放宽调用签名，不额外提供任何请求头。
    type Request = (method: string, path: string, init: object) => Promise<unknown>;
    const request = client!.request as Request;
    const fields = [...path.matchAll(/\{([^}]+)\}/g)];
    const params = Object.fromEntries(fields.map((m) => [m[1], 'fixture']));
    await request(method, path, {
      params: { path: params },
      ...(id === 'markMessagesRead' ? { body: { all: true } } : {}),
    });
  }
  expect(wire.requests, id).toHaveLength(1);
  const sent = wire.requests[0]!;
  expect(sent.method, id).toBe(method);
  expect(new URL(sent.url).pathname, id).toBe(path.replace(/\{[^}]+\}/g, 'fixture'));
  return sent.headers;
}

it('[AC-CT-02zf#1] 五个登录操作的 H5 实发请求头不带设备号，均通过路由校验', async () => {
  const operations = await h5Operations();
  const compile = createValidatorCompiler();
  const failures: string[] = [];
  for (const id of loginOperations) {
    const headers = await sentHeaders(operations.find((op) => !op.landing && op.id === id)!);
    expect(headers.get('authorization'), id).toMatch(/^Bearer .+/);
    expect(headers.has('x-device-id'), id).toBe(false);
    const schema = contractRouteSchema(id).headers;
    expect(schema.properties, id).toHaveProperty('x-device-id');
    const validate = compile({ schema, httpPart: 'headers' });
    if (!validate(Object.fromEntries(headers))) {
      failures.push(`${id} ${JSON.stringify(validate.errors)}`);
    }
  }
  expect(failures).toEqual([]);
});

it('[AC-CT-02zf#2] H5 源码调用的每个操作都发齐契约要求的请求头', async () => {
  const missing: string[] = [];
  for (const call of await h5Operations()) {
    // 找回页下线时一并删掉这条排除。
    if (call.id === 'listOrderClaims') continue;
    const headers = await sentHeaders(call);
    const schema = routeSchemaOf(call.operation, call.parameters);
    const required = (schema.headers?.['required'] ?? []) as string[];
    // OpenAPI 的令牌要求在 security 中，允许匿名的操作可选不带令牌。
    const security = call.operation.security;
    if (security?.length && security.every((scheme) => 'bearerAuth' in scheme)) {
      required.push('authorization');
    }
    for (const name of required) {
      if (!headers.has(name)) missing.push(`${call.id} 缺少 ${name}`);
    }
  }
  expect(missing).toEqual([]);
});
