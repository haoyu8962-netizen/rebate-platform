import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { UnionError, type UnionAdapter } from '../../union/index.ts';
import {
  DEMO_TAOBAO_SDK_APP_KEY,
  createDemoUnionAuthApps,
  parseTaobaoSdkAppRef,
} from '../infra/auth-apps.ts';
import type { LinkOpenOwnerResult } from './link-open-owner.ts';
import {
  composeTaobaoConversion,
  issueTaobaoAuthState,
  taobaoCacheTag,
  taobaoTaoke,
  type TaobaoAuthIssueDeps,
  type TaobaoAuthorized,
  type TaobaoLinkOpenOptions,
} from './link-open-taobao.ts';
import { createWiredConversion } from './link-open-wiring.ts';

// Synthetic union account ids (two accounts of one app) and slots.
const ACCOUNT_X = '0199a3b4-5c6d-7000-8000-0000000000a1';
const ACCOUNT_Y = '0199a3b4-5c6d-7000-8000-0000000000a2';
const SLOT_X = { pid: 'mm_1_2_3', union_account_id: ACCOUNT_X };
const SLOT_Y = { pid: 'mm_4_5_6', union_account_id: ACCOUNT_Y };

function attributed(
  slot: TaobaoAuthorized['slot'],
  bindingAccountId: string,
  relationId = '42',
): TaobaoAuthorized {
  return { relationId, bindingAccountId, slot };
}

describe('Taobao instruction attribution (B1-06f)', () => {
  it('[AC-B1-06f] relation_id is paired only with a slot of the binding union account', () => {
    // A (account X, relation 42) and B (account Y, relation 42): the same relation_id under two
    // accounts. A's relation on Y's slot would attribute A's purchase to B.
    expect(taobaoTaoke(attributed(SLOT_X, ACCOUNT_X))).toEqual({
      pid: 'mm_1_2_3',
      relation_id: '42',
    });
    expect(taobaoTaoke(attributed(SLOT_Y, ACCOUNT_X))).toBeNull();
    expect(taobaoTaoke(attributed(SLOT_X, ACCOUNT_Y))).toBeNull();
    expect(taobaoTaoke(attributed(SLOT_Y, ACCOUNT_Y))).toEqual({
      pid: 'mm_4_5_6',
      relation_id: '42',
    });
  });

  it('[AC-B1-06f] no_rebate carries the slot alone, whatever its account', () => {
    const none: TaobaoAuthorized = { relationId: null, bindingAccountId: null, slot: SLOT_Y };
    expect(taobaoTaoke(none)).toEqual({ pid: 'mm_4_5_6' });
    expect(taobaoTaoke({ ...none, bindingAccountId: ACCOUNT_X })).toEqual({ pid: 'mm_4_5_6' });
  });

  it('[AC-B1-06f] a relation without a binding account is refused', () => {
    expect(taobaoTaoke({ relationId: '42', bindingAccountId: null, slot: SLOT_X })).toBeNull();
  });
});

describe('Taobao cache tag (B1-06f)', () => {
  it('[AC-B1-06f] a retired and replaced slot, or a slot of another account, is a miss', () => {
    const first = taobaoCacheTag(attributed(SLOT_X, ACCOUNT_X), false);
    expect(taobaoCacheTag(attributed(SLOT_X, ACCOUNT_X), false)).toBe(first);
    // Slot rotated within the TTL: same relation_id, new pid.
    expect(taobaoCacheTag(attributed({ ...SLOT_X, pid: 'mm_1_2_4' }, ACCOUNT_X), false)).not.toBe(
      first,
    );
    // Same pid string under another account.
    expect(
      taobaoCacheTag(attributed({ ...SLOT_X, union_account_id: ACCOUNT_Y }, ACCOUNT_X), false),
    ).not.toBe(first);
    // Same relation_id bound under another account (two accounts, same relation_id).
    expect(taobaoCacheTag(attributed(SLOT_X, ACCOUNT_Y), false)).not.toBe(first);
    // Rebind: a new relation_id.
    expect(taobaoCacheTag(attributed(SLOT_X, ACCOUNT_X, '43'), false)).not.toBe(first);
  });

  it('[AC-B1-06f] no_rebate is tagged by its selected slot and never meets the attributed tag', () => {
    const none: TaobaoAuthorized = { relationId: null, bindingAccountId: null, slot: SLOT_X };
    const tag = taobaoCacheTag(none, true);
    expect(taobaoCacheTag(none, true)).toBe(tag);
    expect(taobaoCacheTag({ ...none, slot: { ...SLOT_X, pid: 'mm_1_2_4' } }, true)).not.toBe(tag);
    expect(
      taobaoCacheTag({ ...none, slot: { ...SLOT_X, union_account_id: ACCOUNT_Y } }, true),
    ).not.toBe(tag);
    expect(taobaoCacheTag(attributed(SLOT_X, ACCOUNT_X), true)).toBe(tag);
    expect(taobaoCacheTag(attributed(SLOT_X, ACCOUNT_X), false)).not.toBe(tag);
  });

  it('[AC-B1-06f] an open not authorized here gets a tag no stored entry has', () => {
    expect(taobaoCacheTag(undefined, false)).toBe('unauthorized');
    expect(taobaoCacheTag(undefined, true)).toBe('unauthorized');
    expect(taobaoCacheTag({ relationId: null, bindingAccountId: null, slot: SLOT_X }, false)).toBe(
      'unauthorized',
    );
  });
});

// B1-04zzzzr: the open's 30101 / 30102 data and state, on an in-memory query stub (no database).
describe('issueTaobaoAuthState sdk_app_key (B1-04zzzzr)', () => {
  const APP = 'unit-app';
  const USER = 'unit-user';
  const DEVICE = 'unit-device';
  const LINK = 'unit-link';
  const TRACE = 'unit-trace';
  const BROKEN = 'taobao-sdk-app/v1/unit-broken-reference';

  async function issue(
    methods: readonly string[],
    options: {
      readonly code?: 30101 | 30102;
      readonly sdkRef?: string;
      readonly logger?: TaobaoAuthIssueDeps['logger'];
    } = {},
  ) {
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    const inserted: (readonly unknown[])[] = [];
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
    driver.acquireConnection = async () => connection;
    const db = new Kysely<DB>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (handle) => new PostgresIntrospector(handle),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const demo = createDemoUnionAuthApps();
    const { sdkRef } = options;
    const authApps: TaobaoAuthIssueDeps['authApps'] = {
      ...demo,
      async resolve(...args) {
        const issued = await demo.resolve(...args);
        return sdkRef !== undefined && args[3] === 'sdk_token' ? { ref: sdkRef } : issued;
      },
    };
    try {
      const refused = await issueTaobaoAuthState(
        {
          config: { configValue: async () => ({ value: [...methods], version: 1 }) },
          pids: { getActivePid: async () => null },
          clock: new FixedClock('2032-04-01T00:00:00.000Z'),
          appEnv: 'test',
          authApps,
          ...(options.logger === undefined ? {} : { logger: options.logger }),
        },
        db,
        {
          appId: APP,
          caller: { userId: USER, deviceId: DEVICE },
          userId: USER,
          code: options.code ?? 30101,
          linkId: LINK,
          traceId: TRACE,
        },
      );
      const params = inserted[0] ?? [];
      const stored = params.find((value) => Array.isArray(value));
      const refsParam = params.find(
        (value) => typeof value === 'string' && value.startsWith('{'),
      ) as string | undefined;
      const refs = refsParam === undefined ? undefined : (JSON.parse(refsParam) as object);
      return { refused, inserted, stored, refs };
    } finally {
      await db.destroy();
    }
  }

  it.each([30101, 30102] as const)(
    '[AC-B1-04zzzzr-UNIT#7] open %i：含 sdk_token 时 data 带 state 记下的 sdk_token 引用里的 appKey',
    async (code) => {
      for (const methods of [
        ['sdk_token', 'web_code'],
        ['web_code', 'sdk_token'],
      ]) {
        const { refused, stored, refs } = await issue(methods, { code });
        expect(refused).toMatchObject({ kind: 'refused', code, data: { auth_methods: methods } });
        expect(stored).toEqual(methods);
        const recorded = parseTaobaoSdkAppRef((refs as Record<string, unknown>)['sdk_token']);
        expect(recorded).toEqual({ appKey: DEMO_TAOBAO_SDK_APP_KEY });
        expect(refused.data).toHaveProperty('sdk_app_key', recorded?.appKey);
      }
      const web = await issue(['web_code'], { code });
      expect(web.refused.data).toMatchObject({ auth_methods: ['web_code'] });
      expect(web.refused.data).not.toHaveProperty('sdk_app_key');
    },
  );

  it.each([BROKEN, ''])(
    '[AC-B1-04zzzzr-UNIT#8] open 的 sdk_token 引用 %j 取不出 appKey：只签 web_code、一条带 trace_id 的告警，不抛错',
    async (sdkRef) => {
      const error = vi.fn();
      const { refused, stored, refs } = await issue(['sdk_token', 'web_code'], {
        sdkRef,
        logger: { error },
      });
      expect(refused).toMatchObject({ kind: 'refused', code: 30101 });
      expect(refused.data).toMatchObject({ auth_methods: ['web_code'], state: expect.any(String) });
      expect(refused.data).not.toHaveProperty('sdk_app_key');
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

  it('[AC-B1-04zzzzr-UNIT#8] open 只配 sdk_token 且取不出 appKey：auth_unavailable、不签 state；没接日志也不抛错', async () => {
    const error = vi.fn();
    const only = await issue(['sdk_token'], { sdkRef: BROKEN, logger: { error } });
    expect(only.refused).toEqual({
      kind: 'refused',
      code: 30101,
      data: { reason: 'auth_unavailable' },
    });
    expect(only.inserted).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    const silent = await issue(['sdk_token', 'web_code'], { sdkRef: '' });
    expect(silent.refused.data).toMatchObject({ auth_methods: ['web_code'] });
  });
});

describe('the conversion port the open and the convert share (B1-06zu)', () => {
  const USER = '0199a3b4-5c6d-7000-8000-0000000000e1';
  const PROMO = 'https://s.click.taobao.com/synthetic';

  /** The composed port over synthetic readers; `slot` is the scene's active slot now. */
  function port(appEnv = 'staging') {
    const state = { slot: { pid: 'synthetic-jd-1', union_account_id: ACCOUNT_X } };
    const getActivePid = vi.fn(async (query: Record<string, unknown>) => ({
      ...state.slot,
      app_id: query['appId'],
      platform: query['platform'],
      pid_scene: query['pidScene'],
      status: 'active',
    }));
    const unionReads = { prepare: vi.fn(async () => undefined) };
    const convert = vi.fn<UnionAdapter['convert']>();
    const warn = vi.fn();
    const options = {
      clock: new FixedClock('2032-04-01T00:00:00.000Z'),
      config: { configValue: async () => null },
      registry: { get: () => ({ convert }) },
      pids: { getActivePid },
      attrCodes: { attrCode: async () => 'synth001' },
      logger: { warn },
      appEnv,
      environment: { appEnv, apps: { apps: {} }, verifiedPaths: {} },
      unionReads,
    } as unknown as TaobaoLinkOpenOptions;
    return {
      conversion: composeTaobaoConversion(options, createWiredConversion(options)),
      state,
      getActivePid,
      unionReads,
      convert,
      warn,
    };
  }

  function jdOwner(): LinkOpenOwnerResult {
    return {
      link: { app_id: 'synthetic-app', platform: 'jd', link_id: 'synthetic-link', lk: null },
      identitySnapshot: { user_id: USER, pid: 'synthetic-old', pid_scene: 'self_buy' },
    } as unknown as LinkOpenOwnerResult;
  }

  it('[AC-B1-06zu-UNIT#3] a jd open is tagged by the slot its authorization settled on, read once', async () => {
    const { conversion, state, getActivePid } = port();
    async function tagOf(noRebate: boolean): Promise<string | undefined> {
      const owner = jdOwner();
      const before = getActivePid.mock.calls.length;
      const answer = await conversion.authorize!({
        caller: { appId: 'synthetic-app', userId: USER, deviceId: null },
        owner,
        noRebate,
        client: 'ios',
        installed: 'unknown',
        traceId: 'synthetic-trace',
      } as unknown as Parameters<NonNullable<typeof conversion.authorize>>[0]);
      expect(answer).toEqual({ kind: 'allowed' });
      const tag = conversion.cacheTag!(owner, noRebate);
      expect(getActivePid.mock.calls.length - before).toBe(1);
      return tag;
    }
    const noRebateTag = await tagOf(true);
    expect(noRebateTag).toBeTypeOf('string');
    expect(await tagOf(true)).toBe(noRebateTag);
    const plain = await tagOf(false);
    expect(plain).toBeTypeOf('string');
    expect(plain).not.toBe(noRebateTag);

    state.slot = { pid: 'synthetic-jd-2', union_account_id: ACCOUNT_X };
    const moved = await tagOf(false);
    expect(moved).not.toBe(plain);
    state.slot = { pid: 'synthetic-jd-2', union_account_id: ACCOUNT_Y };
    expect(await tagOf(false)).not.toBe(moved);
  });

  it.each(['taobao', 'jd', 'pdd'] as const)(
    "[AC-B1-06zu-UNIT#4] %s: the union adapters' reads are prepared with the plan",
    async (platform) => {
      const { conversion, unionReads } = port();
      const plan = {
        appId: 'synthetic-app',
        platform,
        callerUserId: USER,
        identities: [{ userId: USER, pidScene: 'self_buy', noRebate: false }],
      } as Parameters<NonNullable<typeof conversion.prepare>>[0];
      await conversion.prepare!(plan);
      expect(unionReads.prepare.mock.calls).toEqual([[plan]]);
    },
  );

  // BR-PROD-10: no switch stands before a purchase; an unverified production path still does.
  it.each(['taobao', 'jd', 'pdd'] as const)(
    '[AC-F1-10kg] %s: admitted outside prod; in prod the unverified path is a 50301 without data',
    async (platform) => {
      const owner = {
        link: { app_id: 'synthetic-app', platform },
      } as unknown as LinkOpenOwnerResult;
      await expect(port().conversion.admit(owner, 'ios')).resolves.toBeUndefined();

      const refused: unknown = await port('prod')
        .conversion.admit(owner, 'ios')
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 50301 });
      expect(refused).not.toHaveProperty('data');
    },
  );

  // B1-06zt: a jd open without a settled slot is one without a slot, never a fixed cache tag.
  it('[AC-B1-06zt-UNIT#20] jd 的位没有定下来：缓存标签按没有推广位回 50301，不给固定文本', () => {
    const { conversion } = port();
    for (const noRebate of [false, true]) {
      expect(() => conversion.cacheTag!(jdOwner(), noRebate)).toThrow(
        expect.objectContaining({ code: 50301 }),
      );
      expect(conversion.slotPid!(jdOwner(), noRebate)).toBeUndefined();
    }
  });

  it('[AC-B1-06zt-UNIT#21] jd 报告授权时定下的位，缓存命中也是它', async () => {
    const { conversion, state } = port();
    const owner = jdOwner();
    await conversion.authorize!(authorization(owner, false));
    state.slot = { pid: 'synthetic-jd-2', union_account_id: ACCOUNT_X };
    expect(conversion.slotPid!(owner, false)).toBe('synthetic-jd-1');
    expect(conversion.slotPid!(owner, false, H5_JUMP)).toBe('synthetic-jd-1');
  });

  function authorization(owner: LinkOpenOwnerResult, noRebate: boolean, executor?: Kysely<DB>) {
    return {
      caller: { appId: 'synthetic-app', userId: USER, deviceId: null },
      owner,
      noRebate,
      client: 'ios',
      installed: 'unknown',
      traceId: 'synthetic-trace',
      executor,
    } as unknown as Parameters<NonNullable<ReturnType<typeof port>['conversion']['authorize']>>[0];
  }

  const H5_JUMP = {
    primary: { type: 'h5' as const, value: 'https://example.test/jump' },
    fallbacks: [],
    expire_at: '2032-04-01T00:10:00.000Z',
  };

  /** The caller's active Taobao binding on ACCOUNT_X, on an in-memory query stub. */
  async function withBinding(run: (executor: Kysely<DB>) => Promise<void>, account = ACCOUNT_X) {
    const driver = new DummyDriver();
    const connection = await driver.acquireConnection();
    connection.executeQuery = async <Row>(query: CompiledQuery) => {
      if (!query.sql.includes('from "union_bindings"')) throw new Error('unit: unexpected query');
      // The relation is read apart from the projection: `account` is the binding's by then.
      const moved = query.sql.startsWith('select "relation_id"');
      const union_account_id = moved ? account : ACCOUNT_X;
      return { rows: [{ status: 'active', relation_id: '42', union_account_id }] as Row[] };
    };
    driver.acquireConnection = async () => connection;
    const executor = new Kysely<DB>({
      dialect: {
        createDriver: () => driver,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (handle) => new PostgresIntrospector(handle),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    try {
      await run(executor);
    } finally {
      await executor.destroy();
    }
  }

  function taobaoOwner(promo: boolean): LinkOpenOwnerResult {
    return {
      link: {
        app_id: 'synthetic-app',
        platform: 'taobao',
        link_id: 'synthetic-link',
        raw_item_id: 'synthetic-item',
        user_id: USER,
        pid_scene: 'self_buy',
        lk: null,
        expire_at: new FixedClock('2032-04-02T00:00:00.000Z').now(),
        promo_url: promo ? PROMO : null,
        promo_url_fetched_at: promo ? new FixedClock('2032-04-01T00:00:00.000Z').now() : null,
      },
      identitySnapshot: { user_id: USER, pid: 'mm_7_7_7', pid_scene: 'self_buy' },
    } as unknown as LinkOpenOwnerResult;
  }

  const taokeJump = (pid: string) => ({
    ...H5_JUMP,
    primary: { type: 'sdk' as const, value: '', sdk: { taoke: { pid } } },
  });

  it('[AC-B1-06zt-UNIT#22] 淘宝：openByCode 报告指令带的位，走我方推广链接报告快照的位，缓存命中看缓存的指令', async () => {
    await withBinding(async (executor) => {
      const { conversion, state } = port();
      state.slot = SLOT_X;
      type Jump = Parameters<NonNullable<typeof conversion.slotPid>>[2];
      const byCode = taobaoOwner(false);
      await conversion.authorize!(authorization(byCode, false, executor));
      expect(conversion.slotPid!(byCode, false)).toBe(SLOT_X.pid);
      expect(conversion.slotPid!(byCode, false, taokeJump('mm_1_2_9') as unknown as Jump)).toBe(
        'mm_1_2_9',
      );
      const byUrl = taobaoOwner(true);
      await conversion.authorize!(authorization(byUrl, false, executor));
      expect(conversion.slotPid!(byUrl, false)).toBe('mm_7_7_7');
      const own = { ...H5_JUMP, primary: { type: 'h5' as const, value: PROMO } };
      expect(conversion.slotPid!(byUrl, false, own)).toBe('mm_7_7_7');
      // A promotion link converted at the click carries the slot this open settled on.
      expect(conversion.slotPid!(byUrl, false, H5_JUMP)).toBe(SLOT_X.pid);
      // no_rebate never goes through our promotion link.
      const plain = taobaoOwner(true);
      await conversion.authorize!(authorization(plain, true, executor));
      expect(conversion.slotPid!(plain, true)).toBe(SLOT_X.pid);
      expect(conversion.slotPid!(taobaoOwner(false), false)).toBeUndefined();
    });
  });

  it('[AC-B1-06zt-UNIT#23] 淘宝：两次读绑定之间换了账号，relation_id 与位配不成对：报告没有用位', async () => {
    await withBinding(async (executor) => {
      const { conversion, state } = port();
      state.slot = SLOT_X;
      const owner = taobaoOwner(false);
      await conversion.authorize!(authorization(owner, false, executor));
      expect(conversion.slotPid!(owner, false)).toBeNull();
    }, ACCOUNT_Y);
  });

  // F1-10kg (BR-PRICE-12 / TRADE-03): Taobao converts at the click, as jd and pdd.
  const CLICKED = 'https://s.click.example.test/clicked';
  const EXPIRE_FULL = '2032-04-01T00:15:00.000Z';
  const EXPIRE_RETRY = '2032-04-01T00:01:00.000Z';

  type Answer = (convert: ReturnType<typeof port>['convert']) => void;

  /** One Taobao conversion of a link without its own promotion link, after its authorization. */
  async function click(
    answer: Answer,
    options: { client?: 'android' | 'h5'; noRebate?: boolean; promo?: boolean } = {},
  ) {
    const { client = 'android', noRebate = false, promo = false } = options;
    const composed = port();
    composed.state.slot = SLOT_X;
    answer(composed.convert);
    let outcome: unknown;
    await withBinding(async (executor) => {
      const owner = taobaoOwner(promo);
      await composed.conversion.authorize!(authorization(owner, noRebate, executor));
      outcome = await composed.conversion
        .convert({
          owner,
          noRebate,
          installed: 'unknown',
          client,
          idempotencyKey: 'synthetic-key',
          traceId: 'synthetic-trace',
        })
        .catch((error: unknown) => error);
    });
    return { ...composed, outcome };
  }

  const answered = (fields: object) => (convert: ReturnType<typeof port>['convert']) =>
    void convert.mockResolvedValue({
      kind: 'url',
      url: 'https://item.example.test/plain',
      ...fields,
    } as never);

  it('[AC-F1-10kg] a click converts once with the slot and relation_id of this open → openByUrl then h5', async () => {
    const { outcome, convert } = await click(answered({ coupon_click_url: CLICKED }));
    expect(outcome).toEqual({
      primary: {
        type: 'sdk',
        value: CLICKED,
        sdk: { provider: 'baichuan', open_by: 'url', url: CLICKED },
      },
      fallbacks: [{ type: 'h5', value: CLICKED }],
      expire_at: EXPIRE_FULL,
    });
    expect(convert).toHaveBeenCalledTimes(1);
    const [request, identity, context] = convert.mock.calls[0]!;
    expect(request).toEqual({
      item: { platform: 'taobao', item_id: 'synthetic-item' },
      idempotencyKey: 'synthetic-key',
    });
    expect(identity.claims).toMatchObject({
      platform: 'taobao',
      promotionSlot: SLOT_X.pid,
      relationId: '42',
    });
    expect(context).toMatchObject({ requestId: 'synthetic-trace', purpose: 'online' });
  });

  it('[AC-F1-10kg] h5 gets the promotion page only', async () => {
    const { outcome } = await click(answered({ coupon_click_url: CLICKED }), { client: 'h5' });
    expect(outcome).toMatchObject({ primary: { type: 'h5', value: CLICKED }, fallbacks: [] });
  });

  it.each<[string, Answer]>([
    [
      'a data source that converts nothing',
      (convert) =>
        void convert.mockRejectedValue(new UnionError('adapter_unimplemented', 'x', 'taobao')),
    ],
    ['a failed call', (convert) => void convert.mockRejectedValue(new Error('x'))],
    ['no promotion link', answered({})],
  ])(
    '[AC-F1-10kg] %s → openByCode kept for a minute only, with a warning; h5 → 50301',
    async (_label, answer) => {
      const { outcome, warn } = await click(answer);
      expect(outcome).toMatchObject({
        primary: { sdk: { open_by: 'code', taoke: { pid: SLOT_X.pid, relation_id: '42' } } },
        fallbacks: [],
        expire_at: EXPIRE_RETRY,
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect((await click(answer, { client: 'h5' })).outcome).toMatchObject({ code: 50301 });
    },
  );

  it('[AC-F1-10kg] no_rebate and a link with its own promotion link convert nothing', async () => {
    const plain = await click(answered({ coupon_click_url: CLICKED }), { noRebate: true });
    expect(plain.outcome).toMatchObject({ primary: { sdk: { taoke: { pid: SLOT_X.pid } } } });
    expect(JSON.stringify(plain.outcome)).not.toContain('relation_id');
    expect(plain.convert).not.toHaveBeenCalled();
    const own = await click(answered({ coupon_click_url: CLICKED }), { promo: true });
    expect(own.outcome).toMatchObject({ primary: { value: PROMO } });
    expect(own.convert).not.toHaveBeenCalled();
  });
});
