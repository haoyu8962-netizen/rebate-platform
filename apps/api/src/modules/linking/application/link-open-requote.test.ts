// B1-06zt 源码旁单元测试：新登记 link 的推广位与转链所用的位对不上时回 50303、改价续期登记实际所用的位、
// link_logs.pid / pid_scene 记哪一个（BR-ATTR-05 细则 ⑦、BR-ATTR-14 细则「pid 记哪一个」）。
// 不连库：内存驱动按语句应答（Kysely 真实编译 SQL）；转链端口是替身，报告的位由用例给定。
import type { DB } from '@couli/db';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogCardEntry } from '../../catalog/index.ts';
import { FixedClock, type HandlerResult, type Idempotency } from '../../platform/index.ts';
import type { UnionPidService } from '../../union/index.ts';
import type { LinkOpenOwnerResult } from './link-open-owner.ts';
import { openRegistrationScope } from './link-registration.ts';
import {
  createLinkOpenRequote,
  type LinkConvertRequoteInput,
  type LinkOpenJump,
  type LinkOpenPrice,
  type LinkOpenRequoteOptions,
  type LinkOpenSlotReport,
} from './link-open-requote.ts';

const APP = 'synthetic-app';
const USER_A = '0199a3b4-5c6d-7000-8000-00000000000a';
const USER_B = '0199a3b4-5c6d-7000-8000-00000000000b';
const ACCOUNT = '0199a3b4-5c6d-7000-8000-0000000000e1';
const LINK_A = '0199a3b4-5c6d-7000-8000-0000000000a1';
const LINK_NEW = '0199a3b4-5c6d-7000-8000-0000000000c1';
const NOW = '2031-05-06T07:00:00.000Z';
const QUOTED = '2031-05-05T07:00:00.000Z';
const OLD_PID = 'synthetic-old';
const NOW_PID = 'synthetic-now';
const NEXT_PID = 'synthetic-next';

type Row = Record<string, unknown>;
type Reported = string | null | undefined;

/** The named columns and values of an INSERT. */
function insertOf(query: CompiledQuery): { readonly table: string; readonly values: Row } | null {
  const match = /^insert into "([a-z_]+)" \(([^)]*)\)/.exec(query.sql);
  if (match === null) return null;
  const values: Row = {};
  match[2]!.split(', ').forEach((name, index) => {
    values[name.replaceAll('"', '')] = query.parameters[index];
  });
  return { table: match[1]!, values };
}

/** Rows survive a commit only; `rolledBack` keeps what a rollback dropped. */
class MemoryDriver implements Driver {
  readonly committed: { readonly table: string; readonly values: Row }[] = [];
  readonly rolledBack: { readonly table: string; readonly values: Row }[] = [];
  private readonly open = new Map<
    DatabaseConnection,
    { readonly table: string; readonly values: Row }[]
  >();
  readonly respond: (query: CompiledQuery) => unknown[];

  constructor(respond: (query: CompiledQuery) => unknown[]) {
    this.respond = respond;
  }

  async init(): Promise<void> {}

  async acquireConnection(): Promise<DatabaseConnection> {
    const connection: DatabaseConnection = {
      executeQuery: async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
        const rows = this.respond(query) as R[];
        const insert = insertOf(query);
        if (insert !== null) (this.open.get(connection) ?? this.committed).push(insert);
        return { rows, numAffectedRows: 1n };
      },
      streamQuery: () => {
        throw new Error('not streamed');
      },
    };
    return connection;
  }

  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    this.open.set(connection, []);
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    this.committed.push(...(this.open.get(connection) ?? []));
    this.open.delete(connection);
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    this.rolledBack.push(...(this.open.get(connection) ?? []));
    this.open.delete(connection);
  }

  async releaseConnection(): Promise<void> {}

  async destroy(): Promise<void> {}
}

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

interface Setup {
  /** Who opens USER_A's link; USER_B gets a link of their own registered. */
  readonly opener?: string;
  /** The slot USER_A's link was registered with. */
  readonly linkPid?: string | null;
  /** What the port reports, per open in order (the last one repeats); absent: no slotPid method. */
  readonly reports?: readonly Reported[];
  /** What the port reports for an answered jump, when not the same. */
  readonly jumpReport?: string | null;
  readonly priceFen?: bigint;
  readonly convertError?: Error;
  /** Reads naming a union account fail. */
  readonly scopedFail?: boolean;
  /** The caller's binding, or the earliest account of the platform, is not read. */
  readonly bindingFail?: 'union_bindings' | 'union_accounts';
  /** The port's admission throws this. */
  readonly admitError?: Error;
  /** The renewed link's row is already there, with this slot. */
  readonly renewedPid?: string;
  /** The scene USER_A's link was registered for (detail / self_buy by default). */
  readonly registeredFor?: { readonly scene: string; readonly pidScene: string };
  /** The re-check's outcome instead of an available price. */
  readonly recheck?: 'failed' | 'off_shelf';
  /** The conversion cache already holds this identity's jump. */
  readonly cachedJump?: boolean;
}

function fixture(setup: Setup = {}) {
  const clock = new FixedClock(NOW);
  const expire = clock.now();
  expire.setTime(expire.getTime() + 600_000);
  const { linkPid = OLD_PID } = setup;
  const { scene, pidScene } = setup.registeredFor ?? { scene: 'detail', pidScene: 'self_buy' };
  const original: Row = {
    link_id: LINK_A,
    app_id: APP,
    user_id: USER_A,
    device_id: null,
    platform: 'pdd',
    product_key: 'pdd:12345',
    raw_item_id: '12345',
    raw_fetched_at: new FixedClock(QUOTED).now(),
    scene,
    sub_scene: null,
    pid_scene: pidScene,
    pid: linkPid,
    entry_source: null,
    identity_snapshot: {
      user_id: USER_A,
      platform: 'pdd',
      pid: linkPid,
      pid_scene: pidScene,
      attr_code: 'demo000a',
      agent_session_id: null,
    },
    quoted_final_price_fen: 2990n,
    quoted_coupon_fen: 0n,
    quoted_coupon_id: null,
    quoted_at: new FixedClock(QUOTED).now(),
    expire_at: expire,
    agent_session_id: null,
    agent_card_id: null,
    convert_result: null,
    lk: null,
    row_version: 0,
    created_at: clock.now(),
    updated_at: clock.now(),
  };
  let written: Row | undefined;
  const driver = new MemoryDriver((query) => {
    const text = query.sql;
    if (setup.bindingFail !== undefined && text.includes(`from "${setup.bindingFail}"`)) {
      throw Object.assign(new Error('synthetic secret detail'), { code: '57014' });
    }
    if (text.includes('from "union_accounts"')) return [{ id: ACCOUNT }];
    if (text.startsWith('select "pid" from "links"')) {
      expect(query.parameters).toEqual([APP, LINK_NEW]);
      return [{ pid: setup.renewedPid }];
    }
    if (text.startsWith('select "link_id", "lk" from "links"')) {
      return [{ link_id: LINK_NEW, lk: null }];
    }
    if (text.startsWith('select') && text.includes('"links"')) {
      // The convert reads the link it has just registered back.
      const own = written !== undefined && query.parameters.includes(written['link_id']);
      return [own ? written : original];
    }
    const insert = insertOf(query);
    if (insert?.table === 'links') {
      if (setup.renewedPid !== undefined) return [];
      written = {
        ...original,
        ...insert.values,
        identity_snapshot: JSON.parse(String(insert.values['identity_snapshot'])),
        expire_at: expire,
        quoted_at: clock.now(),
      };
      return [written];
    }
    return [];
  });
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  handles.push(db);
  const pids: Pick<UnionPidService, 'getActivePid'> = {
    getActivePid: async (query) => {
      if (setup.scopedFail === true && query.unionAccountId !== undefined) {
        throw Object.assign(new Error('synthetic secret detail'), { code: '57P01' });
      }
      if (setup.bindingFail === 'union_accounts') return null;
      return {
        app_id: query.appId,
        platform: query.platform,
        pid_scene: query.pidScene,
        pid: NOW_PID,
        union_account_id: ACCOUNT,
        status: 'active',
      } as Awaited<ReturnType<UnionPidService['getActivePid']>>;
    },
  };
  const rollback = new Error('synthetic rollback');
  const idempotency: Pick<Idempotency, 'executeInTransaction'> = {
    executeInTransaction: async (_request, handler) => {
      let result: HandlerResult | undefined;
      try {
        await db.transaction().execute(async (trx) => {
          result = await handler(trx);
          const code = result.envelope.code;
          if (code !== 0 && (code < 30000 || code > 39999)) throw rollback;
        });
      } catch (error) {
        if (error !== rollback) throw error;
      }
      return { status: result!.status, body: JSON.stringify(result!.envelope), source: 'handler' };
    },
  };
  const priceFen = setup.priceFen ?? 2990n;
  const item = {
    platform: 'pdd',
    final_price_fen: priceFen,
    coupon_fen: 0n,
    coupon_ids: '',
    quoted_at: NOW,
  };
  const assemble = vi.fn(async () => {
    const scope = openRegistrationScope.getStore()!;
    if (priceFen !== 2990n) {
      scope.pending = {
        now: clock.now(),
        caller: scope.owner,
        linkId: LINK_NEW,
        snapshot: scope.snapshot,
        shopId: null,
        values: {
          platform: 'pdd',
          productKey: 'pdd:12345',
          rawItemId: '12345',
          rawFetchedAt: NOW,
          scene: scope.scene,
          subScene: scope.subScene,
          entrySource: null,
          quotedFinalPriceFen: priceFen,
          quotedCouponFen: 0n,
          quotedCouponId: null,
          quotedAt: NOW,
          agentCardId: scope.agentCardId,
        },
      };
    }
    return {
      kind: 'card',
      card: { link_id: LINK_NEW, rebate_min_fen: 100, rebate_max_fen: 100 },
    };
  });
  const convert = vi.fn(async (): Promise<LinkOpenJump> => {
    if (setup.convertError !== undefined) throw setup.convertError;
    return {
      primary: { type: 'h5', value: 'https://example.test/jump' },
      fallbacks: [],
      expire_at: '2031-05-06T07:15:00.000Z',
    };
  });
  const { reports } = setup;
  const reported = new WeakMap<LinkOpenOwnerResult, Reported>();
  let opens = 0;
  const report: LinkOpenSlotReport =
    reports === undefined
      ? {}
      : {
          slotPid: (owner, _noRebate, jump) => {
            if (!reported.has(owner)) {
              reported.set(owner, reports[Math.min(opens, reports.length - 1)]);
              opens += 1;
            }
            return jump !== undefined && setup.jumpReport !== undefined
              ? setup.jumpReport
              : reported.get(owner);
          },
        };
  const warn = vi.fn();
  const options: LinkOpenRequoteOptions & { readonly logger: object } = {
    db,
    clock,
    callerContext: {
      current: async () => ({ appId: APP, userId: setup.opener ?? USER_A, deviceId: null }),
    },
    attrCodes: { attrCode: async () => 'demo000a' },
    config: { configValue: async () => null },
    pids,
    catalog: { assemble } as unknown as CatalogCardEntry,
    prices: {
      fetch: async () => {
        if (setup.recheck === 'failed') throw new Error('synthetic price failure');
        if (setup.recheck === 'off_shelf') return { kind: 'off_shelf' };
        return { kind: 'available', input: { item, stale: false } } as unknown as LinkOpenPrice;
      },
    },
    conversion: {
      convert,
      ...report,
      ...(setup.admitError === undefined
        ? {}
        : {
            admit: async () => {
              throw setup.admitError;
            },
          }),
    },
    cache: {
      get: async () =>
        setup.cachedJump === true
          ? {
              jump: {
                primary: { type: 'h5', value: 'https://example.test/cached' },
                fallbacks: [],
                expire_at: '2031-05-06T07:10:00.000Z',
              },
              fetchedAt: '2031-05-06T06:59:00.000Z',
            }
          : null,
      put: async () => undefined,
    },
    idempotency,
    logger: { warn, error: vi.fn() },
  };
  const service = createLinkOpenRequote(options);
  let opened = 0;
  const open = (extra: { readonly noRebate?: boolean } = {}) =>
    service.open({
      linkId: LINK_A,
      idempotencyKey: `synthetic-open-${(opened += 1)}`,
      traceId: 'synthetic-trace',
      client: 'h5',
      ...extra,
    });
  const convertRequest = {
    platform: 'pdd',
    idempotencyKey: 'synthetic-convert',
    traceId: 'synthetic-trace',
    client: 'h5',
    installed: 'unknown',
    body: { platform: 'pdd', product_key: 'pdd:12345', scene: 'h5' },
    resolve: async () => ({
      kind: 'target',
      target: {
        platform: 'pdd',
        productKey: 'pdd:12345',
        rawItemId: '12345',
        rawFetchedAt: NOW,
        item: { ...item, item_id: '12345' },
        shopId: null,
        entrySource: 'detail',
      },
    }),
  } as unknown as LinkConvertRequoteInput;
  const rowsOf = (table: string, from = driver.committed) =>
    from.filter((write) => write.table === table).map((write) => write.values);
  return {
    open,
    convertLink: () => service.convert(convertRequest),
    convert,
    warn,
    links: () => rowsOf('links'),
    lostLinks: () => rowsOf('links', driver.rolledBack),
    logs: () => rowsOf('link_logs'),
  };
}

describe('a link registered in this request carries the slot it converts with (B1-06zt)', () => {
  it('[AC-B1-06zt-UNIT#9] 打开他人链接另登记：位对得上照常成功，登记与日志同一个位', async () => {
    const f = fixture({ opener: USER_B, reports: [NOW_PID] });
    expect((await f.open()).code).toBe(0);
    expect(f.links()).toMatchObject([{ user_id: USER_B, pid: NOW_PID }]);
    expect(f.logs()).toMatchObject([{ result_code: 0, pid: NOW_PID, pid_scene: 'self_buy' }]);
    expect(f.warn).not.toHaveBeenCalled();
  });

  it.each([NEXT_PID, null])(
    '[AC-B1-06zt-UNIT#10] 新登记的位与转链要用的位（%s）对不上：50303、不转链、登记回滚、补记原 link 的位',
    async (used) => {
      const f = fixture({ opener: USER_B, reports: [used] });
      expect(await f.open()).toEqual({ code: 50303, data: null });
      expect(f.convert).not.toHaveBeenCalled();
      expect(f.links()).toEqual([]);
      expect(f.lostLinks()).toHaveLength(1);
      expect(f.logs()).toMatchObject([{ link_id: LINK_A, result_code: 50303, pid: OLD_PID }]);
      expect(f.warn.mock.calls.map(([fields]) => (fields as Row)['event'])).toEqual([
        'linking.open.slot_changed',
      ]);
      expect(JSON.stringify(f.warn.mock.calls)).not.toMatch(/synthetic-(old|now|next)|0199a3b4/);
    },
  );

  it('[AC-B1-06zt-UNIT#11] convert 同样比对：对不上回 50303，登记回滚，日志不带 link_id', async () => {
    const same = fixture({ reports: [NOW_PID] });
    expect((await same.convertLink()).code).toBe(0);
    expect(same.links()).toMatchObject([{ pid: NOW_PID }]);
    expect(same.logs()).toMatchObject([{ event: 'convert', result_code: 0, pid: NOW_PID }]);
    const moved = fixture({ reports: [NEXT_PID] });
    expect((await moved.convertLink()).code).toBe(50303);
    expect(moved.links()).toEqual([]);
    expect(moved.convert).not.toHaveBeenCalled();
    expect(moved.logs()).toMatchObject([
      { event: 'convert', link_id: null, result_code: 50303, pid: NOW_PID },
    ]);
  });

  it('[AC-B1-06zt-UNIT#12] 登记时按账号读位失败：open 与 convert 都回 50303 并补记日志，告警只带错误码', async () => {
    const f = fixture({ opener: USER_B, reports: [NOW_PID], scopedFail: true });
    expect(await f.open()).toEqual({ code: 50303, data: null });
    expect(f.links()).toEqual([]);
    expect(f.logs()).toMatchObject([{ link_id: LINK_A, result_code: 50303, pid: OLD_PID }]);
    const c = fixture({ reports: [NOW_PID], scopedFail: true });
    expect((await c.convertLink()).code).toBe(50303);
    expect(c.links()).toEqual([]);
    expect(c.logs()).toMatchObject([{ event: 'convert', link_id: null, result_code: 50303 }]);
    // No link was registered: the log's pid is left to its default (null).
    expect(c.logs()[0]).not.toHaveProperty('pid');
    for (const { warn } of [f, c]) {
      expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
        {
          event: 'linking.open.slot_unread',
          app_id: APP,
          platform: 'pdd',
          trace_id: 'synthetic-trace',
          error_code: '57P01',
        },
      ]);
    }
  });

  it('[AC-B1-06zt-UNIT#30] 登记时读位失败而平台已关闭：先答平台关闭 50301（带原因），不登记，各记一条 50301', async () => {
    const paused = () =>
      Object.assign(new Error('synthetic pause'), {
        code: 50301,
        data: { platform: 'pdd', reason: 'maintenance' },
      });
    const f = fixture({ opener: USER_B, scopedFail: true, admitError: paused() });
    const outcome = await f.open();
    expect(outcome.code).toBe(50301);
    const c = fixture({ scopedFail: true, admitError: paused() });
    expect((await c.convertLink()).code).toBe(50301);
    expect([...f.links(), ...c.links()]).toEqual([]);
    expect(f.logs()).toMatchObject([{ link_id: LINK_A, result_code: 50301, pid: OLD_PID }]);
    expect(c.logs()).toMatchObject([{ event: 'convert', link_id: null, result_code: 50301 }]);
    // The answer carries what the same pause answers on a request whose slot was read.
    const read = fixture({ opener: USER_B, admitError: paused() });
    expect(outcome).toEqual(await read.open());
  });

  it.each(['union_bindings', 'union_accounts'] as const)(
    '[AC-B1-06zt-UNIT#31] 登记时读绑定或账号（%s）失败：open 与 convert 都回 50303、什么都不留，回滚后各补记一条日志',
    async (bindingFail) => {
      const f = fixture({ opener: USER_B, bindingFail });
      expect(await f.open()).toEqual({ code: 50303, data: null });
      const c = fixture({ bindingFail });
      expect((await c.convertLink()).code).toBe(50303);
      expect([...f.links(), ...c.links()]).toEqual([]);
      expect(f.logs()).toMatchObject([
        { event: 'open', link_id: LINK_A, result_code: 50303, pid: OLD_PID },
      ]);
      expect(c.logs()).toMatchObject([{ event: 'convert', link_id: null, result_code: 50303 }]);
      expect(c.logs()[0]).not.toHaveProperty('pid');
      expect(JSON.stringify([f.warn.mock.calls, c.warn.mock.calls])).not.toContain('secret');
    },
  );

  it('[AC-B1-06zt-UNIT#13] 打开已有的本人 link 不比对：旧快照照常转链，日志记这次实际所用的位', async () => {
    const f = fixture({ reports: [NOW_PID] });
    expect((await f.open()).code).toBe(0);
    expect(f.links()).toEqual([]);
    expect(f.logs()).toMatchObject([{ link_id: LINK_A, result_code: 0, pid: NOW_PID }]);
  });
});

describe('a renewed snapshot registers the slot of the answered jump (B1-06zt)', () => {
  it('[AC-B1-06zt-UNIT#14] 改价续期：新 link 登记这次实际所用的位，不抄旧 link 的位', async () => {
    const f = fixture({ reports: [NOW_PID], priceFen: 3090n });
    const outcome = await f.open();
    expect(outcome.data?.new_link_id).toBe(LINK_NEW);
    expect(f.links()).toMatchObject([{ link_id: LINK_NEW, pid: NOW_PID }]);
    expect(JSON.parse(String(f.links()[0]!['identity_snapshot']))).toMatchObject({ pid: NOW_PID });
    expect(f.logs().map((log) => log['pid'])).toEqual([NOW_PID]);
  });

  it('[AC-B1-06zt-UNIT#15] 同一单飞窗口里位没变：共用一条新 link；换了位：另起一条，各登记各的位', async () => {
    const same = fixture({ reports: [NOW_PID, NOW_PID], priceFen: 3090n });
    const first = await same.open();
    const second = await same.open();
    expect(second.data?.new_link_id).toBe(first.data?.new_link_id);
    const moved = fixture({ reports: [NOW_PID, NEXT_PID], priceFen: 3090n });
    const before = await moved.open();
    const after = await moved.open();
    expect(before.data?.new_link_id).toBe(LINK_NEW);
    expect(after.code).toBe(0);
    expect(after.data?.new_link_id).not.toBe(LINK_NEW);
    expect(moved.links()).toMatchObject([
      { link_id: LINK_NEW, pid: NOW_PID },
      { link_id: after.data?.new_link_id, pid: NEXT_PID },
    ]);
  });

  it('[AC-B1-06zt-UNIT#16] 续期的行已由同窗口另一个打开写入：位相同照用，位不同回 50303', async () => {
    const same = fixture({ reports: [NOW_PID], priceFen: 3090n, renewedPid: NOW_PID });
    expect((await same.open()).data?.new_link_id).toBe(LINK_NEW);
    const other = fixture({ reports: [NOW_PID], priceFen: 3090n, renewedPid: NEXT_PID });
    expect(await other.open()).toEqual({ code: 50303, data: null });
    expect(other.logs()).toMatchObject([{ link_id: LINK_A, result_code: 50303, pid: OLD_PID }]);
  });

  it('[AC-B1-06zt-UNIT#26] 他人打开分享、改价续期：新 link 沿用分享者原快照的位，不改成当前生效的位', async () => {
    const f = fixture({
      opener: USER_B,
      registeredFor: { scene: 'share', pidScene: 'share' },
      reports: [NOW_PID],
      priceFen: 3090n,
    });
    const outcome = await f.open();
    expect(outcome.code).toBe(0);
    expect(outcome.data?.new_link_id).toBe(LINK_NEW);
    expect(f.links()).toMatchObject([
      { link_id: LINK_NEW, user_id: USER_A, pid_scene: 'share', pid: OLD_PID },
    ]);
    expect(JSON.parse(String(f.links()[0]!['identity_snapshot']))).toMatchObject({
      user_id: USER_A,
      pid_scene: 'share',
      pid: OLD_PID,
    });
  });

  it.each([
    { name: '走我方推广链接', cachedJump: false, answered: OLD_PID },
    { name: '命中缓存', cachedJump: true, answered: NEXT_PID },
  ])(
    '[AC-B1-06zt-UNIT#27] 本人改价续期、$name：续期行写实际应答那条 jump 的位，不写预计的位',
    async ({ cachedJump, answered }) => {
      const f = fixture({
        reports: [NOW_PID],
        jumpReport: answered,
        priceFen: 3090n,
        cachedJump,
      });
      const outcome = await f.open();
      expect(outcome.data?.new_link_id).toBe(LINK_NEW);
      expect(f.convert).toHaveBeenCalledTimes(cachedJump ? 0 : 1);
      expect(f.links()).toMatchObject([{ link_id: LINK_NEW, pid: answered }]);
      expect(JSON.parse(String(f.links()[0]!['identity_snapshot']))).toMatchObject({
        pid: answered,
      });
      expect(f.logs()).toMatchObject([{ link_id: LINK_NEW, cache_hit: cachedJump, pid: answered }]);
    },
  );
});

describe('which slot a log names (B1-06zt, BR-ATTR-14)', () => {
  it('[AC-B1-06zt-UNIT#17] 端口没有报告方式或报告 undefined：回落到快照；报告 null 是没有用位', async () => {
    const silent = fixture();
    expect((await silent.open()).code).toBe(0);
    expect(silent.logs()).toMatchObject([{ pid: OLD_PID, pid_scene: 'self_buy' }]);
    const unknown = fixture({ reports: [undefined] });
    await unknown.open();
    expect(unknown.logs()).toMatchObject([{ pid: OLD_PID }]);
    const none = fixture({ reports: [NOW_PID], jumpReport: null });
    await none.open();
    expect(none.logs()).toMatchObject([{ result_code: 0, pid: null, pid_scene: 'self_buy' }]);
  });

  it('[AC-B1-06zt-UNIT#18] 无返利成功：记实际所用的 self_buy 位；降级到不带推广的商品页：pid 空', async () => {
    const f = fixture({ opener: USER_B, reports: [NOW_PID] });
    expect((await f.open({ noRebate: true })).code).toBe(0);
    expect(f.links()).toEqual([]);
    expect(f.logs()).toMatchObject([{ no_rebate: true, pid: NOW_PID, pid_scene: 'self_buy' }]);
    const page = fixture({
      reports: [NOW_PID],
      convertError: Object.assign(new Error('synthetic failure'), {
        code: 50303,
        noRebateUrl: 'https://example.test/plain',
      }),
    });
    expect((await page.open({ noRebate: true })).data?.jump.primary.value).toBe(
      'https://example.test/plain',
    );
    expect(page.logs()).toMatchObject([
      { result_code: 0, no_rebate: true, pid: null, pid_scene: 'self_buy' },
    ]);
  });

  it('[AC-B1-06zt-UNIT#19] 失败一律记该 link 快照里的位，选到了别的位也不记它', async () => {
    const convertError = Object.assign(new Error('synthetic failure'), { code: 50303 });
    for (const noRebate of [false, true]) {
      const f = fixture({ reports: [NOW_PID], convertError });
      expect((await f.open({ noRebate })).code).toBe(50303);
      expect(f.logs()).toMatchObject([
        { link_id: LINK_A, result_code: 50303, pid: OLD_PID, pid_scene: 'self_buy' },
      ]);
    }
  });

  it.each(['agent', 'taolijin'])(
    '[AC-B1-06zt-UNIT#28] 无返利打开他人的 link（%s）后失败（下架 30141）：pid 与 pid_scene 取该 link 的快照',
    async (scene) => {
      const f = fixture({
        opener: USER_B,
        registeredFor: { scene, pidScene: scene },
        reports: [NOW_PID],
        recheck: 'off_shelf',
      });
      expect((await f.open({ noRebate: true })).code).toBe(30141);
      expect(f.links()).toEqual([]);
      expect(f.logs()).toMatchObject([
        {
          link_id: LINK_A,
          opener_user_id: USER_B,
          no_rebate: true,
          result_code: 30141,
          pid: OLD_PID,
          pid_scene: scene,
        },
      ]);
    },
  );

  it('[AC-B1-06zt-UNIT#29] 取价失败、改用缓存成功：日志记缓存那条 jump 实际用的位', async () => {
    const f = fixture({
      reports: [NOW_PID],
      jumpReport: NEXT_PID,
      recheck: 'failed',
      cachedJump: true,
    });
    const outcome = await f.open();
    expect(outcome.code).toBe(0);
    expect(outcome.data).toMatchObject({ requote_failed: true });
    expect(outcome.data?.jump.primary.value).toBe('https://example.test/cached');
    expect(f.convert).not.toHaveBeenCalled();
    expect(f.logs()).toMatchObject([
      { link_id: LINK_A, result_code: 0, cache_hit: true, pid: NEXT_PID, pid_scene: 'self_buy' },
    ]);
  });
});
