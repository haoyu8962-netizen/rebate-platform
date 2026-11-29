import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createShares } from '../../../../apps/api/src/modules/linking/application/shares.ts';
import {
  createUnionAuthUrl,
  type UnionAuthMethod,
  type UnionAuthUrlOptions,
} from '../../../../apps/api/src/modules/linking/application/union-auth-url.ts';
import {
  createDemoUnionAuthApps,
  createTaobaoUnionAuthApps,
  parseTaobaoSdkAppRef,
  parseTaobaoUserOAuthRef,
  taobaoSdkAppRef,
  taobaoUserOAuthRef,
} from '../../../../apps/api/src/modules/linking/infra/auth-apps.ts';
import { authAppsFor } from '../../../../apps/api/src/modules/linking/linking.module.ts';
import {
  createIdempotency,
  type AppConfig,
  type AppEnv,
  type HandlerResult,
} from '../../../../apps/api/src/modules/platform/index.ts';
import type { UnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { validate } from '../auth-url/kit.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import {
  compose as composeOpen,
  setup as setupOpen,
  TRACE,
  type Fixture,
} from '../open-taobao/kit.ts';
import {
  compose as composeShop,
  setup as setupShop,
  TRACE as SHOP_TRACE,
} from '../shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);
const APP_KEY = 'synthetic-taobao-union-key';
const REDIRECT = 'https://example.test/synthetic-oauth-callback';
const BAD_SDK_REF = 'taobao-sdk-app/v1/synthetic-invalid-sdk-reference';
const WEB_ALERT = 'linking.auth.taobao_app_unavailable';
const SDK_ALERT = 'linking.auth.sdk_app_key_unavailable';
const WEB_ONLY = ['web_code'] as const;
const SDK_ONLY = ['sdk_token'] as const;
const SDK_FIRST = ['sdk_token', 'web_code'] as const;
const WEB_FIRST = ['web_code', 'sdk_token'] as const;
const TRAILING_SPACE = `${APP_KEY} `;
const BAD_KEYS = [
  { problem: '尾空格', appKey: TRAILING_SPACE },
  { problem: '首空格', appKey: ` ${APP_KEY}` },
  { problem: '全空白', appKey: ' \t ' },
];
const ENTRIES = [
  { entry: 'auth-url', code: 30101 },
  { entry: 'auth-url 绑定失效', code: 30102 },
  { entry: '商品 open 未绑定', code: 30101 },
  { entry: '商品 open 绑定失效', code: 30102 },
] as const;
const CONFIGURATIONS = [
  { order: '仅 web_code', methods: WEB_ONLY },
  { order: 'sdk_token 在前', methods: SDK_FIRST },
  { order: 'web_code 在前', methods: WEB_FIRST },
];
const UNAVAILABLE_CASES = ENTRIES.flatMap((target) =>
  CONFIGURATIONS.flatMap((configuration) =>
    BAD_KEYS.map((badKey) => ({ ...target, ...configuration, ...badKey })),
  ),
);
type Entry = (typeof ENTRIES)[number]['entry'];
type AuthApps = UnionAuthUrlOptions['authApps'];

function stagingApps(account: string, appKey: string): AuthApps {
  const appConfig = {
    appEnv: 'staging',
    taobao: { appKey, secretFile: '' },
    taobaoUserOAuthRedirectUri: REDIRECT,
    taobaoInviterCode: 'synthetic-inviter',
    taobaoInviterAccountId: account,
  } satisfies Partial<AppConfig>;
  const adapter = {
    endpointMode: 'live',
    bindPublisher: vi.fn<NonNullable<UnionAdapter['bindPublisher']>>(),
  } as unknown as UnionAdapter;
  return authAppsFor(undefined, appConfig as AppConfig, { union: { adapter: () => adapter } });
}

function issuanceOptions(
  f: Pick<Fixture, 'appId' | 'options'> | Awaited<ReturnType<typeof setupShop>>,
  methods: readonly UnionAuthMethod[],
  authApps: AuthApps,
  appEnv: AppEnv = 'staging',
) {
  const error = vi.fn();
  const config = {
    configValue: async (appId: string, key: string) =>
      appId === f.appId && key === 'union.taobao.auth_methods.ios'
        ? { value: [...methods], version: 1 }
        : f.options.config.configValue(appId, key),
  };
  return { appEnv, authApps, config, logger: { warn: vi.fn(), error } };
}

function issue(f: Fixture, entry: Entry, options: ReturnType<typeof issuanceOptions>) {
  return entry === 'auth-url' || entry === 'auth-url 绑定失效'
    ? createUnionAuthUrl({ ...f.options, ...options }).get({
        platform: 'taobao',
        reportedClient: 'ios',
        traceId: TRACE,
      })
    : composeOpen(f, options)();
}

function response(request: Promise<HandlerResult>): Promise<HandlerResult> {
  return request.catch((error: unknown) => {
    // 主干对无法记录的网页应用抛出普通 Error。其他异常保留原样，交给先红检查识别。
    if (
      error instanceof Error &&
      error.constructor === Error &&
      error.message === 'linking: the taobao user OAuth cannot be recorded'
    ) {
      return expect.fail('坏 appKey 应让 web_code 降级，授权签发却抛错');
    }
    throw error;
  });
}

async function expectUnavailable(result: HandlerResult, code: 30101 | 30102) {
  expect(result).toMatchObject({ status: 422, envelope: { code } });
  expect(result.envelope.data).toEqual({ reason: 'auth_unavailable' });
  await validate(result.envelope, 'ErrorEnvelope');
}

function expectAlert(
  error: ReturnType<typeof issuanceOptions>['logger']['error'],
  event: string,
  appId: string,
  traceId: string,
  forbidden: readonly string[],
) {
  expect(error).toHaveBeenCalledTimes(1);
  const [fields] = error.mock.calls[0]!;
  expect(fields).toMatchObject({
    event,
    alert: event,
    app_id: appId,
    trace_id: traceId,
    client: 'ios',
  });
  const scalarTypes = ['string', 'number', 'boolean', 'undefined'];
  for (const value of Object.values(fields)) {
    expect(value === null || scalarTypes.includes(typeof value)).toBe(true);
  }
  const logged = JSON.stringify(error.mock.calls);
  for (const value of forbidden) {
    expect(logged).not.toContain(JSON.stringify(value).slice(1, -1));
  }
}

function appKeyAndRefs(appKey: string): string[] {
  return [
    appKey,
    ...(appKey.trim() === '' ? [] : [appKey.trim()]),
    taobaoSdkAppRef({ appKey }),
    taobaoUserOAuthRef({ appKey, redirectUri: REDIRECT }),
  ];
}

it.each(UNAVAILABLE_CASES)(
  '[AC-B1-04zzzzs#1] $entry 配置 $order 且 appKey 含 $problem 时返回 $code 并只告警一次',
  async ({ entry, code, methods, appKey }) => {
    const f = await setupOpen(database());
    if (code === 30102) await f.bind('invalid');
    const options = issuanceOptions(f, methods, stagingApps(f.account, appKey));
    const result = await response(issue(f, entry, options));

    await expectUnavailable(result, code);
    expect(await f.sessions()).toEqual([]);
    expectAlert(options.logger.error, WEB_ALERT, f.appId, TRACE, appKeyAndRefs(appKey));
  },
  60_000,
);

it('[AC-B1-04zzzzs#2] 店铺 open 的双方式共用坏 appKey 时返回 30101 且只告警一次', async () => {
  const f = await setupShop(database());
  const options = issuanceOptions(f, SDK_FIRST, stagingApps(f.account, TRAILING_SPACE));
  const result = await response(composeShop(f, options)());

  await expectUnavailable(result, 30101);
  expect(await f.sessions()).toEqual([]);
  expectAlert(options.logger.error, WEB_ALERT, f.appId, SHOP_TRACE, appKeyAndRefs(TRAILING_SPACE));
}, 60_000);

it('[AC-B1-04zzzzs#6] 店铺 open 绑定失效且双方式共用坏 appKey 时返回 30102 并只告警一次', async () => {
  const f = await setupShop(database());
  await f.bind('invalid');
  const options = issuanceOptions(f, SDK_FIRST, stagingApps(f.account, TRAILING_SPACE));
  const result = await response(composeShop(f, options)());

  await expectUnavailable(result, 30102);
  expect(await f.sessions()).toEqual([]);
  expectAlert(options.logger.error, WEB_ALERT, f.appId, SHOP_TRACE, appKeyAndRefs(TRAILING_SPACE));
}, 60_000);

it.each(ENTRIES.flatMap((target) => BAD_KEYS.map((badKey) => ({ ...target, ...badKey }))))(
  '[AC-B1-04zzzzs#7] $entry 的 appKey 含 $problem 时两种配置均返回 $code 且各告警一次，启用 web_code 后切换告警',
  async ({ entry, code, appKey }) => {
    const f = await setupOpen(database());
    if (code === 30102) await f.bind('invalid');
    const apps = stagingApps(f.account, appKey);
    const forbidden = appKeyAndRefs(appKey);

    for (const [methods, alert] of [
      [SDK_ONLY, SDK_ALERT],
      [SDK_FIRST, WEB_ALERT],
    ] as const) {
      const options = issuanceOptions(f, methods, apps);
      const result = await response(issue(f, entry, options));

      await expectUnavailable(result, code);
      expect(await f.sessions()).toEqual([]);
      expectAlert(options.logger.error, alert, f.appId, TRACE, forbidden);
    }
  },
  60_000,
);

function unexpectedShareRead(): never {
  return expect.fail('授权被拒绝时不应读取分享商品或返利预估');
}

it('[AC-B1-04zzzzs#3] 分享返回 30101 auth_unavailable 并只告警一次', async () => {
  const f = await setupOpen(database());
  const options = issuanceOptions(f, WEB_FIRST, stagingApps(f.account, TRAILING_SPACE));
  const deps = { ...f.options, ...options };
  const service = createShares({
    ...deps,
    authUrl: createUnionAuthUrl(deps),
    idempotency: createIdempotency({ db: deps.db, clock: deps.clock, logger: deps.logger }),
    verifiedBirthDate: async () => null,
    products: {
      listPlatforms: unexpectedShareRead,
      requirePlatform: unexpectedShareRead,
      resolveProductKey: unexpectedShareRead,
      isSameProduct: unexpectedShareRead,
      registerProductRef: unexpectedShareRead,
      readProductRef: unexpectedShareRead,
      takeRawItemId: unexpectedShareRead,
      filterCategories: unexpectedShareRead,
    },
    itemRefs: { verify: unexpectedShareRead },
    quoter: { quote: unexpectedShareRead },
  });
  const result = await response(
    service.create({
      body: { platform: 'taobao', product_key: 'tb:10001' },
      idempotencyKey: 'synthetic-share-taobao-1',
      traceId: TRACE,
      client: 'ios',
    }),
  );

  await expectUnavailable(result, 30101);
  expect(await f.sessions()).toEqual([]);
  expectAlert(options.logger.error, WEB_ALERT, f.appId, TRACE, appKeyAndRefs(TRAILING_SPACE));
}, 60_000);

async function expectIssued(
  result: HandlerResult,
  f: Fixture,
  methods: readonly UnionAuthMethod[],
  totalSessions: number,
) {
  expect(result).toMatchObject({
    status: 200,
    envelope: {
      code: 0,
      data: {
        auth_methods: methods,
        state: expect.stringMatching(/\S/),
        auth_url: expect.any(String),
      },
    },
  });
  await validate(result.envelope, 'UnionAuthUrlResponse');
  const data = result.envelope.data as { state: string; auth_url: string };
  expect(URL.canParse(data.auth_url)).toBe(true);
  const url = new URL(data.auth_url);
  expect(url.searchParams.get('state')).toBe(data.state);
  const rows = await f.sessions();
  expect(rows).toHaveLength(totalSessions);
  const matching = rows.filter((row) => row.state === data.state);
  expect(matching).toEqual([
    expect.objectContaining({
      user_id: f.a,
      device_id: f.device,
      link_id: null,
      client: 'ios',
      auth_methods: methods,
      auth_app_refs: expect.any(Object),
    }),
  ]);
  const refs = matching[0]!.auth_app_refs as Record<string, unknown>;
  expect(Object.keys(refs).sort()).toEqual([...methods].sort());
  if (methods.includes('web_code')) {
    expect(parseTaobaoUserOAuthRef(refs['web_code'])).toEqual({
      appKey: APP_KEY,
      redirectUri: REDIRECT,
    });
    expect(url.searchParams.get('client_id')).toBe(APP_KEY);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
  }
  if (methods.includes('sdk_token')) {
    expect(parseTaobaoSdkAppRef(refs['sdk_token'])).toEqual({ appKey: APP_KEY });
    expect(data).toHaveProperty('sdk_app_key', APP_KEY);
  } else {
    expect(data).not.toHaveProperty('sdk_app_key');
  }
}

it.each([
  { order: 'sdk_token 在前', methods: SDK_FIRST },
  { order: 'web_code 在前', methods: WEB_FIRST },
])(
  '[AC-B1-04zzzzs#4] $order 时保持可用方式的顺序。任一方式不可用时仅签发另一种并只告警一次',
  async ({ methods }) => {
    const f = await setupOpen(database());
    const good = createTaobaoUnionAuthApps({ appKey: APP_KEY, redirectUri: REDIRECT });
    const healthy = issuanceOptions(f, methods, good);
    await expectIssued(await response(issue(f, 'auth-url', healthy)), f, methods, 1);
    expect(healthy.logger.error).not.toHaveBeenCalled();

    const badSdk = issuanceOptions(f, methods, {
      ...good,
      resolve: (...args) =>
        args[3] === 'sdk_token' ? Promise.resolve({ ref: BAD_SDK_REF }) : good.resolve(...args),
    });
    await expectIssued(await response(issue(f, 'auth-url', badSdk)), f, WEB_ONLY, 2);
    expectAlert(badSdk.logger.error, SDK_ALERT, f.appId, TRACE, [
      BAD_SDK_REF,
      ...appKeyAndRefs(APP_KEY),
    ]);

    const invalid = createTaobaoUnionAuthApps({ appKey: TRAILING_SPACE, redirectUri: REDIRECT });
    const badWeb = issuanceOptions(f, methods, {
      ...good,
      resolve(...args) {
        return args[3] === 'web_code' ? invalid.resolve(...args) : good.resolve(...args);
      },
    });
    await expectIssued(await response(issue(f, 'auth-url', badWeb)), f, SDK_ONLY, 3);
    expectAlert(badWeb.logger.error, WEB_ALERT, f.appId, TRACE, appKeyAndRefs(TRAILING_SPACE));
  },
  60_000,
);

it('[AC-B1-04zzzzs#5] 合法配置照常签发，保留未配置和一般解析错误的处理', async () => {
  const f = await setupOpen(database());
  const good = createTaobaoUnionAuthApps({ appKey: APP_KEY, redirectUri: REDIRECT });
  const webOnly = issuanceOptions(f, WEB_ONLY, good);
  await expectIssued(await response(issue(f, 'auth-url', webOnly)), f, WEB_ONLY, 1);
  expect(webOnly.logger.error).not.toHaveBeenCalled();

  const prod = issuanceOptions(f, SDK_FIRST, good, 'prod');
  await expectIssued(await response(issue(f, 'auth-url', prod)), f, WEB_ONLY, 2);
  expect(prod.logger.error).not.toHaveBeenCalled();

  const before = await f.sessions();
  const missingRedirect = issuanceOptions(
    f,
    WEB_ONLY,
    createTaobaoUnionAuthApps({ appKey: APP_KEY, redirectUri: null }),
  );
  await expectUnavailable(await response(issue(f, 'auth-url', missingRedirect)), 30101);
  expect(missingRedirect.logger.error).not.toHaveBeenCalled();

  const missingApp = issuanceOptions(f, WEB_ONLY, stagingApps(f.account, ''));
  await expectUnavailable(await response(issue(f, 'auth-url', missingApp)), 30101);
  expect(missingApp.logger.error).not.toHaveBeenCalled();

  const prodMissing = issuanceOptions(f, SDK_FIRST, createDemoUnionAuthApps(), 'prod');
  await expect(issue(f, 'auth-url', prodMissing)).rejects.toThrow(
    'linking: no union application configured for prod',
  );
  expect(prodMissing.logger.error).not.toHaveBeenCalled();

  const failure = new Error('synthetic application resolver failure');
  const brokenResolver = issuanceOptions(f, WEB_ONLY, {
    ...good,
    resolve: () => Promise.reject(failure),
  });
  await expect(issue(f, 'auth-url', brokenResolver)).rejects.toBe(failure);
  expect(brokenResolver.logger.error).not.toHaveBeenCalled();
  expect(await f.sessions()).toEqual(before);

  const invalid = issuanceOptions(f, WEB_ONLY, stagingApps(f.account, TRAILING_SPACE));
  await expectUnavailable(await response(issue(f, 'auth-url', invalid)), 30101);
  expectAlert(invalid.logger.error, WEB_ALERT, f.appId, TRACE, appKeyAndRefs(TRAILING_SPACE));
  expect(await f.sessions()).toEqual(before);
}, 60_000);
