import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { APP_CONFIG, FixedClock, type AppConfig, type RootLogger } from '../platform/index.ts';
import { UnionError, type UnionEndpoint } from './domain/types.ts';
import type { UnionRegistry } from './infra/registry.ts';
import type { TaobaoWarning } from './infra/taobao/response.ts';
import {
  jdProductKeyMode,
  logTaobaoPriceWarning,
  logTaobaoWarning,
  UNION_CALL_READS,
  UNION_ENDPOINTS,
  UNION_ENDPOINTS_DIR,
  UNION_REGISTRY,
  UnionModule,
  type PriceConfigSource,
  type UnionCallReads,
  type UnionReadScope,
} from './union.module.ts';

// B1-06zq: the live pdd adapter below is assembled with synthetic credentials; no file is opened.
vi.mock('../platform/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../platform/index.ts')>()),
  openPddCredentials: async () => async () => ({
    clientId: 'synthetic-client',
    clientSecret: 'synthetic',
  }),
}));

interface FactoryProvider {
  readonly provide: unknown;
  readonly inject: readonly unknown[];
  readonly useFactory: (config: AppConfig) => Promise<readonly UnionEndpoint[]>;
}

function endpointsFactory(directory?: string): FactoryProvider {
  const providers: readonly unknown[] = UnionModule.forRoot(directory).providers ?? [];
  const provider = providers.find(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      'provide' in value &&
      value.provide === UNION_ENDPOINTS,
  );
  if (provider === undefined) throw new Error('UNION_ENDPOINTS provider missing');
  return provider as FactoryProvider;
}

function config(appEnv: AppConfig['appEnv'], unionEndpointOverrideDir?: string | null): AppConfig {
  return {
    appEnv,
    logLevel: 'silent',
    clockNow: undefined,
    exitAfterInit: false,
    apiHost: '127.0.0.1',
    apiPort: 3100,
    streamPort: 3101,
    adminPort: 3102,
    keyring: null,
    jwt: null,
    ...(unionEndpointOverrideDir === undefined ? {} : { unionEndpointOverrideDir }),
  };
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return await run();
  } catch (error) {
    return error;
  }
}

it('[AC-B1-04y-UNIT#4] UNION_ENDPOINTS 只注入 APP_CONFIG；未设覆盖目录时读镜像目录', async () => {
  const provider = endpointsFactory();
  expect(provider.inject).toEqual([APP_CONFIG]);
  for (const absent of [undefined, null, '']) {
    const endpoints = await provider.useFactory(config('staging', absent));
    expect(endpoints.map((endpoint) => endpoint.platform).sort()).toEqual(['jd', 'pdd', 'taobao']);
  }
  expect(UNION_ENDPOINTS_DIR.endsWith(join('config', 'union-endpoints') + '/')).toBe(true);
});

it('[AC-B1-04y-UNIT#5] staging 覆盖目录缺失时启动失败，不退回镜像目录', async () => {
  const absent = join(UNION_ENDPOINTS_DIR, 'unit-absent-override');
  const result = await settle(() => endpointsFactory().useFactory(config('staging', absent)));
  expect(result).toBeInstanceOf(UnionError);
  expect(result).toMatchObject({ code: 'invalid_endpoint' });
});

it('[AC-B1-04y-UNIT#6] 手工构造的非 staging 配置带覆盖目录即拒绝，不读该目录', async () => {
  for (const appEnv of ['local', 'test', 'prod'] as const) {
    const result = await settle(() =>
      endpointsFactory().useFactory(config(appEnv, UNION_ENDPOINTS_DIR)),
    );
    expect(result).toBeInstanceOf(UnionError);
    expect(result).toMatchObject({ code: 'invalid_endpoint' });
  }
});

/** The flat fields of every logger.warn call made by `run`. */
function warnFields(run: (logger: RootLogger) => void): unknown[] {
  const warn = vi.fn();
  run({ warn } as unknown as RootLogger);
  return warn.mock.calls.map((call) => call[0]);
}

it('[AC-B1-04zzzzg-UNIT#4] logTaobaoWarning 按码分事件：code 11 记权限事件（字段照旧），价格类 / 行校验类 / 其他码各记自己的事件且只有 event / method / code，图片主机照旧', () => {
  const method = 'unit.method';
  expect(
    warnFields((logger) => {
      logTaobaoWarning(logger, { method, code: '11', sub_code: 'unit.sub' });
      logTaobaoWarning(logger, { method, code: '11' });
    }),
  ).toEqual([
    { event: 'TAOBAO_API_PERMISSION_DENIED', method, code: '11', sub_code: 'unit.sub' },
    { event: 'TAOBAO_API_PERMISSION_DENIED', method, code: '11' },
  ]);
  for (const code of ['PRICE_ANOMALY', 'PRICE_CALC_DIFF', 'PRICE_PROMO_UNKNOWN']) {
    expect(warnFields((logger) => logTaobaoWarning(logger, { method, code }))).toEqual([
      { event: 'TAOBAO_PRICE_WARNING', method, code },
    ]);
  }
  for (const code of ['invalid_item', 'invalid_commission']) {
    expect(warnFields((logger) => logTaobaoWarning(logger, { method, code }))).toEqual([
      { event: 'TAOBAO_SEARCH_ROW_INVALID', method, code },
    ]);
  }
  expect(
    warnFields((logger) => logTaobaoWarning(logger, { method, code: '7', sub_code: 'unit.sub' })),
  ).toEqual([{ event: 'TAOBAO_WARNING_UNKNOWN', method, code: '7' }]);
  const imageHost = { method, code: 'dataoke_image_host_dropped', host: 'img.unit', count: 3 };
  expect(warnFields((logger) => logTaobaoWarning(logger, imageHost))).toEqual([
    { event: 'DATAOKE_IMAGE_HOST_DROPPED', method, host: 'img.unit', count: 3 },
  ]);
});

it('[AC-B1-04zzzzq-UNIT#10] logTaobaoWarning 把备案鉴权拒绝记成一条平铺告警：只有 event / code / sub_code / auth_method', () => {
  const method = 'taobao.tbk.sc.publisher.info.save';
  expect(
    warnFields((logger) => {
      logTaobaoWarning(logger, {
        method,
        code: '27',
        sub_code: 'isv.invalid-session',
        auth_method: 'sdk_token',
      } as TaobaoWarning);
      logTaobaoWarning(logger, { method, code: '11', auth_method: 'web_code' } as TaobaoWarning);
    }),
  ).toEqual([
    {
      event: 'TAOBAO_PUBLISHER_AUTH_REJECTED',
      code: '27',
      sub_code: 'isv.invalid-session',
      auth_method: 'sdk_token',
    },
    { event: 'TAOBAO_PUBLISHER_AUTH_REJECTED', code: '11', auth_method: 'web_code' },
  ]);
});

it('[AC-B1-04zzzzg-UNIT#5] logTaobaoPriceWarning 记 TAOBAO_PRICE_WARNING：只有 event / method / code，未知优惠另带 promotion_title', () => {
  const method = 'unit.method';
  expect(
    warnFields((logger) => {
      logTaobaoPriceWarning(logger, { method, code: 'PRICE_CALC_DIFF' });
      logTaobaoPriceWarning(logger, {
        method,
        code: 'PRICE_PROMO_UNKNOWN',
        promotion_title: '单元优惠',
      });
    }),
  ).toEqual([
    { event: 'TAOBAO_PRICE_WARNING', method, code: 'PRICE_CALC_DIFF' },
    {
      event: 'TAOBAO_PRICE_WARNING',
      method,
      code: 'PRICE_PROMO_UNKNOWN',
      promotion_title: '单元优惠',
    },
  ]);
});

/** A caller's read scope in miniature: what was read once answers again, a failure included. */
function memoScope() {
  const known = new Map<object, Map<string, Promise<unknown>>>();
  const readScope: UnionReadScope = <T>(
    reader: object,
    key: string,
    _what: string,
    load: () => Promise<T>,
  ): Promise<T> => {
    const byKey = known.get(reader) ?? new Map<string, Promise<unknown>>();
    known.set(reader, byKey);
    const value = byKey.get(key) ?? load();
    byKey.set(key, value);
    return value as Promise<T>;
  };
  return readScope;
}

/** The module's factories over a configuration port and a database whose reads are counted. */
function callReads(options: { configValue?: () => Promise<unknown>; selectError?: Error }) {
  const readScope = memoScope();
  const configValue = vi.fn(options.configValue ?? (async () => null));
  const execute = vi.fn(() => Promise.reject(options.selectError ?? new Error('unit: no select')));
  const query = { executeTakeFirst: execute } as Record<string, unknown>;
  for (const name of ['withSchema', 'selectFrom', 'select', 'where', 'orderBy', 'limit']) {
    query[name] = () => query;
  }
  const reader = {
    configValue: (appId: string, key: string) =>
      readScope(reader, JSON.stringify([appId, key]), key, () =>
        (configValue as (...args: string[]) => Promise<unknown>)(appId, key),
      ),
  };
  const module = UnionModule.forRoot(undefined, { config: () => reader, readScope });
  const providers = (module.providers ?? []) as unknown as readonly {
    readonly provide: unknown;
    readonly useFactory?: (...args: unknown[]) => unknown;
  }[];
  const build = (token: unknown, ...args: unknown[]): unknown => {
    const factory = providers.find(
      ({ provide }) => provide === token || String(provide) === `Symbol(${String(token)})`,
    )?.useFactory;
    if (factory === undefined) throw new Error('unit: union provider missing');
    return factory(...args);
  };
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  build('UNION_QUERY_PID_SOURCE', query);
  const priceConfig = build('UNION_TAOBAO_PRICE_CONFIG', query, {}) as PriceConfigSource;
  const reads = build(UNION_CALL_READS, logger) as UnionCallReads;
  return { build, configValue, execute, logger, priceConfig, reads };
}

it('[AC-B1-06zq-UNIT#9] 京东：事务前只读 product_key.jd.mode；读失败不在 prepare 抛，用到它的调用抛，不再读一次', async () => {
  const { configValue, execute, logger, priceConfig, reads } = callReads({
    configValue: () => Promise.reject(new RangeError('synthetic: store unavailable')),
  });
  await expect(reads.prepare({ appId: 'unit-app', platform: 'jd' })).resolves.toBeUndefined();
  expect(configValue.mock.calls).toEqual([['unit-app', 'product_key.jd.mode']]);
  expect(execute).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();

  await expect(
    jdProductKeyMode(priceConfig, logger as unknown as RootLogger).read('unit-app'),
  ).rejects.toMatchObject({ code: 'upstream_unavailable' });
  expect(configValue).toHaveBeenCalledTimes(1);
});

it('[AC-B1-06zq-UNIT#10] 拼多多：查询位读失败不在 prepare 抛，真实适配器的 getItem 以原错误失败，不再查库、不发请求', async () => {
  const fetching = vi.fn(() => Promise.reject(new Error('unit: network is forbidden')));
  vi.stubGlobal('fetch', fetching);
  try {
    const selectError = new RangeError('synthetic: database unavailable');
    const { build, configValue, execute, logger, reads } = callReads({ selectError });
    const endpoints = await endpointsFactory().useFactory(config('staging'));
    const live = endpoints.map((endpoint) =>
      endpoint.platform === 'pdd'
        ? { ...endpoint, mode: 'live' as const, baseUrl: 'https://unit.invalid/api' }
        : endpoint,
    );
    const registry = (await build(
      UNION_REGISTRY,
      live,
      { ...config('staging'), pddQueryCustomParameters: '{"uid":"synthetic"}' },
      new FixedClock('2026-12-23T00:00:00.000Z'),
      logger,
    )) as UnionRegistry;

    await expect(reads.prepare({ appId: 'unit-app', platform: 'pdd' })).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(configValue).not.toHaveBeenCalled();

    const ref = { platform: 'pdd' as const, goods_sign: 'synthetic-goods-sign' };
    const ctx = { appId: 'unit-app', requestId: 'unit-trace', purpose: 'online' as const };
    await expect(registry.get('pdd').getItem(ref as never, ctx)).rejects.toBe(selectError);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(fetching).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
