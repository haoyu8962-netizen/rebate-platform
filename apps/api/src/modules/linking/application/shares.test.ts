// B1-15w unit tests: the pure parts of POST /v1/shares and the use case's early answers with
// in-memory ports (no database). The database behaviour (one transaction, rollback, replay, the
// share page) is the rule tests' (test/spec/linking/shares/**).
import { readFileSync } from 'node:fs';
import type { RawBuilder, ValueNode } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock, GovernanceError, type HandlerResult } from '../../platform/index.ts';
import { DemoUnionError, UnionError } from '../../union/index.ts';
import type { Caller } from '../ports.ts';
import {
  SHARE_PRICE_BASIS,
  conversionRefusal,
  createShares,
  isFreshRaw,
  isIdentifiedMinor,
  linkRawRef,
  shareIdentity,
  shareConversion,
  shareImages,
  shareUrlOf,
  taobaoAuthRefusalData,
  type SharesOptions,
} from './shares.ts';

const APP = 'synthetic_app';
const USER = '0199a3b4-5c6d-7000-8000-0000000000a1';
const DEVICE = '0199a3b4-5c6d-7000-8000-0000000000a2';
const NOW = '2026-10-30T02:00:00.000Z';
const TEXTS_FILE = new URL('../../../../../../contracts/texts.default.json', import.meta.url);

interface TextsFile {
  readonly texts: Readonly<Record<string, string>>;
}

describe('shares helpers (B1-15w)', () => {
  it('[AC-B1-15w] the price-basis lines are the texts of contracts/texts.default.json', () => {
    const { texts } = JSON.parse(readFileSync(TEXTS_FILE, 'utf8')) as TextsFile;
    expect(SHARE_PRICE_BASIS).toEqual({
      withCoupon: texts['price_basis'],
      general: texts['price_basis.general'],
    });
  });

  it('[AC-B1-15w] BR-ID-26: 18 is reached at 00:00 Beijing of the day after the 18th birthday', () => {
    const at = new Date(Date.parse(NOW));
    expect(isIdentifiedMinor('2008-10-29', at)).toBe(false);
    expect(isIdentifiedMinor('2008-10-30', at)).toBe(true);
    expect(isIdentifiedMinor(null, at)).toBe(false);
  });

  it('[AC-B1-15w] the share link is the converted web URL; Pinduoduo prefers its short link', () => {
    const jdUrl = 'https://u.example.test/a';
    expect(shareUrlOf('jd', { kind: 'url', url: jdUrl })).toBe(jdUrl);
    const pdd = shareUrlOf('pdd', {
      kind: 'url',
      url: 'https://p.example.test/long',
      mobile_short_url: 'https://p.example.test/s',
    });
    expect(pdd).toBe('https://p.example.test/s');
    expect(shareUrlOf('jd', { kind: 'url', url: 'javascript:alert(1)' })).toBeNull();
    const baichuan = shareUrlOf('jd', {
      kind: 'baichuan',
      item: { platform: 'taobao', item_id: '1' },
      promotionSlot: 'mm_1_2_3',
      relationId: '9',
    });
    expect(baichuan).toBeNull();
  });

  it('[AC-B1-15w] BR-PROD-05 ①: a fresh links raw ID stands in for a missing item_ref', () => {
    const nowMs = Date.parse(NOW);
    const row = {
      product_key: 'jd:i_100012043978',
      raw_item_id: 'dm0123456789_100012043978',
      raw_fetched_at: new Date(nowMs - 1_800_000),
    };
    expect(linkRawRef(row, APP, 'jd', nowMs)).toEqual({
      appId: APP,
      platform: 'jd',
      productKey: 'jd:i_100012043978',
      rawItemId: 'dm0123456789_100012043978',
      fetchedAt: '2026-10-30T01:30:00.000Z',
      source: 'link',
    });
    const stale = { ...row, raw_fetched_at: '2026-10-30T01:29:59.999Z' };
    expect(linkRawRef(stale, APP, 'jd', nowMs)).toBeNull();
    expect(linkRawRef({ ...row, raw_item_id: null }, APP, 'jd', nowMs)).toBeNull();
    expect(linkRawRef({ ...row, product_key: null }, APP, 'jd', nowMs)).toBeNull();
    expect(linkRawRef(undefined, APP, 'jd', nowMs)).toBeNull();
    expect(isFreshRaw('not an instant', nowMs)).toBe(false);
  });

  it('[AC-B1-15w] conversion failures: refused 30121, off shelf 30141, anything else 50303', () => {
    expect(conversionRefusal(new UnionError('upstream_rejected', 'x', 'jd'))).toBe(30121);
    expect(conversionRefusal(new UnionError('item_unavailable', 'x', 'jd'))).toBe(30141);
    expect(conversionRefusal(new DemoUnionError('demo_delisted', 'x', 'jd'))).toBe(30141);
    expect(conversionRefusal(new UnionError('upstream_unavailable', 'x', 'jd'))).toBe(50303);
    expect(conversionRefusal(new UnionError('rate_limited', 'x', 'jd'))).toBe(50303);
    expect(conversionRefusal(new GovernanceError('circuit_open', 'union.jd', 'x'))).toBe(50303);
    expect(conversionRefusal(new Error('x'))).toBe(50303);
  });

  it('[AC-B1-15w] the conversion identity is the share slot and the attr_code, with the lk', () => {
    const parts = { promotionSlot: 'slot-share', attrCode: 'abcd1234' };
    const jd = shareIdentity(APP, { platform: 'jd', ...parts }, null);
    expect(jd.claims).toEqual({
      appId: APP,
      userId: 'abcd1234',
      platform: 'jd',
      promotionSlot: 'slot-share',
      relationId: null,
    });
    expect(jd.subUnionId).toBe('n_abcd1234');
    expect(shareIdentity(APP, { platform: 'jd', ...parts }, 'k7').subUnionId).toBe('n_abcd1234_k7');
    const pdd = shareIdentity(APP, { platform: 'pdd', ...parts }, null);
    expect(pdd.custom_parameters).toEqual({ app: 'n', uid: 'abcd1234', sc: 'share' });
    expect(Object.hasOwn(pdd, 'subUnionId')).toBe(false);
  });
});

describe('shareConversion (B1-06zd)', () => {
  const short = 'https://s.example.test/t';
  const coupon = 'https://u.example.test/c';
  const url = (parts: object) => ({
    kind: 'url' as const,
    url: 'https://item.example.test',
    ...parts,
  });

  it('[AC-B1-06zd] Taobao: the promotion link and the token go together', () => {
    expect(
      shareConversion('taobao', url({ short_url: short, coupon_click_url: coupon, tpwd: 'x' })),
    ).toEqual({ shareUrl: short, promoUrl: coupon, tpwd: 'x' });
  });

  it('[AC-B1-06zd] BR-ATTR-10: Taobao without a token, or a blank one, generates nothing', () => {
    expect(
      shareConversion('taobao', url({ short_url: short, coupon_click_url: coupon })),
    ).toBeNull();
    expect(shareConversion('taobao', url({ short_url: short, tpwd: '  ' }))).toBeNull();
    expect(shareConversion('taobao', url({ tpwd: 'x' }))).toBeNull();
  });

  it('[AC-B1-06zd] jd and pdd keep the link alone, no token and no promotion link', () => {
    expect(shareConversion('pdd', url({ short_url: short }))).toEqual({
      shareUrl: short,
      tpwd: null,
      promoUrl: null,
    });
    expect(shareConversion('jd', url({ short_url: short }))).toEqual({
      shareUrl: 'https://item.example.test',
      tpwd: null,
      promoUrl: null,
    });
  });
});

describe('shareImages (B1-15z)', () => {
  const MAIN = 'https://img.example.test/p/main.jpg';
  const gallery = (count: number): string[] =>
    Array.from({ length: count }, (_, n) => `https://img.example.test/p/${String(n)}.jpg`);

  it('[AC-B1-15z] main image first, then the gallery in order, each entry only a url', () => {
    const [one, two] = gallery(2) as [string, string];
    expect(shareImages({ main_image_url: MAIN, image_urls: [two, one] })).toEqual([
      { url: MAIN },
      { url: two },
      { url: one },
    ]);
  });

  it('[AC-B1-15z] duplicates are dropped before the cut to 9, keeping the first position', () => {
    const eight = gallery(8);
    const result = shareImages({ main_image_url: MAIN, image_urls: [MAIN, ...eight, MAIN] });
    expect(result.map((image) => image.url)).toEqual([MAIN, ...eight]);
    const ten = shareImages({ main_image_url: MAIN, image_urls: gallery(10) });
    expect(ten.map((image) => image.url)).toEqual([MAIN, ...gallery(8)]);
  });

  it('[AC-B1-15z] only one of the two fields, or neither', () => {
    expect(shareImages({ main_image_url: MAIN })).toEqual([{ url: MAIN }]);
    const [one] = gallery(1) as [string];
    expect(shareImages({ image_urls: [one] })).toEqual([{ url: one }]);
    expect(shareImages({})).toEqual([]);
  });

  it('[AC-B1-15z] a frozen gallery is read, not changed, and its address stays exact', () => {
    const exact = 'https://IMG.example.test/p/%E5%9B%BE.JPG?w=800&h=800#top';
    const frozen = Object.freeze([exact, MAIN]);
    expect(shareImages({ main_image_url: MAIN, image_urls: frozen })).toEqual([
      { url: MAIN },
      { url: exact },
    ]);
    expect(frozen).toEqual([exact, MAIN]);
  });
});

/** Ports that must not be reached by the early answers below. */
function unreachable(): never {
  throw new Error('not reached');
}

interface Logged {
  readonly table: string;
  readonly values: Record<string, unknown>;
}

function fixture(overrides: {
  caller?: Caller;
  birthDate?: string | null;
  switchOn?: boolean;
  offReason?: string;
}) {
  const logged: Logged[] = [];
  const db = {
    insertInto: (table: string) => ({
      values: (values: Record<string, unknown>) => ({
        execute: () => {
          logged.push({ table, values });
          return Promise.resolve([]);
        },
      }),
    }),
  };
  const executed: unknown[] = [];
  const caller = overrides.caller ?? { appId: APP, userId: USER, deviceId: DEVICE };
  const switchOn = overrides.switchOn !== false;
  const options = {
    db,
    clock: new FixedClock(NOW),
    appEnv: 'test',
    logger: { warn: () => undefined },
    callerContext: { current: () => Promise.resolve(caller) },
    config: {
      configValue: (_app: string, key: string) =>
        Promise.resolve(
          key.startsWith('convert.off_reason.')
            ? overrides.offReason === undefined
              ? null
              : { value: overrides.offReason, version: 1 }
            : { value: switchOn, version: 1 },
        ),
    },
    pids: { getActivePid: unreachable },
    registry: { get: unreachable },
    idempotency: {
      async execute(request: unknown, handler: () => Promise<HandlerResult>) {
        executed.push(request);
        const result = await handler();
        return { status: result.status, body: JSON.stringify(result.envelope), source: 'handler' };
      },
    },
    products: {},
    itemRefs: { verify: unreachable },
    quoter: { quote: unreachable },
    authUrl: { get: unreachable },
    verifiedBirthDate: () => Promise.resolve(overrides.birthDate ?? null),
  } as unknown as SharesOptions;
  return { service: createShares(options), logged, executed };
}

const INPUT = {
  body: { platform: 'jd' as const, product_key: 'jd:100012043978' },
  idempotencyKey: 'synthetic-key-0001',
  traceId: 'synthetic-trace',
  client: 'ios' as const,
};

describe('shares use case: early answers (B1-15w)', () => {
  it('[AC-B1-15w] a guest gets 10001 without reaching the idempotency store', async () => {
    const { service, executed } = fixture({
      caller: { appId: APP, userId: null, deviceId: DEVICE },
    });
    const result = await service.create(INPUT);
    expect(result).toMatchObject({ status: 401, envelope: { code: 10001 } });
    expect(executed).toEqual([]);
  });

  it('[AC-B1-15w] an identified minor gets 30413 self_minor, logged without a link', async () => {
    const { service, logged, executed } = fixture({ birthDate: '2012-03-15' });
    const result = await service.create(INPUT);
    expect(result).toEqual({
      status: 422,
      envelope: {
        code: 30413,
        msg: '未满 18 周岁，暂不开放邀请与分享',
        data: { reason: 'self_minor' },
        trace_id: 'synthetic-trace',
      },
    });
    expect(executed).toEqual([
      expect.objectContaining({ appId: APP, method: 'POST', path: '/v1/shares', body: INPUT.body }),
    ]);
    expect(logged).toEqual([
      {
        table: 'link_logs',
        values: expect.objectContaining({
          link_id: null,
          event: 'convert',
          scene: 'share',
          pid_scene: 'share',
          result_code: 30413,
        }),
      },
    ]);
  });

  it('[AC-B1-15w] the platform conversion switched off is 50301 with convert.off_reason (B1-06zl)', async () => {
    const { service } = fixture({ switchOn: false, offReason: 'maintenance' });
    const result = await service.create(INPUT);
    expect(result).toMatchObject({ status: 503, envelope: { code: 50301 } });
    expect(result.envelope.data).toStrictEqual({ platform: 'jd', reason: 'maintenance' });
  });

  it('[AC-B1-06zl] switched off with no convert.off_reason: 50301 data { platform, reason=not_launched }', async () => {
    const { service } = fixture({ switchOn: false });
    const result = await service.create(INPUT);
    expect(result).toMatchObject({ status: 503, envelope: { code: 50301 } });
    expect(result.envelope.data).toStrictEqual({ platform: 'jd', reason: 'not_launched' });
  });
});

describe('taobaoAuthRefusalData (B1-04zzzzr)', () => {
  it('[AC-B1-04zzzzr-UNIT#6] 分享 30101 原样转出 auth-url 的 sdk_app_key；没有就不带，其余字段不转', () => {
    const base = { auth_url: 'https://oauth.example.test/x', state: 'st_unit' };
    expect(
      taobaoAuthRefusalData({
        ...base,
        auth_methods: ['web_code', 'sdk_token'],
        sdk_app_key: 'unit-sdk-app-key',
        other: 'unit-other',
      }),
    ).toEqual({
      ...base,
      auth_methods: ['web_code', 'sdk_token'],
      sdk_app_key: 'unit-sdk-app-key',
    });
    const web = taobaoAuthRefusalData({ ...base, auth_methods: ['web_code'] });
    expect(web).toEqual({ ...base, auth_methods: ['web_code'] });
    expect(web).not.toHaveProperty('sdk_app_key');
  });
});

// B1-06zq: the Pinduoduo filing of the share slot, and the reads before the share's transaction. The
// database is a table of canned rows; the SQL itself is the rule tests'.
describe('shares: the share slot and the transaction (B1-06zq)', () => {
  const ACCOUNT = '0199a3b4-5c6d-7000-8000-0000000000c1';
  const PDD_INPUT = {
    ...INPUT,
    body: { platform: 'pdd' as const, product_key: 'pdd:g_synthetic' },
  };
  const OTHER_ACCOUNT = '0199a3b4-5c6d-7000-8000-0000000000c2';
  const slot = (platform: string, pid: string, unionAccountId = ACCOUNT) => ({
    app_id: APP,
    platform,
    pid_scene: 'share',
    status: 'active',
    union_account_id: unionAccountId,
    pid,
  });

  function setup(scenario: {
    /** The share slot, as each read of it answers in turn (the last one from then on). */
    readonly slots: readonly (string | null)[];
    /** What a read that names no account answers: the slot of another account of the platform. */
    readonly unscopedSlot?: string;
    readonly platform?: 'jd';
    readonly filed?: boolean;
    readonly authorized?: boolean;
    readonly binding?: 'active' | 'invalid';
    /** The links insert answers its row, so the share goes on to the conversion (which fails). */
    readonly converts?: true;
  }) {
    const platform = scenario.platform ?? 'pdd';
    const log: string[] = [];
    const rows: Readonly<Record<string, readonly object[]>> = {
      union_bindings: [{ status: scenario.binding ?? 'active', union_account_id: ACCOUNT }],
      union_accounts: [{ auth_status: 'active', auth_expires_at: null }],
      union_pdd_pid_filings: scenario.filed === true ? [{ id: 'synthetic-filing' }] : [],
    };
    const select = (table: string) => {
      const answer = rows[table.replace(/^app\./, '')] ?? [];
      const query: Record<string, unknown> = {
        execute: async () => answer,
        executeTakeFirst: async () => answer[0],
      };
      for (const name of ['select', 'where', 'orderBy', 'limit']) query[name] = () => query;
      return query;
    };
    const rolledBack = new Error('synthetic: the transaction ends here');
    const registered: Record<string, unknown>[] = [];
    // The share's transaction ends at its links insert, whose values are kept.
    const trx = {
      insertInto: (table: string) => ({
        values: (values: Record<string, unknown>) => ({
          returningAll: () => ({
            executeTakeFirstOrThrow: async () => {
              registered.push({ table, ...values });
              if (scenario.converts === true) return values;
              throw rolledBack;
            },
          }),
        }),
      }),
    };
    const db: Record<string, unknown> = {
      selectFrom: select,
      insertInto: () => ({ values: () => ({ execute: async () => [] }) }),
      transaction: () => ({
        execute: async (run: (trx: unknown) => Promise<unknown>) => {
          log.push('transaction');
          return run(trx);
        },
      }),
    };
    db['withSchema'] = () => db;
    let slotReads = 0;
    const getActivePid = vi.fn<(input: unknown) => Promise<object | null>>(async (input) => {
      const named = (input as { unionAccountId?: string }).unionAccountId !== undefined;
      if (!named && scenario.unscopedSlot !== undefined) {
        return slot(platform, scenario.unscopedSlot, OTHER_ACCOUNT);
      }
      const pid = scenario.slots[Math.min(slotReads, scenario.slots.length - 1)] ?? null;
      slotReads += 1;
      return pid === null ? null : slot(platform, pid);
    });
    const queryPddAuthority = vi.fn<(...call: unknown[]) => Promise<object>>(async () => ({
      authorized: scenario.authorized ?? true,
    }));
    const item = {
      platform,
      title: '合成商品',
      price_fen: 1000n,
      coupon_fen: 0n,
      final_price_fen: 1000n,
      quoted_at: '2026-10-30T10:00:00+08:00',
    };
    const getItem = vi.fn(async () => item);
    const convert = vi.fn<(...call: unknown[]) => Promise<object>>(async () => {
      throw new Error('synthetic: no conversion');
    });
    const auth = vi.fn<(input: unknown) => Promise<object>>(async () => ({
      status: 200,
      envelope: { code: 0, msg: '', data: { auth_jump: 'synthetic-jump' }, trace_id: 't' },
    }));
    const prepare = vi.fn<(call: unknown) => Promise<void>>(
      async () => void log.push('union reads'),
    );
    const warn = vi.fn();
    const service = createShares({
      db,
      clock: new FixedClock(NOW),
      appEnv: 'test',
      logger: { warn },
      callerContext: { current: async () => ({ appId: APP, userId: USER, deviceId: DEVICE }) },
      config: {
        configValue: async (_app: string, key: string) =>
          key.startsWith('convert.enabled.') ? { value: true, version: 1 } : null,
      },
      pids: { getActivePid },
      attrCodes: { attrCode: async () => 'abcd1234' },
      registry: { get: () => ({ queryPddAuthority, getItem, convert }) },
      unionReads: { prepare },
      idempotency: {
        async execute(_request: unknown, handler: () => Promise<HandlerResult>) {
          const out = await handler();
          return { status: out.status, body: JSON.stringify(out.envelope), source: 'handler' };
        },
      },
      products: {
        listPlatforms: async () => [{ code: platform, key_prefix: platform }],
        takeRawItemId: async () => ({ rawItemId: '100012043978' }),
        resolveProductKey: async (key: string) => key,
      },
      itemRefs: { verify: () => null },
      quoter: {
        quote: async () => ({ rebateMinFen: 0n, rebateMaxFen: 0n, rebateBasis: 'normal' }),
      },
      authUrl: { get: auth },
      verifiedBirthDate: async () => null,
    } as unknown as SharesOptions);
    return {
      service,
      getActivePid,
      queryPddAuthority,
      getItem,
      convert,
      auth,
      prepare,
      warn,
      log,
      registered,
      rolledBack,
    };
  }

  it('[AC-B1-06zq-UNIT#15] BR-ID-22: an active binding with no filing of the share slot is queried on that slot; not filed → 30111 with the link of the share scene', async () => {
    const f = setup({ slots: ['slot-share'], authorized: false });
    const out = await f.service.create(PDD_INPUT);
    expect(out.envelope).toMatchObject({ code: 30111, data: { auth_jump: 'synthetic-jump' } });
    expect(f.queryPddAuthority.mock.calls).toEqual([
      [
        expect.objectContaining({ custom_parameters: { app: 'n', uid: 'abcd1234', sc: 'share' } }),
        expect.anything(),
      ],
    ]);
    expect(f.auth.mock.calls).toEqual([
      [expect.objectContaining({ platform: 'pdd', pddPidScene: 'share', pddPid: 'slot-share' })],
    ]);
    expect(f.log).toEqual([]);
  });

  it('[AC-B1-06zq-UNIT#16] BR-ATTR-05: a slot changed after its filing was judged → 50303, nothing asked of the union', async () => {
    const f = setup({ slots: ['slot-share', 'slot-next'], filed: true });
    const out = await f.service.create(PDD_INPUT);
    expect(out).toMatchObject({ status: 503, envelope: { code: 50303 } });
    expect(f.queryPddAuthority).not.toHaveBeenCalled();
    expect(f.getItem).not.toHaveBeenCalled();
    expect(f.log).toEqual([]);
    expect(f.warn.mock.calls.map(([fields]) => (fields as { event: string }).event)).toEqual([
      'linking.share.slot_changed',
    ]);
  });

  it('[AC-B1-06zq-UNIT#17] BR-ATTR-10: an active binding without an active share slot → 50301, neither queried nor sent to authorize', async () => {
    const f = setup({ slots: [null] });
    const out = await f.service.create(PDD_INPUT);
    expect(out).toMatchObject({ status: 503, envelope: { code: 50301 } });
    expect(f.queryPddAuthority).not.toHaveBeenCalled();
    expect(f.auth).not.toHaveBeenCalled();
  });

  it("[AC-B1-06zq-UNIT#18] the union adapters' reads of the platform are done before the share's transaction opens", async () => {
    const f = setup({ platform: 'jd', slots: ['slot-share'] });
    await expect(f.service.create(INPUT)).rejects.toBe(f.rolledBack);
    expect(f.prepare.mock.calls).toEqual([[{ appId: APP, platform: 'jd' }]]);
    expect(f.log).toEqual(['union reads', 'transaction']);
  });

  it.each([
    ['one account', undefined],
    ['two accounts', 'slot-of-the-other-account'],
  ] as const)(
    '[AC-B1-06zq-UNIT#22] BR-ATTR-05: with %s of Pinduoduo the link is registered with the checked slot of the account in use',
    async (_accounts, unscopedSlot) => {
      const f = setup({
        slots: ['slot-share'],
        filed: true,
        ...(unscopedSlot === undefined ? {} : { unscopedSlot }),
      });
      await expect(f.service.create(PDD_INPUT)).rejects.toBe(f.rolledBack);
      expect(f.registered).toEqual([
        expect.objectContaining({
          table: 'links',
          platform: 'pdd',
          pid: 'slot-share',
          pid_scene: 'share',
          user_id: USER,
        }),
      ]);
      // The frozen snapshot is the row's jsonb parameter.
      const frozen = f.registered[0]?.['identity_snapshot'] as RawBuilder<unknown>;
      const [json] = frozen.toOperationNode().parameters;
      expect(JSON.parse((json as ValueNode).value as string)).toMatchObject({
        platform: 'pdd',
        pid: 'slot-share',
        pid_scene: 'share',
        attr_code: 'abcd1234',
      });
    },
  );

  it.each([
    ['unchanged', ['slot-share'], 'slot-share'],
    ['changed between the reads', ['slot-share', 'slot-next'], 'slot-next'],
  ] as const)(
    '[AC-B1-06zq-UNIT#26] BR-ATTR-05: Jingdong, the share slot %s: the link is registered with the slot the union is asked to convert with',
    async (_slot, slots, used) => {
      const f = setup({ platform: 'jd', slots, converts: true });
      await f.service.create(INPUT);
      expect(f.registered).toEqual([
        expect.objectContaining({ table: 'links', platform: 'jd', pid: used, pid_scene: 'share' }),
      ]);
      const frozen = f.registered[0]?.['identity_snapshot'] as RawBuilder<unknown>;
      const [json] = frozen.toOperationNode().parameters;
      expect(JSON.parse((json as ValueNode).value as string)).toMatchObject({ pid: used });
      expect(f.convert).toHaveBeenCalledTimes(1);
      expect(f.convert.mock.calls[0]?.[1]).toMatchObject({ claims: { promotionSlot: used } });
    },
  );

  it('[AC-B1-06zq-UNIT#27] BR-ID-22: no share slot for a binding that is not active → the auth-url service is told that none was judged', async () => {
    const f = setup({ slots: [null, 'slot-next'], binding: 'invalid' });
    f.auth.mockResolvedValueOnce({
      status: 503,
      envelope: { code: 50303, msg: '', trace_id: 't' },
    });
    const out = await f.service.create(PDD_INPUT);
    expect(out).toMatchObject({ status: 503, envelope: { code: 50303 } });
    expect(f.auth.mock.calls).toEqual([
      [expect.objectContaining({ platform: 'pdd', pddPidScene: 'share', pddPid: null })],
    ]);
    expect(f.queryPddAuthority).not.toHaveBeenCalled();
    expect(f.log).toEqual([]);
  });
});
