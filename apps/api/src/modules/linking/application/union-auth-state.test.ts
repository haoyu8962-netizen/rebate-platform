// B1-04zzzzq r2 (money review S1): unit tests of the Taobao authorization plan — the web page
// callback is web_code's alone, so staging / prod without it still issue sdk_token. Values only.
import { expect, it, vi } from 'vitest';
import { AuthConfigError } from './union-auth-reads.ts';
import {
  SDK_APP_KEY_UNAVAILABLE,
  SdkAppUnavailableError,
  TAOBAO_APP_UNAVAILABLE,
  TaobaoAppUnavailableError,
  issuableTaobaoMethods,
  taobaoAuthUrl,
  taobaoAuthUrlPlan,
  taobaoIssuedMethods,
  type UnionAuthAppsPort,
} from './union-auth-state.ts';

const APP_KEY = 'unit-app-key';
const REDIRECT = 'https://user-auth.example.test/callback';
const STATE = 'st_unit-state';

const port = (appKey: string | null, redirectUri: string | null): UnionAuthAppsPort => ({
  taobaoUserOAuth: { appKey, redirectUri },
  resolve: async () => ({ ref: 'unit-ref' }),
});

it('[AC-B1-04zzzzq-UNIT#8] staging / prod 有应用标识、缺网页回调 → 只签 sdk_token；只配 web_code 时无可签方式', () => {
  for (const env of ['staging', 'prod'] as const) {
    for (const redirect of [null, '']) {
      const plan = taobaoAuthUrlPlan(port(APP_KEY, redirect), env);
      expect(plan).toEqual({ kind: 'sdk_only', appKey: APP_KEY });
      expect(issuableTaobaoMethods(plan, ['sdk_token'])).toEqual(['sdk_token']);
      expect(issuableTaobaoMethods(plan, ['sdk_token', 'web_code'])).toEqual(['sdk_token']);
      expect(issuableTaobaoMethods(plan, ['web_code', 'sdk_token'])).toEqual(['sdk_token']);
      expect(issuableTaobaoMethods(plan, ['web_code'])).toEqual([]);
    }
  }
});

it('[AC-B1-04zzzzq-UNIT#8] 缺应用标识照旧不可签；local / test 缺任一项照旧合成地址；配齐照旧真实 OAuth', () => {
  for (const env of ['staging', 'prod'] as const) {
    expect(taobaoAuthUrlPlan(port(null, REDIRECT), env)).toEqual({ kind: 'unavailable' });
    expect(taobaoAuthUrlPlan(port('', null), env)).toEqual({ kind: 'unavailable' });
    const plan = taobaoAuthUrlPlan(port(APP_KEY, REDIRECT), env);
    expect(plan).toEqual({ kind: 'oauth', appKey: APP_KEY, redirectUri: REDIRECT });
    expect(issuableTaobaoMethods(plan, ['sdk_token', 'web_code'])).toEqual([
      'sdk_token',
      'web_code',
    ]);
  }
  for (const env of ['local', 'test'] as const) {
    expect(taobaoAuthUrlPlan(port(APP_KEY, null), env)).toEqual({ kind: 'synthetic' });
    expect(taobaoAuthUrlPlan(port(null, REDIRECT), env)).toEqual({ kind: 'synthetic' });
  }
});

it('[AC-B1-04zzzzq-UNIT#8] sdk_only 的 auth_url 是合法 uri：真实授权地址，只带应用标识、state 与无线端样式', () => {
  const address = taobaoAuthUrl({ kind: 'sdk_only', appKey: APP_KEY }, STATE);
  expect(URL.canParse(address)).toBe(true);
  const url = new URL(address);
  expect(`${url.origin}${url.pathname}`).toBe('https://oauth.taobao.com/authorize');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: APP_KEY,
    state: STATE,
    view: 'wap',
  });
  expect(url.searchParams.has('redirect_uri')).toBe(false);
  expect(url.searchParams.has('response_type')).toBe(false);
});

// B1-04zzzzr: the issued methods, their references and the sdk app key of the recorded reference.
const SDK_REF = 'unit-sdk-ref';
const WEB_REF = 'unit-web-ref';
const UNIT_SDK_KEY = 'unit-sdk-app-key';
const TRACE = 'unit-trace';

function refPort(sdkRef: string, parse?: (ref: string) => string | null): UnionAuthAppsPort {
  return {
    resolve: async (_app, _env, _client, method) => ({
      ref: method === 'sdk_token' ? sdkRef : WEB_REF,
    }),
    ...(parse === undefined ? {} : { sdkAppKey: parse }),
  };
}

const parseUnit = (ref: string) => (ref === SDK_REF ? UNIT_SDK_KEY : null);

it('[AC-B1-04zzzzr-UNIT#1] sdk_app_key 取自本次记下的 sdk_token 引用，方式顺序不变，不打告警', async () => {
  for (const methods of [
    ['sdk_token', 'web_code'],
    ['web_code', 'sdk_token'],
    ['sdk_token'],
  ] as const) {
    const error = vi.fn();
    const parse = vi.fn(parseUnit);
    const issued = await taobaoIssuedMethods(
      refPort(SDK_REF, parse),
      'staging',
      { appId: 'unit-app', client: 'ios', traceId: TRACE, logger: { error } },
      methods,
    );
    expect(issued.methods).toEqual(methods);
    expect(issued.sdkAppKey).toBe(UNIT_SDK_KEY);
    expect(issued.refs['sdk_token']).toBe(SDK_REF);
    expect(parse).toHaveBeenCalledExactlyOnceWith(SDK_REF);
    expect(error).not.toHaveBeenCalled();
  }
  const web = await taobaoIssuedMethods(
    refPort(SDK_REF, parseUnit),
    'staging',
    { appId: 'unit-app', client: 'ios', traceId: TRACE, logger: undefined },
    ['web_code'],
  );
  expect(web).toEqual({ methods: ['web_code'], refs: { web_code: WEB_REF }, sdkAppKey: null });
});

it('[AC-B1-04zzzzr-UNIT#2] 引用为空、空白或取不出 appKey：去掉 sdk_token、打一条只含平铺字段的 error 告警', async () => {
  for (const [sdkRef, parse] of [
    ['', parseUnit],
    ['   ', parseUnit],
    ['unit-broken-ref', parseUnit],
    ['unit-broken-ref', () => ''],
    ['unit-broken-ref', () => ' padded '],
  ] as const) {
    const error = vi.fn();
    const issued = await taobaoIssuedMethods(
      refPort(sdkRef, parse),
      'staging',
      { appId: 'unit-app', client: 'android', traceId: TRACE, logger: { error } },
      ['sdk_token', 'web_code'],
    );
    expect(issued).toEqual({ methods: ['web_code'], refs: { web_code: WEB_REF }, sdkAppKey: null });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toEqual({
      event: SDK_APP_KEY_UNAVAILABLE,
      alert: SDK_APP_KEY_UNAVAILABLE,
      app_id: 'unit-app',
      trace_id: TRACE,
      client: 'android',
    });
    if (sdkRef.trim() !== '') expect(JSON.stringify(error.mock.calls)).not.toContain(sdkRef);
  }
});

it('[AC-B1-04zzzzr-UNIT#2] 只配 sdk_token 且取不出 appKey：一种不剩、照样告警；没接日志也不抛错', async () => {
  const error = vi.fn();
  const scope = { appId: 'unit-app', client: 'ios', traceId: TRACE } as const;
  await expect(
    taobaoIssuedMethods(refPort('', parseUnit), 'test', { ...scope, logger: { error } }, [
      'sdk_token',
    ]),
  ).resolves.toEqual({ methods: [], refs: {}, sdkAppKey: null });
  expect(error).toHaveBeenCalledTimes(1);
  await expect(
    taobaoIssuedMethods(refPort('unit-broken-ref', parseUnit), 'test', { ...scope, logger: {} }, [
      'sdk_token',
      'web_code',
    ]),
  ).resolves.toMatchObject({ methods: ['web_code'] });
});

it('[AC-B1-04zzzzr-UNIT#2] 端口没有解析函数：照旧记下引用、不带 sdk_app_key；web_code 引用为空照旧是配置错误', async () => {
  const scope = { appId: 'unit-app', client: 'ios', traceId: TRACE, logger: undefined } as const;
  await expect(
    taobaoIssuedMethods(refPort(SDK_REF), 'test', scope, ['sdk_token', 'web_code']),
  ).resolves.toEqual({
    methods: ['sdk_token', 'web_code'],
    refs: { sdk_token: SDK_REF, web_code: WEB_REF },
    sdkAppKey: null,
  });
  const emptyWeb: UnionAuthAppsPort = { resolve: async () => ({ ref: '' }) };
  await expect(taobaoIssuedMethods(emptyWeb, 'test', scope, ['web_code'])).rejects.toThrow(
    AuthConfigError,
  );
});

it('[AC-B1-04zzzzr-UNIT#13] 解析器以 SdkAppUnavailableError 拒绝 sdk_token：去掉 sdk_token、一条告警；其他拒绝照旧抛、不告警', async () => {
  const scope = { appId: 'unit-app', client: 'android', traceId: TRACE } as const;
  const rejecting = (error: Error): UnionAuthAppsPort => ({
    resolve: async (_app, _env, _client, method) => {
      if (method === 'sdk_token') throw error;
      return { ref: WEB_REF };
    },
    sdkAppKey: parseUnit,
  });
  const unavailable = new SdkAppUnavailableError('unit: sdk app unavailable');
  const error = vi.fn();
  await expect(
    taobaoIssuedMethods(rejecting(unavailable), 'staging', { ...scope, logger: { error } }, [
      'sdk_token',
      'web_code',
    ]),
  ).resolves.toEqual({ methods: ['web_code'], refs: { web_code: WEB_REF }, sdkAppKey: null });
  expect(error).toHaveBeenCalledExactlyOnceWith(
    {
      event: SDK_APP_KEY_UNAVAILABLE,
      alert: SDK_APP_KEY_UNAVAILABLE,
      app_id: 'unit-app',
      trace_id: TRACE,
      client: 'android',
    },
    expect.any(String),
  );
  const onlyError = vi.fn();
  await expect(
    taobaoIssuedMethods(
      rejecting(unavailable),
      'staging',
      { ...scope, logger: { error: onlyError } },
      ['sdk_token'],
    ),
  ).resolves.toEqual({ methods: [], refs: {}, sdkAppKey: null });
  expect(onlyError).toHaveBeenCalledTimes(1);

  const other = new Error('unit: prod has no union application');
  const silent = vi.fn();
  await expect(
    taobaoIssuedMethods(rejecting(other), 'prod', { ...scope, logger: { error: silent } }, [
      'sdk_token',
      'web_code',
    ]),
  ).rejects.toBe(other);
  const webFails: UnionAuthAppsPort = {
    resolve: async (_app, _env, _client, method) => {
      if (method === 'web_code') throw new Error('unit: web_code OAuth not configured');
      return { ref: SDK_REF };
    },
    sdkAppKey: parseUnit,
  };
  await expect(
    taobaoIssuedMethods(webFails, 'staging', { ...scope, logger: { error: silent } }, [
      'sdk_token',
      'web_code',
    ]),
  ).rejects.toThrow('unit: web_code OAuth not configured');
  expect(silent).not.toHaveBeenCalled();
});

// B1-04zzzzs (D10-3961 / D10-3962): web_code rejected with TaobaoAppUnavailableError degrades like
// sdk_token; one alert per issuance, chosen after every method is resolved.
function failing(over: Partial<Record<'sdk_token' | 'web_code', Error>>): UnionAuthAppsPort {
  return {
    resolve: async (_app, _env, _client, method) => {
      const error = over[method];
      if (error !== undefined) throw error;
      return { ref: method === 'sdk_token' ? SDK_REF : WEB_REF };
    },
    sdkAppKey: parseUnit,
  };
}

const ALERT_FIELDS = (event: string) => ({
  event,
  alert: event,
  app_id: 'unit-app',
  trace_id: TRACE,
  client: 'ios',
});

it('[AC-B1-04zzzzs-UNIT#4] web_code 应用不可记录：去掉 web_code、其余照签，恰好一条 taobao_app_unavailable', async () => {
  const scope = { appId: 'unit-app', client: 'ios', traceId: TRACE } as const;
  const webGone = new TaobaoAppUnavailableError('unit: web app unrecordable');
  for (const methods of [
    ['sdk_token', 'web_code'],
    ['web_code', 'sdk_token'],
  ] as const) {
    const error = vi.fn();
    await expect(
      taobaoIssuedMethods(
        failing({ web_code: webGone }),
        'staging',
        { ...scope, logger: { error } },
        methods,
      ),
    ).resolves.toEqual({
      methods: ['sdk_token'],
      refs: { sdk_token: SDK_REF },
      sdkAppKey: UNIT_SDK_KEY,
    });
    expect(error).toHaveBeenCalledExactlyOnceWith(
      ALERT_FIELDS(TAOBAO_APP_UNAVAILABLE),
      expect.any(String),
    );
  }
  const onlyWeb = vi.fn();
  await expect(
    taobaoIssuedMethods(
      failing({ web_code: webGone }),
      'staging',
      { ...scope, logger: { error: onlyWeb } },
      ['web_code'],
    ),
  ).resolves.toEqual({ methods: [], refs: {}, sdkAppKey: null });
  expect(onlyWeb).toHaveBeenCalledExactlyOnceWith(
    ALERT_FIELDS(TAOBAO_APP_UNAVAILABLE),
    expect.any(String),
  );
});

it('[AC-B1-04zzzzs-UNIT#5] 两种都不可用只打 taobao_app_unavailable 一条；只 sdk_token 不可用仍是 sdk_app_key_unavailable', async () => {
  const scope = { appId: 'unit-app', client: 'ios', traceId: TRACE } as const;
  const both = failing({
    sdk_token: new SdkAppUnavailableError('unit: sdk'),
    web_code: new TaobaoAppUnavailableError('unit: web'),
  });
  for (const methods of [
    ['sdk_token', 'web_code'],
    ['web_code', 'sdk_token'],
  ] as const) {
    const error = vi.fn();
    await expect(
      taobaoIssuedMethods(both, 'staging', { ...scope, logger: { error } }, methods),
    ).resolves.toEqual({ methods: [], refs: {}, sdkAppKey: null });
    expect(error).toHaveBeenCalledExactlyOnceWith(
      ALERT_FIELDS(TAOBAO_APP_UNAVAILABLE),
      expect.any(String),
    );
  }
  const sdkOnly = vi.fn();
  await expect(
    taobaoIssuedMethods(
      failing({ sdk_token: new SdkAppUnavailableError('unit: sdk') }),
      'staging',
      { ...scope, logger: { error: sdkOnly } },
      ['web_code', 'sdk_token'],
    ),
  ).resolves.toEqual({ methods: ['web_code'], refs: { web_code: WEB_REF }, sdkAppKey: null });
  expect(sdkOnly).toHaveBeenCalledExactlyOnceWith(
    ALERT_FIELDS(SDK_APP_KEY_UNAVAILABLE),
    expect.any(String),
  );
});

it('[AC-B1-04zzzzs-UNIT#6] 其他失败照旧抛：web_code 普通错误、sdk_token 收到 TaobaoAppUnavailableError；已到期的 sdk 告警不被吞', async () => {
  const scope = { appId: 'unit-app', client: 'ios', traceId: TRACE } as const;
  const plain = new Error('unit: web_code OAuth not configured');
  const silent = vi.fn();
  await expect(
    taobaoIssuedMethods(
      failing({ web_code: plain }),
      'staging',
      { ...scope, logger: { error: silent } },
      ['sdk_token', 'web_code'],
    ),
  ).rejects.toBe(plain);
  const misplaced = new TaobaoAppUnavailableError("unit: not sdk_token's class");
  await expect(
    taobaoIssuedMethods(
      failing({ sdk_token: misplaced }),
      'staging',
      { ...scope, logger: { error: silent } },
      ['sdk_token', 'web_code'],
    ),
  ).rejects.toBe(misplaced);
  expect(silent).not.toHaveBeenCalled();

  const error = vi.fn();
  await expect(
    taobaoIssuedMethods(
      failing({ sdk_token: new SdkAppUnavailableError('unit: sdk'), web_code: plain }),
      'staging',
      { ...scope, logger: { error } },
      ['web_code', 'sdk_token'],
    ),
  ).rejects.toBe(plain);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    ALERT_FIELDS(SDK_APP_KEY_UNAVAILABLE),
    expect.any(String),
  );
});
