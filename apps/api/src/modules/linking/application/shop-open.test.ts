import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type Transaction,
} from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import {
  FixedClock,
  type HandlerResult,
  type Idempotency,
  type IdempotentRequest,
  type IdempotentResponse,
} from '../../platform/index.ts';
import {
  DEMO_TAOBAO_SDK_APP_KEY,
  createDemoUnionAuthApps,
  parseTaobaoSdkAppRef,
} from '../infra/auth-apps.ts';
import {
  ShopEntryNeedsAuthState,
  ShopEntryNeedsConvert,
  createShopOpen,
  runShopEntry,
  type ShopEntryMode,
  type ShopOpenOptions,
} from './shop-open.ts';
import type { UnionAuthAppsPort } from './union-auth-state.ts';

// r6 (D10-3129 ⑤): the issuance and the reads are replaced so the account handed to the issuance
// can be observed without a database (the other link-open-taobao functions stay as they are).
const issued = vi.hoisted(() => ({
  issue: vi.fn(),
  reads: {
    binding: vi.fn(),
    authAccountId: vi.fn(),
    siteAuthAvailable: vi.fn(),
    userBanned: vi.fn(),
    configuredMethods: vi.fn(),
  },
}));
vi.mock('./link-open-taobao.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./link-open-taobao.ts')>()),
  issueTaobaoAuthState: issued.issue,
}));
vi.mock('./union-auth-reads.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./union-auth-reads.ts')>()),
  createUnionAuthReads: () => issued.reads,
}));

// A synthetic idempotency store with the platform's two modes, in memory: the standard mode stores
// the handler's result after it returns (a throw stores nothing); the transactional mode buffers
// the handler's writes on its `trx` and commits them with the stored result, or drops them all.
interface FakeTrx {
  readonly writes: string[];
}

function fakeIdempotency() {
  const stored = new Map<string, string>();
  const committedStates: string[] = [];
  const calls: string[] = [];
  let loseNextCommit = false;
  const storable = (code: number) => code === 0 || (code >= 30000 && code <= 39999);
  const respond = (key: string, out: HandlerResult): IdempotentResponse => {
    const body = JSON.stringify(out.envelope);
    if (storable(out.envelope.code)) stored.set(key, body);
    return { status: out.status, body, source: 'handler' };
  };
  const replay = (key: string): IdempotentResponse | null => {
    const body = stored.get(key);
    return body === undefined ? null : { status: 200, body, source: 'replay' };
  };
  const idempotency: Pick<Idempotency, 'execute' | 'executeInTransaction'> = {
    async execute(request, handler) {
      calls.push('execute');
      const hit = replay(request.key ?? '');
      if (hit !== null) return hit;
      return respond(request.key ?? '', await handler());
    },
    async executeInTransaction(request, handler) {
      calls.push('executeInTransaction');
      const hit = replay(request.key ?? '');
      if (hit !== null) return hit;
      const trx: FakeTrx = { writes: [] };
      const out = await handler(trx as unknown as Transaction<DB>);
      if (loseNextCommit) {
        // The process dies before COMMIT: neither the state nor the record survives.
        loseNextCommit = false;
        throw new Error('synthetic: connection lost before commit');
      }
      if (storable(out.envelope.code)) committedStates.push(...trx.writes);
      return respond(request.key ?? '', out);
    },
  };
  return {
    idempotency,
    committedStates,
    calls,
    loseNextCommit: () => {
      loseNextCommit = true;
    },
  };
}

const REQUEST: IdempotentRequest = {
  appId: 'synthetic-app',
  actor: { userId: 'synthetic-user', deviceId: 'synthetic-device', phoneHmac: null },
  method: 'POST',
  path: '/v1/products/synthetic-key/shop/open',
  key: 'synthetic-shop-open-key',
  body: { platform: 'taobao' },
  traceId: 'synthetic-trace',
};

function envelope(code: number, data?: unknown): HandlerResult {
  return {
    status: code === 0 ? 200 : 422,
    envelope: {
      code,
      msg: '',
      ...(data === undefined ? {} : { data }),
      trace_id: 'synthetic-trace',
    },
  };
}

/** A shop entry in miniature: bound → jump; unbound → a state issued only through `trx`. */
function stageOf(binding: { active: boolean }, modes: ShopEntryMode[]) {
  let serial = 0;
  return async (executor: Kysely<DB> | null, mode: ShopEntryMode): Promise<HandlerResult> => {
    modes.push(mode);
    if (!binding.active) {
      if (mode !== 'transactional' || executor === null) throw new ShopEntryNeedsAuthState();
      const state = `synthetic-state-${++serial}`;
      (executor as unknown as FakeTrx).writes.push(state);
      return envelope(30101, { state });
    }
    if (mode === 'transactional') throw new ShopEntryNeedsConvert();
    return envelope(0, { jump: 'synthetic' });
  };
}

describe('shop entry idempotency modes (B1-06zg r2)', () => {
  it('[AC-B1-06zg] a bound caller runs in the standard mode only (no transaction around the conversion)', async () => {
    const f = fakeIdempotency();
    const modes: ShopEntryMode[] = [];
    const response = await runShopEntry(f.idempotency, REQUEST, stageOf({ active: true }, modes));
    expect(JSON.parse(response.body)).toMatchObject({ code: 0 });
    expect(f.calls).toEqual(['execute']);
    expect(modes).toEqual(['standard']);
  });

  it('[AC-B1-06zg] an unbound caller issues its state in the transaction that stores the result', async () => {
    const f = fakeIdempotency();
    const modes: ShopEntryMode[] = [];
    const response = await runShopEntry(f.idempotency, REQUEST, stageOf({ active: false }, modes));
    const body = JSON.parse(response.body) as { code: number; data: { state: string } };
    expect(body.code).toBe(30101);
    expect(f.calls).toEqual(['execute', 'executeInTransaction']);
    expect(modes).toEqual(['standard', 'transactional']);
    expect(f.committedStates).toEqual([body.data.state]);
  });

  it('[AC-B1-06zg] a first attempt lost before commit leaves no state; the same key then answers one state', async () => {
    const f = fakeIdempotency();
    const stage = stageOf({ active: false }, []);
    f.loseNextCommit();
    await expect(runShopEntry(f.idempotency, REQUEST, stage)).rejects.toThrow(
      'synthetic: connection lost before commit',
    );
    expect(f.committedStates).toEqual([]);
    const second = await runShopEntry(f.idempotency, REQUEST, stage);
    const third = await runShopEntry(f.idempotency, REQUEST, stage);
    expect(third.body).toBe(second.body);
    expect(third.source).toBe('replay');
    const state = (JSON.parse(second.body) as { data: { state: string } }).data.state;
    expect(f.committedStates).toEqual([state]);
  });

  it('[AC-B1-06zg] a binding that turned active rolls the transaction back and converts in the standard mode', async () => {
    const f = fakeIdempotency();
    const binding = { active: false };
    const modes: ShopEntryMode[] = [];
    const inner = stageOf(binding, modes);
    const response = await runShopEntry(f.idempotency, REQUEST, async (executor, mode) => {
      if (mode === 'transactional') binding.active = true;
      return inner(executor, mode);
    });
    expect(JSON.parse(response.body)).toMatchObject({ code: 0 });
    expect(modes).toEqual(['standard', 'transactional', 'final']);
    expect(f.committedStates).toEqual([]);
  });

  it('[AC-B1-06zg] any other error of an attempt is rethrown unchanged', async () => {
    const f = fakeIdempotency();
    const boom = new Error('synthetic: other failure');
    await expect(runShopEntry(f.idempotency, REQUEST, () => Promise.reject(boom))).rejects.toBe(
      boom,
    );
    expect(f.calls).toEqual(['execute']);
  });
});

it('[AC-B1-04zzzzn] 进店把站长授权检查用的那个账号传给签发（签发不再自选账号）', async () => {
  issued.reads.binding.mockResolvedValue({ status: 'unbound', accountId: null });
  issued.reads.authAccountId.mockResolvedValue('synthetic-account-b');
  issued.reads.siteAuthAvailable.mockResolvedValue(true);
  issued.issue.mockResolvedValue({
    kind: 'refused',
    code: 30101,
    data: { state: 'synthetic-state' },
  });
  const settings: Record<string, unknown> = {
    'shop.entry.enabled.taobao': true,
    'shop.entry.source.taobao': 'synthetic-source',
    'convert.enabled.taobao': true,
  };
  const f = fakeIdempotency();
  const options = {
    db: {},
    clock: {},
    callerContext: {
      current: async () => ({
        appId: 'synthetic-app',
        userId: 'synthetic-user',
        deviceId: 'synthetic-device',
      }),
    },
    config: {
      configValue: async (_appId: string, key: string) =>
        key in settings ? { value: settings[key], version: 1 } : null,
    },
    pids: {},
    registry: { get: () => ({ shopConvertSources: ['synthetic-source'] }) },
    shops: {},
    cache: {},
    idempotency: f.idempotency,
    logger: { warn: () => undefined },
    appEnv: 'dev',
    authApps: {},
  } as unknown as ShopOpenOptions;
  const out = await createShopOpen(options).open({
    productKey: 'synthetic-key',
    body: { platform: 'taobao' } as never,
    idempotencyKey: 'synthetic-shop-open-key',
    traceId: 'synthetic-trace',
    client: 'ios' as never,
  });
  expect(out.envelope.code).toBe(30101);
  expect(issued.reads.siteAuthAvailable).toHaveBeenCalledWith(
    'synthetic-app',
    'taobao',
    'synthetic-account-b',
  );
  expect(issued.issue).toHaveBeenCalledTimes(1);
  expect(issued.issue.mock.calls[0]?.[2]).toMatchObject({
    accountId: 'synthetic-account-b',
    linkId: null,
  });
  // The account is selected once per attempt; the issuance never looks it up again.
  expect(issued.reads.authAccountId).toHaveBeenCalledTimes(2);
});

// B1-04zzzzr (D10-3861): the shop entry's 30101 / 30102 through the real issuance, on an in-memory
// query stub (no database): sdk_app_key from the recorded sdk_token reference, and the alert.
describe('shop entry sdk_app_key (B1-04zzzzr)', () => {
  const APP = 'synthetic-app';
  const TRACE = 'synthetic-shop-trace';
  const BROKEN = 'taobao-sdk-app/v1/unit-broken-reference';

  function stubDb() {
    const driver = new DummyDriver();
    const inserted: (readonly unknown[])[] = [];
    const acquire = driver.acquireConnection.bind(driver);
    driver.acquireConnection = async () => {
      const connection = await acquire();
      connection.executeQuery = async <Row>(query: CompiledQuery) => {
        const { sql, parameters } = query;
        if (sql.startsWith('insert into "union_auth_sessions"')) {
          inserted.push(parameters);
          return { rows: [] };
        }
        if (sql.includes('from "devices"')) {
          return { rows: [{ platform: 'ios', revoked_at: null }] as Row[] };
        }
        throw new Error('unit: unexpected query');
      };
      return connection;
    };
    const db = new Kysely<DB>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (handle) => new PostgresIntrospector(handle),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    return { db, inserted };
  }

  async function enter(
    methods: readonly string[],
    options: { readonly status?: 'unbound' | 'invalid'; readonly sdkRef?: string } = {},
  ) {
    vi.clearAllMocks();
    const real =
      await vi.importActual<typeof import('./link-open-taobao.ts')>('./link-open-taobao.ts');
    issued.issue.mockImplementation(real.issueTaobaoAuthState);
    issued.reads.binding.mockResolvedValue({
      status: options.status ?? 'unbound',
      accountId: null,
    });
    issued.reads.authAccountId.mockResolvedValue('synthetic-account');
    issued.reads.siteAuthAvailable.mockResolvedValue(true);
    issued.reads.configuredMethods.mockResolvedValue([...methods]);
    const { db, inserted } = stubDb();
    const idempotency: Pick<Idempotency, 'execute' | 'executeInTransaction'> = {
      async execute(_request, handler) {
        const out = await handler();
        return { status: out.status, body: JSON.stringify(out.envelope), source: 'handler' };
      },
      async executeInTransaction(_request, handler) {
        const out = await handler(db as unknown as Transaction<DB>);
        return { status: out.status, body: JSON.stringify(out.envelope), source: 'handler' };
      },
    };
    const demo = createDemoUnionAuthApps();
    const { sdkRef } = options;
    const settings: Record<string, unknown> = {
      'shop.entry.enabled.taobao': true,
      'shop.entry.source.taobao': 'synthetic-source',
      'convert.enabled.taobao': true,
    };
    const authApps: UnionAuthAppsPort = {
      ...demo,
      async resolve(...args) {
        const ref = await demo.resolve(...args);
        return sdkRef !== undefined && args[3] === 'sdk_token' ? { ref: sdkRef } : ref;
      },
    };
    const error = vi.fn();
    const shopOpen = createShopOpen({
      db,
      clock: new FixedClock('2032-04-01T00:00:00.000Z'),
      callerContext: {
        current: async () => ({
          appId: APP,
          userId: 'synthetic-user',
          deviceId: 'synthetic-device',
        }),
      },
      config: {
        configValue: async (_appId: string, key: string) =>
          key in settings ? { value: settings[key], version: 1 } : null,
      },
      pids: {},
      registry: { get: () => ({ shopConvertSources: ['synthetic-source'] }) },
      shops: {},
      cache: {},
      idempotency,
      logger: { warn: () => undefined, error },
      appEnv: 'test',
      authApps,
    } as unknown as ShopOpenOptions);
    try {
      const out = await shopOpen.open({
        productKey: 'synthetic-key',
        body: { platform: 'taobao' } as never,
        idempotencyKey: 'synthetic-shop-open-key',
        traceId: TRACE,
        client: 'ios' as never,
      });
      const params = inserted[0] ?? [];
      const stored = params.find((value) => Array.isArray(value));
      const refsParam = params.find(
        (value) => typeof value === 'string' && value.startsWith('{'),
      ) as string | undefined;
      const refs =
        refsParam === undefined ? undefined : (JSON.parse(refsParam) as Record<string, unknown>);
      return {
        out,
        data: out.envelope.data as Record<string, unknown>,
        inserted,
        stored,
        refs,
        error,
      };
    } finally {
      await db.destroy();
    }
  }

  it.each([
    ['unbound', 30101],
    ['invalid', 30102],
  ] as const)(
    '[AC-B1-04zzzzr-UNIT#9] 进店 %s → %i：含 sdk_token 时 data 带 state 记下的 sdk_token 引用里的 appKey，不含时不带',
    async (status, code) => {
      for (const methods of [
        ['sdk_token', 'web_code'],
        ['web_code', 'sdk_token'],
      ]) {
        const { out, data, stored, refs, error } = await enter(methods, { status });
        expect(out.envelope.code).toBe(code);
        expect(data).toMatchObject({ auth_methods: methods, state: expect.any(String) });
        expect(stored).toEqual(methods);
        const recorded = parseTaobaoSdkAppRef(refs?.['sdk_token']);
        expect(recorded).toEqual({ appKey: DEMO_TAOBAO_SDK_APP_KEY });
        expect(data).toHaveProperty('sdk_app_key', recorded?.appKey);
        expect(error).not.toHaveBeenCalled();
      }
      const web = await enter(['web_code'], { status });
      expect(web.out.envelope.code).toBe(code);
      expect(web.data).toMatchObject({ auth_methods: ['web_code'] });
      expect(web.data).not.toHaveProperty('sdk_app_key');
    },
  );

  it.each([BROKEN, ''])(
    '[AC-B1-04zzzzr-UNIT#10] 进店的 sdk_token 引用 %j 取不出 appKey：只签 web_code、恰好一条 error 告警（不含引用原文）',
    async (sdkRef) => {
      const { out, data, stored, refs, error } = await enter(['sdk_token', 'web_code'], { sdkRef });
      expect(out.envelope.code).toBe(30101);
      expect(data).toMatchObject({ auth_methods: ['web_code'], state: expect.any(String) });
      expect(data).not.toHaveProperty('sdk_app_key');
      expect(stored).toEqual(['web_code']);
      expect(refs).toEqual({ web_code: 'demo/test/taobao/ios/web_code' });
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]?.[0]).toEqual({
        event: 'linking.auth.sdk_app_key_unavailable',
        alert: 'linking.auth.sdk_app_key_unavailable',
        app_id: APP,
        trace_id: TRACE,
        client: 'ios',
      });
      expect(JSON.stringify(error.mock.calls)).not.toContain(BROKEN);
    },
  );

  it('[AC-B1-04zzzzr-UNIT#10] 进店只配 sdk_token 且取不出 appKey：auth_unavailable、不签 state，告警一条', async () => {
    const { out, inserted, error } = await enter(['sdk_token'], { sdkRef: BROKEN });
    expect(out.envelope.code).toBe(30101);
    expect(out.envelope.data).toEqual({ reason: 'auth_unavailable' });
    expect(inserted).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
  });
});

// B1-06zq: what the transactional attempt reads outside its `trx` is read before it is open.
describe('shop entry reads before the transaction (B1-06zq)', () => {
  const APP = 'synthetic-app';
  const SLOT = {
    appId: APP,
    platform: 'taobao',
    pidScene: 'self_buy',
    purpose: 'convert',
  } as const;
  const SETTINGS: Readonly<Record<string, unknown>> = {
    'shop.entry.enabled.taobao': true,
    'shop.entry.source.taobao': 'synthetic-source',
    'convert.enabled.taobao': true,
  };
  type Phase = 'standard' | 'prepare' | 'transaction';

  /** An unbound caller's entry; every read is logged with the phase it reached the store in. */
  function entry(failing?: { readonly read: string; readonly error: Error }) {
    vi.clearAllMocks();
    issued.reads.binding.mockResolvedValue({ status: 'unbound', accountId: null });
    issued.reads.authAccountId.mockResolvedValue('synthetic-account');
    issued.reads.siteAuthAvailable.mockResolvedValue(true);
    let phase: Phase = 'standard';
    const read: [Phase, string][] = [];
    const answer = async (name: string, value: unknown) => {
      read.push([phase, name]);
      if (phase !== 'standard' && failing?.read === name) throw failing.error;
      return value;
    };
    const getActivePid = vi.fn<(input: unknown) => Promise<unknown>>(() =>
      answer('pid', { pid: 'synthetic-pid' }),
    );
    const idempotency: Pick<Idempotency, 'execute' | 'executeInTransaction'> = {
      async execute(_request, handler) {
        try {
          const out = await handler();
          return { status: out.status, body: JSON.stringify(out.envelope), source: 'handler' };
        } finally {
          phase = 'prepare';
        }
      },
      async executeInTransaction(_request, handler) {
        phase = 'transaction';
        const out = await handler({} as unknown as Transaction<DB>);
        return { status: out.status, body: JSON.stringify(out.envelope), source: 'handler' };
      },
    };
    const service = createShopOpen({
      db: {},
      clock: {},
      callerContext: {
        current: async () => ({ appId: APP, userId: 'synthetic-user', deviceId: 'synthetic' }),
      },
      config: {
        configValue: (_appId: string, key: string) =>
          answer(key, key in SETTINGS ? { value: SETTINGS[key], version: 1 } : null),
      },
      pids: { getActivePid },
      registry: { get: () => ({ shopConvertSources: ['synthetic-source'] }) },
      idempotency,
      logger: { warn: () => undefined },
    } as unknown as ShopOpenOptions);
    const open = () =>
      service.open({
        productKey: 'synthetic-key',
        body: { platform: 'taobao' } as never,
        idempotencyKey: 'synthetic-shop-open-key',
        traceId: 'synthetic-trace',
        client: 'ios' as never,
      });
    const during = (wanted: Phase) => read.filter(([at]) => at === wanted).map(([, name]) => name);
    return { open, during, getActivePid, phase: () => phase };
  }

  /** The issuance reads the methods of the device's client and the slot, as the real one may. */
  function issueReading(client: string) {
    issued.issue.mockImplementation(
      async ({ config, pids }: Pick<ShopOpenOptions, 'config' | 'pids'>) => {
        await config.configValue(APP, `union.taobao.auth_methods.${client}`);
        await config.configValue(APP, 'convert.off_reason.taobao');
        await pids.getActivePid(SLOT);
        return { kind: 'refused', code: 30101, data: { state: 'synthetic-state' } };
      },
    );
  }

  it.each(['ios', 'android', 'harmony'])(
    '[AC-B1-06zq-UNIT#13] every setting and the slot are read ahead, for a device record of %s too; the transaction reads none',
    async (client) => {
      const f = entry();
      issueReading(client);
      const out = await f.open();
      expect(out.envelope).toMatchObject({ code: 30101, data: { state: 'synthetic-state' } });
      expect(f.during('prepare').sort()).toEqual(
        [
          ...Object.keys(SETTINGS),
          'convert.off_reason.taobao',
          'union.taobao.auth_methods.android',
          'union.taobao.auth_methods.harmony',
          'union.taobao.auth_methods.ios',
          'pid',
        ].sort(),
      );
      expect(f.getActivePid.mock.calls).toEqual([[SLOT]]);
      expect(f.during('transaction')).toEqual([]);
    },
  );

  it.each(['shop.entry.source.taobao', 'union.taobao.auth_methods.ios', 'pid'])(
    '[AC-B1-06zq-UNIT#14] %s failing ahead does not stop the attempt; the attempt fails with it where it is used',
    async (read) => {
      const error = new RangeError('synthetic: store unavailable');
      const f = entry({ read, error });
      issueReading('ios');
      await expect(f.open()).rejects.toBe(error);
      // The transaction was entered: the preparation itself did not throw.
      expect(f.phase()).toBe('transaction');
      expect(f.during('prepare')).toHaveLength(8);
      expect(f.during('transaction')).toEqual([]);
    },
  );

  it('[AC-B1-06zq-UNIT#14] a failed read the attempt never uses changes nothing', async () => {
    const f = entry({
      read: 'union.taobao.auth_methods.harmony',
      error: new RangeError('synthetic: store unavailable'),
    });
    issueReading('ios');
    const out = await f.open();
    expect(out.envelope.code).toBe(30101);
  });
});

// B1-06zz (BR-PROD-10, BR-PRICE-21, BR-ATTR-27 ③): prod hands out only verified jump paths, judged
// right after the conversion switch and before anything is authorized, read or converted.
describe('shop entry jump-path admission (B1-06zz)', () => {
  type Environment = NonNullable<ShopOpenOptions['environment']>;
  // Only Taobao is entered; its admission never reads the apps.
  const environment = (
    appEnv: Environment['appEnv'],
    verifiedPaths: Environment['verifiedPaths'] = {},
  ): Environment => ({
    appEnv,
    apps: { apps: {} } as unknown as Environment['apps'],
    verifiedPaths,
  });

  /** An unbound caller's entry with no conversion switch row unless `settings` stores one. */
  async function enter(
    patch: Pick<ShopOpenOptions, 'appEnv' | 'environment'>,
    settings: Readonly<Record<string, unknown>> = {},
    client: 'ios' | 'h5' = 'ios',
  ) {
    vi.clearAllMocks();
    issued.reads.binding.mockResolvedValue({ status: 'unbound', accountId: null });
    issued.reads.authAccountId.mockResolvedValue('synthetic-account');
    issued.reads.siteAuthAvailable.mockResolvedValue(true);
    issued.issue.mockResolvedValue({
      kind: 'refused',
      code: 30101,
      data: { state: 'synthetic-state' },
    });
    const stored: Readonly<Record<string, unknown>> = {
      'shop.entry.enabled.taobao': true,
      'shop.entry.source.taobao': 'synthetic-source',
      ...settings,
    };
    const f = fakeIdempotency();
    const untouched = {
      getActivePid: vi.fn(),
      shopOf: vi.fn(),
      cacheGet: vi.fn(),
      cachePut: vi.fn(),
      convertShop: vi.fn(),
    };
    const out = await createShopOpen({
      db: {},
      clock: {},
      callerContext: {
        current: async () => ({
          appId: 'synthetic-app',
          userId: 'synthetic-user',
          deviceId: 'synthetic-device',
        }),
      },
      config: {
        configValue: async (_appId: string, key: string) =>
          key in stored ? { value: stored[key], version: 1 } : null,
      },
      pids: { getActivePid: untouched.getActivePid },
      registry: {
        get: () => ({
          shopConvertSources: ['synthetic-source'],
          convertShop: untouched.convertShop,
        }),
      },
      shops: { shopOf: untouched.shopOf },
      cache: { get: untouched.cacheGet, put: untouched.cachePut },
      idempotency: f.idempotency,
      logger: { warn: () => undefined },
      authApps: {},
      ...patch,
    } as unknown as ShopOpenOptions).open({
      productKey: 'synthetic-key',
      body: { platform: 'taobao' } as never,
      idempotencyKey: 'synthetic-shop-open-key',
      traceId: 'synthetic-trace',
      client,
    });
    return { out, calls: f.calls, untouched };
  }

  function expectStopped({ calls, untouched }: Awaited<ReturnType<typeof enter>>) {
    expect(calls).toEqual(['execute']);
    for (const read of Object.values(issued.reads)) expect(read).not.toHaveBeenCalled();
    expect(issued.issue).not.toHaveBeenCalled();
    for (const call of Object.values(untouched)) expect(call).not.toHaveBeenCalled();
  }

  it.each([
    ['prod without an environment', { appEnv: 'prod' }],
    [
      'prod without a verified Taobao path',
      {
        appEnv: 'prod',
        environment: environment('prod', { jd: { ios: ['h5'], h5: ['h5'] } }),
      },
    ],
    ['prod beside a non-prod environment', { appEnv: 'prod', environment: environment('staging') }],
    ['a prod environment beside non-prod', { appEnv: 'staging', environment: environment('prod') }],
  ] as const)(
    '[AC-B1-06zz] %s: 50301 without data; no state, no cache or shop read, no conversion',
    async (_label, patch) => {
      for (const client of ['ios', 'h5'] as const) {
        const entry = await enter(patch, {}, client);
        expect(entry.out).toMatchObject({ status: 503, envelope: { code: 50301 } });
        expect(entry.out.envelope).not.toHaveProperty('data');
        expectStopped(entry);
      }
    },
  );

  it.each([
    ['no environment', { appEnv: 'staging' }],
    ['its environment', { appEnv: 'staging', environment: environment('staging') }],
  ] as const)('[AC-B1-06zz] outside prod with %s the entry goes on', async (_label, patch) => {
    const { out } = await enter(patch);
    expect(out.envelope).toMatchObject({ code: 30101, data: { state: 'synthetic-state' } });
    expect(issued.issue).toHaveBeenCalledTimes(1);
  });

  it('[AC-B1-06zz] in prod a stored false is judged first and keeps { platform, reason }', async () => {
    const entry = await enter(
      { appEnv: 'prod', environment: environment('prod') },
      { 'convert.enabled.taobao': false, 'convert.off_reason.taobao': 'maintenance' },
    );
    expect(entry.out).toMatchObject({ status: 503, envelope: { code: 50301 } });
    expect(entry.out.envelope.data).toStrictEqual({ platform: 'taobao', reason: 'maintenance' });
    expectStopped(entry);
  });
});
