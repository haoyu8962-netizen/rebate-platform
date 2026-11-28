import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import {
  createUnionAuthUrl,
  type UnionAuthMethod,
  type UnionAuthUrlOptions,
} from '../../../../apps/api/src/modules/linking/application/union-auth-url.ts';
import {
  createTaobaoUnionAuthApps,
  parseTaobaoSdkAppRef,
} from '../../../../apps/api/src/modules/linking/infra/auth-apps.ts';
import type { AppEnv, HandlerResult } from '../../../../apps/api/src/modules/platform/index.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import { expireSite } from '../open-taobao-auth-order/kit.ts';
import { compose, setup, TRACE, type Fixture } from '../open-taobao/kit.ts';

const database = databaseFixture(createTestDatabase);
const SDK_KEY = 'synthetic-sdk-union-app';
const WEB_KEY = 'synthetic-web-oauth-app';
const REDIRECT = 'https://example.test/synthetic-oauth-callback';
const BAD_REF = 'taobao-sdk-app/v1/synthetic-malformed-reference';
const WEB_ONLY = ['web_code'] as const;
const SDK_ONLY = ['sdk_token'] as const;
const BOTH = ['sdk_token', 'web_code'] as const;
const WEB_FIRST = ['web_code', 'sdk_token'] as const;
type Entry = 'auth-url' | 'open 30101' | 'open 30102';
type AuthApps = UnionAuthUrlOptions['authApps'];

function authApps(badRef?: string): AuthApps {
  const web = createTaobaoUnionAuthApps({ appKey: WEB_KEY, redirectUri: REDIRECT });
  const sdk = createTaobaoUnionAuthApps({ appKey: SDK_KEY, redirectUri: REDIRECT });
  return {
    ...web,
    async resolve(...args) {
      if (args[3] === 'web_code') return web.resolve(...args);
      const issued = await sdk.resolve(...args);
      return badRef === undefined ? issued : { ...issued, ref: badRef };
    },
  };
}

function issue(
  f: Fixture,
  entry: Entry,
  methods: readonly UnionAuthMethod[],
  options: {
    readonly apps?: AuthApps;
    readonly appEnv?: AppEnv;
    readonly platform?: 'taobao' | 'pdd';
    readonly error?: (...args: unknown[]) => void;
  } = {},
): Promise<HandlerResult> {
  const deps = {
    ...f.options,
    appEnv: options.appEnv ?? 'staging',
    authApps: options.apps ?? authApps(),
    config: {
      configValue: async (appId: string, key: string) =>
        appId === f.appId && key === 'union.taobao.auth_methods.ios'
          ? { value: [...methods], version: 1 }
          : f.options.config.configValue(appId, key),
    },
    logger: { warn: f.warn, error: options.error ?? vi.fn() },
  };
  if (entry !== 'auth-url') return compose(f, deps)();
  const request = {
    platform: options.platform ?? 'taobao',
    reportedClient: 'ios' as const,
    traceId: TRACE,
    sdk_app_key: 'synthetic-untrusted-client-app',
  };
  return createUnionAuthUrl(deps).get(request);
}

function entryCode(entry: Entry): number {
  if (entry === 'open 30102') return 30102;
  return entry === 'open 30101' ? 30101 : 0;
}

async function expectIssued(
  result: HandlerResult,
  f: Fixture,
  entry: Entry,
  methods: readonly UnionAuthMethod[],
  expectedLinkId = f.row.link_id,
) {
  const code = entryCode(entry);
  expect(result).toMatchObject({
    status: code === 0 ? 200 : 422,
    envelope: {
      code,
      data: { auth_url: expect.any(String), state: expect.any(String), auth_methods: methods },
    },
  });
  const data = result.envelope.data as { state: string; sdk_app_key?: string };
  const rows = (await f.sessions()).filter((row) => row.state === data.state);
  expect(rows).toEqual([
    expect.objectContaining({
      platform: 'taobao',
      client: 'ios',
      link_id: entry === 'auth-url' ? null : expectedLinkId,
      auth_methods: methods,
    }),
  ]);
  const refs = rows[0]?.auth_app_refs as Record<string, unknown> | null;
  expect(refs).toEqual(Object.fromEntries(methods.map((method) => [method, expect.any(String)])));
  if (!methods.includes('sdk_token')) {
    expect(data).not.toHaveProperty('sdk_app_key');
    return;
  }
  const recorded = parseTaobaoSdkAppRef(refs?.['sdk_token']);
  expect(recorded).toEqual({ appKey: SDK_KEY });
  expect(data).toHaveProperty('sdk_app_key', recorded?.appKey);
}

function expectNoIssuance(result: HandlerResult, code: number, reason?: string) {
  expect(result).toMatchObject({ status: 422, envelope: { code } });
  expect(result.envelope.data).toEqual(reason === undefined ? undefined : { reason });
}

it.each([
  ['auth-url', BOTH],
  ['open 30101', BOTH],
  ['open 30102', BOTH],
  ['auth-url', SDK_ONLY],
  ['auth-url', WEB_FIRST],
  ['open 30101', WEB_FIRST],
  ['open 30102', WEB_FIRST],
] as const)(
  '[AC-B1-04zzzzr#1] %s 配置 %j 下发当前 state 的 SDK 应用标识，网页授权配置没有该字段',
  async (entry, methods) => {
    const f = await setup(database());
    if (entry === 'open 30102') await f.bind('invalid');
    await expectIssued(await issue(f, entry, WEB_ONLY), f, entry, WEB_ONLY);
    await expectIssued(await issue(f, entry, methods), f, entry, methods);
    expect(await f.sessions()).toHaveLength(2);
  },
  60_000,
);

it('[AC-B1-04zzzzr#2] 同一配置在生产只下发网页授权，在 staging 才附上 state 的 SDK 应用标识', async () => {
  const f = await setup(database());
  await expectIssued(await issue(f, 'auth-url', BOTH, { appEnv: 'prod' }), f, 'auth-url', WEB_ONLY);
  await expectIssued(await issue(f, 'auth-url', BOTH), f, 'auth-url', BOTH);
  expect(await f.sessions()).toHaveLength(2);
}, 60_000);

it('[AC-B1-04zzzzr#3] SDK 配置只影响淘宝授权，拼多多授权仍只下发自己的跳转与 state', async () => {
  const pdd = await setup(database(), 'detail', 'pdd');
  const result = await issue(pdd, 'auth-url', BOTH, { platform: 'pdd' });
  expect(result).toMatchObject({
    status: 200,
    envelope: {
      code: 0,
      data: {
        auth_url: expect.any(String),
        auth_jump: expect.any(Object),
        state: expect.any(String),
      },
    },
  });
  expect(result.envelope.data).not.toHaveProperty('sdk_app_key');
  expect(result.envelope.data).not.toHaveProperty('auth_methods');
  expect(await pdd.sessions()).toEqual([
    expect.objectContaining({ platform: 'pdd', auth_methods: null, auth_app_refs: null }),
  ]);

  const taobao = await setup(database());
  await expectIssued(await issue(taobao, 'auth-url', BOTH), taobao, 'auth-url', BOTH);
}, 60_000);

it.each([
  { scenario: '站长授权失效', reason: 'auth_unavailable', code: 30101 },
  { scenario: '分享者授权失效', reason: 'sharer_auth_invalid', code: 30102 },
  { scenario: '绑定已停用', reason: undefined, code: 30153 },
] as const)(
  '[AC-B1-04zzzzr#4] SDK 已开启时，$scenario 的 open 拒绝响应也不带应用标识或新 state',
  async ({ reason, code }) => {
    const f = await setup(database(), reason === 'sharer_auth_invalid' ? 'share' : 'detail');
    const eligible = await issue(f, 'open 30101', BOTH);
    const before = await f.sessions();
    let expectedLinkId: string | undefined;
    if (reason === 'auth_unavailable') await expireSite(f);
    if (reason === 'sharer_auth_invalid') {
      expectedLinkId = (await f.links()).find((link) => link.link_id !== f.row.link_id)?.link_id;
      expect(expectedLinkId).toBeDefined();
      await f.bind('active', f.b);
      f.opener(f.b);
    }
    if (code === 30153) await f.bind('blocked');

    expectNoIssuance(await issue(f, 'open 30101', BOTH), code, reason);
    if (reason !== 'sharer_auth_invalid') {
      expectNoIssuance(await issue(f, 'auth-url', BOTH), code, reason);
    }
    expect(await f.sessions()).toEqual(before);
    await expectIssued(eligible, f, 'open 30101', BOTH, expectedLinkId);
  },
  60_000,
);

function expectAlert(error: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>, appId: string) {
  expect(error).toHaveBeenCalledTimes(1);
  const fields = error.mock.calls[0]?.[0] as Record<string, unknown>;
  expect(fields).toMatchObject({
    event: expect.stringMatching(/\S/),
    alert: expect.stringMatching(/\S/),
    app_id: appId,
    trace_id: TRACE,
  });
  expect(fields['alert']).toBe(fields['event']);
  const deviceFields = Object.entries(fields).filter(
    ([key]) => !['event', 'alert', 'app_id', 'trace_id'].includes(key),
  );
  expect(deviceFields.map(([, value]) => value)).toEqual(['ios']);
  expect(JSON.stringify(error.mock.calls)).not.toContain(BAD_REF);
}

it.each([
  { entry: 'auth-url', badRef: BAD_REF, kind: '损坏' },
  { entry: 'open 30101', badRef: BAD_REF, kind: '损坏' },
  { entry: 'open 30102', badRef: BAD_REF, kind: '损坏' },
  { entry: 'auth-url', badRef: '', kind: '缺失' },
  { entry: 'open 30101', badRef: '', kind: '缺失' },
  { entry: 'open 30102', badRef: '', kind: '缺失' },
] as const)(
  '[AC-B1-04zzzzr#5] $entry 的 SDK 应用引用 $kind 时告警并只保留网页授权，无剩余方式时不签 state',
  async ({ entry, badRef }) => {
    const f = await setup(database());
    if (entry === 'open 30102') await f.bind('invalid');
    const error = vi.fn<(...args: unknown[]) => void>();
    const apps = authApps(badRef);

    const issued = await issue(f, entry, BOTH, { apps, error }).catch((cause: unknown) => ({
      rejected: String(cause),
    }));
    expect(issued).not.toHaveProperty('rejected');
    await expectIssued(issued as HandlerResult, f, entry, WEB_ONLY);
    expectAlert(error, f.appId);
    const before = await f.sessions();

    error.mockClear();
    const code = entry === 'open 30102' ? 30102 : 30101;
    expectNoIssuance(await issue(f, entry, SDK_ONLY, { apps, error }), code, 'auth_unavailable');
    expectAlert(error, f.appId);
    expect(await f.sessions()).toEqual(before);
  },
  60_000,
);
