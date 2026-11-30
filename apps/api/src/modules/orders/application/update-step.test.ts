// B1-08i 源码旁单元测试：更新步骤的写序、CAS 重读与整条拒收，以及告警事件与 order.updated 经同一个 events
// 总线、与写库同一事务入队（不连库：脚本化驱动只回预设结果，记录编译后的语句）。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
  type Selectable,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { UnionOrder } from '../../union/index.ts';
import type { LinkLogCandidate } from '../domain/source-backfill.ts';
import type { PlatformStatusEvent, StatusMap } from '../domain/status-map.ts';
import type { CommissionSnapshotPort } from './commission-snapshot-step.ts';
import type { OrderPipelineContext, OrderPipelineDeps, SlotPidRow } from './pipeline-types.ts';
import type { OrderSourcePorts } from './source-backfill.ts';
import {
  createOrderUpdateStep,
  type OrderSettlementRecordsPort,
  type OrderUpdateDeps,
} from './update-step.ts';

const NOW = '2026-10-17T17:30:00.000Z';
const PENDING_ID = 77n;
const at = (iso: string) => new FixedClock(iso).now();

type Row = Selectable<DB['orders']>;

interface PendingRow {
  id: bigint;
  inserted: boolean;
  raw_status: string | null;
  detail: string | null;
}

/** writePending 的 returning 回行：默认是同键 open 已存在、存量两列为空的行。 */
function pendingRow(patch: Partial<PendingRow> = {}): PendingRow {
  return { id: PENDING_ID, inserted: false, raw_status: null, detail: null, ...patch };
}

function scriptedDb(
  updatedRows: () => bigint,
  reread: () => Row | undefined,
  pendingRows: PendingRow[] = [pendingRow({ inserted: true })],
) {
  const log: string[] = [];
  const calls: { sql: string; parameters: readonly unknown[] }[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          log.push(compiled.sql);
          calls.push({ sql: compiled.sql, parameters: compiled.parameters });
          if (compiled.sql.startsWith('update "app"."orders"')) {
            return Promise.resolve({ rows: [], numAffectedRows: updatedRows() });
          }
          if (compiled.sql.startsWith('select') && compiled.sql.includes('"app"."orders"')) {
            const row = reread();
            return Promise.resolve({ rows: (row === undefined ? [] : [row]) as R[] });
          }
          if (compiled.sql.startsWith('insert into "app"."order_sync_pending"')) {
            return Promise.resolve({ rows: pendingRows as R[] });
          }
          return Promise.resolve({ rows: [] });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, log, calls };
}

const map: StatusMap = {
  platform: 'pdd',
  entries: new Map(
    (
      [
        ['paid', 'PLATFORM_PAID'],
        ['received', 'PLATFORM_RECEIVED'],
        ['rights', 'PLATFORM_RIGHTS'],
        ['punish', 'PLATFORM_PUNISH'],
      ] as [string, PlatformStatusEvent][]
    ).map(([code, event]) => [code, { event, source: 'unit', verified: false, note: '' }]),
  ),
};

const current = {
  order_id: '019a0000-0000-7000-8000-000000000001',
  app_id: 'unit-app',
  platform: 'pdd',
  sub_order_id: 'unit-child',
  attr_at: at('2026-10-15T16:00:00.000Z'),
  platform_status: 'RECEIVED',
  rebate_status: 'WAITING',
  row_version: 3,
  commission_version: 1,
  user_id: '019a0000-0000-7000-8000-000000000042',
  locked: false,
  pid: 'slot-ours',
  relation_id: null,
  sub_union_id: null,
  custom_params: null,
  pay_amount_fen: 100n,
  est_commission_fen: 10n,
  settle_commission_fen: null,
  received_at: at('2026-10-16T03:04:05.000Z'),
  platform_received_at: null,
  deposit_paid_at: null,
  paid_at: at('2026-10-15T16:00:00.000Z'),
  settled_at: null,
  platform_modified_at: null,
  parent_order_id: null,
  raw_item_id: 'unit-item',
  content_hash: 'old',
  raw_payload_id: 1n,
} as Row;

function incoming(patch: Partial<UnionOrder> = {}): UnionOrder {
  // Synthetic normalized DTO; codes are test labels, not platform recordings.
  return {
    platform: 'pdd',
    order_id: 'unit-order',
    sub_order_id: 'unit-child',
    parent_order_id: null,
    promotion_slot: 'slot-ours',
    attr_params: { relation_id: null, sub_union_id: null, custom_parameters: null },
    raw_status: 'received',
    goods_id: 'unit-item',
    paid_fen: 100n,
    commission_fen: 20n,
    est_commission_fen: 20n,
    settle_commission_fen: null,
    deposit_paid_at: null,
    paid_at: at('2026-10-15T16:00:00.000Z'),
    received_at: null,
    settled_at: null,
    modified_at: null,
    raw_payload_id: '2',
    ...patch,
  };
}

const ctx: OrderPipelineContext = {
  app_id: 'unit-app',
  platform: 'pdd',
  union_account_id: 'unit-account',
  query_kind: 'increment',
  scene: '-',
  window_start: '2026-10-01T00:00:00.000Z',
  window_end: NOW,
  requestId: 'unit-request',
};

type Publish = OrderUpdateDeps['events']['publish'];
type Trx = Parameters<Publish>[0];

/** 每次入队在 order 里记 event:<事件名>；领域事件与告警事件都经这一个总线。 */
function deps(order: string[]): OrderUpdateDeps {
  return {
    clock: new FixedClock(NOW),
    statusMaps: () => map,
    users: { findByAttrCode: vi.fn(() => Promise.resolve(null)) },
    bindings: { findByRelation: vi.fn(() => Promise.resolve([])) },
    rebate: {
      onUpdated: vi.fn<OrderUpdateDeps['rebate']['onUpdated']>(() => {
        order.push('rebate');
        return Promise.resolve();
      }),
      onUnmappedStatus: vi.fn<OrderUpdateDeps['rebate']['onUnmappedStatus']>(() => {
        order.push('unmapped');
        return Promise.resolve();
      }),
    },
    events: {
      publish: vi.fn<Publish>((_trx, event) => {
        order.push(`event:${event.name}`);
        return Promise.resolve({ eventId: event.eventId ?? 'unit', duplicate: false });
      }),
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
}

it('[AC-B1-08i#U6] 首次 CAS 0 行 → 重读一次后按新状态重新判定并写入', async () => {
  const results = [0n, 1n];
  const { db, log } = scriptedDb(
    () => results.shift() ?? 0n,
    () => ({ ...current, row_version: 4 }),
  );
  const order: string[] = [];
  const step = createOrderUpdateStep(deps(order));
  const outcome = await db
    .transaction()
    .execute((trx) => step.apply(trx, current, incoming({ raw_status: 'received' }), ctx));
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const updates = log.filter((sql) => sql.startsWith('update "app"."orders"'));
  expect(updates).toHaveLength(2);
  expect(log.filter((sql) => sql.startsWith('select'))).toHaveLength(1);
  expect(order).toEqual(['rebate', 'event:order.updated']);
});

it('[AC-B1-08i#U7] 两次 CAS 都 0 行抛 ORDER_CAS_CONFLICT，不调用端口', async () => {
  const { db } = scriptedDb(
    () => 0n,
    () => current,
  );
  const order: string[] = [];
  const step = createOrderUpdateStep(deps(order));
  await expect(
    db.transaction().execute((trx) => step.apply(trx, current, incoming(), ctx)),
  ).rejects.toThrow('ORDER_CAS_CONFLICT');
  expect(order).toEqual([]);
});

it('[AC-B1-08i#U8] P10 倒退整条拒收：只写待处理（含说明），不 UPDATE、不调 settlement、不发 order.updated，只入队告警', async () => {
  const { db, log } = scriptedDb(
    () => 1n,
    () => current,
  );
  const order: string[] = [];
  const step = createOrderUpdateStep(deps(order));
  const outcome = await db
    .transaction()
    .execute((trx) => step.apply(trx, current, incoming({ raw_status: 'paid' }), ctx));
  expect(outcome).toEqual({
    kind: 'pending',
    order_id: current.order_id,
    reason: 'ILLEGAL_TRANSITION',
  });
  expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
  expect(
    log.filter((sql) => sql.startsWith('insert into "app"."order_sync_pending"')),
  ).toHaveLength(1);
  expect(order).toEqual(['event:order.illegal_transition']);
});

it('[AC-B1-08i#U9] P8 维权与处罚：change 相同，第三参数带各自的映射事件与原始码供 settlement 选 order_rights 类型', async () => {
  const calls: Parameters<OrderUpdateDeps['rebate']['onUpdated']>[] = [];
  for (const raw of ['rights', 'punish'] as const) {
    const { db } = scriptedDb(
      () => 1n,
      () => current,
    );
    const order: string[] = [];
    const d = deps(order);
    const step = createOrderUpdateStep(d);
    const outcome = await db
      .transaction()
      .execute((trx) => step.apply(trx, current, incoming({ raw_status: raw }), ctx));
    expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
    expect(order).toEqual(['rebate', 'event:order.updated']);
    const onUpdated = vi.mocked(d.rebate.onUpdated);
    expect(onUpdated).toHaveBeenCalledTimes(1);
    const call = onUpdated.mock.calls[0];
    if (call) calls.push(call);
  }
  const [rights, punish] = calls;
  expect(rights?.[1]).toMatchObject({ from_status: 'RECEIVED', to_status: 'RECEIVED', rule: 'P8' });
  expect(punish?.[1]).toEqual(rights?.[1]);
  expect(rights?.[2]).toEqual({ event: 'PLATFORM_RIGHTS', raw_status: 'rights' });
  expect(punish?.[2]).toEqual({ event: 'PLATFORM_PUNISH', raw_status: 'punish' });
});

it('[AC-B1-08i#U10] 表外码未入账：onUnmappedStatus 与 onUpdated 的第三参数同为事件空、原始码原样', async () => {
  const { db } = scriptedDb(
    () => 1n,
    () => current,
  );
  const order: string[] = [];
  const d = deps(order);
  const step = createOrderUpdateStep(d);
  const outcome = await db
    .transaction()
    .execute((trx) => step.apply(trx, current, incoming({ raw_status: ' Unit-Unknown ' }), ctx));
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  expect(order).toEqual(['unmapped', 'rebate', 'event:order.updated']);
  const source = { event: null, raw_status: ' Unit-Unknown ' };
  expect(vi.mocked(d.rebate.onUnmappedStatus).mock.calls[0]?.[2]).toEqual(source);
  expect(vi.mocked(d.rebate.onUpdated).mock.calls[0]?.[2]).toEqual(source);
  expect(vi.mocked(d.rebate.onUpdated).mock.calls[0]?.[1]).toMatchObject({
    to_status: 'RECEIVED',
    rule: null,
  });
});

// —— 告警事件（D10-47 / D10-48 / D10-57；BR-ATTR-01 ⑦、BR-ATTR-07、BR-FUND-01 P10）——

/** deps 加补丁，并交回它的 events.publish（领域事件与告警事件共用）。 */
function withBus(order: string[], patch: Partial<OrderUpdateDeps> = {}) {
  const d: OrderUpdateDeps = { ...deps(order), ...patch };
  return { d, publish: vi.mocked(d.events.publish) };
}

const named = (publish: ReturnType<typeof withBus>['publish'], name: string) =>
  publish.mock.calls.filter(([, event]) => event.name === name);

/** 在一个事务里跑一次 apply，同时交回该事务对象，供断言「同一 trx」。 */
async function run(
  db: ReturnType<typeof scriptedDb>['db'],
  d: OrderUpdateDeps,
  row: Row,
  order: UnionOrder,
  context: OrderPipelineContext = ctx,
) {
  let seen: Trx | undefined;
  const outcome = await db.transaction().execute((trx) => {
    seen = trx;
    return createOrderUpdateStep(d).apply(trx, row, order, context);
  });
  return { outcome, trx: seen };
}

const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

it.each([
  {
    label: 'P10 倒退',
    row: current,
    raw: 'paid',
    rule: 'P10',
    from: 'RECEIVED',
    event: 'PLATFORM_PAID',
  },
  {
    label: '表外事件',
    row: { ...current, platform_status: 'DEPOSIT_PAID', received_at: null } as Row,
    raw: 'rights',
    rule: 'illegal',
    from: 'DEPOSIT_PAID',
    event: 'PLATFORM_RIGHTS',
  },
])(
  '[AC-B1-08i#U11] $label 整条拒收：写待处理后同一 trx 入队 order.illegal_transition，载荷只有 id 与枚举，重复判出事件 ID 不变',
  async ({ row, raw, rule, from, event }) => {
    const { db, log } = scriptedDb(
      () => 1n,
      () => row,
    );
    const order: string[] = [];
    const { d, publish } = withBus(order);
    const first = await run(db, d, row, incoming({ raw_status: raw }));
    expect(first.outcome).toEqual({
      kind: 'pending',
      order_id: current.order_id,
      reason: 'ILLEGAL_TRANSITION',
    });
    expect(log.some((sql) => sql.startsWith('update'))).toBe(false);
    expect(order).toEqual(['event:order.illegal_transition']);
    expect(publish).toHaveBeenCalledTimes(1);
    const [trx, published] = publish.mock.calls[0] ?? [];
    expect(trx).toBe(first.trx);
    expect(published).toEqual({
      appId: current.app_id,
      name: 'order.illegal_transition',
      payload: {
        order_id: current.order_id,
        pending_id: String(PENDING_ID),
        platform: 'pdd',
        reason: 'ILLEGAL_TRANSITION',
        rule,
        from_status: from,
        event,
        outcome: 'rejected',
      },
      eventId: expect.stringMatching(UUID_V8),
    });
    const text = JSON.stringify(published);
    for (const secret of [current.sub_order_id, current.user_id ?? '', raw]) {
      expect(text).not.toContain(`"${secret}"`);
    }
    // 同一条 open 待处理记录上再次判出同样的非法迁移：同一个事件 ID（总线按 ID 去重）。
    const again = await run(db, d, row, incoming({ raw_status: raw, raw_payload_id: '3' }));
    expect(again.outcome).toEqual(first.outcome);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1]?.[1].eventId).toBe(published?.eventId);
  },
);

it('[AC-B1-08i#U12] P10 开关关：照常写后与待处理同一 trx、同一总线入队 order.illegal_transition（status_kept），排在 order.updated 之后', async () => {
  const { db } = scriptedDb(
    () => 1n,
    () => current,
  );
  const order: string[] = [];
  const { d, publish } = withBus(order, { regressionHold: () => false });
  const { outcome, trx } = await run(db, d, current, incoming({ raw_status: 'paid' }));
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  expect(order).toEqual(['rebate', 'event:order.updated', 'event:order.illegal_transition']);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls[0]?.[0]).toBe(trx);
  expect(publish.mock.calls[1]?.[0]).toBe(trx);
  expect(vi.mocked(d.rebate.onUpdated).mock.calls[0]?.[0]).toBe(trx);
  expect(publish.mock.calls[1]?.[1]).toMatchObject({
    name: 'order.illegal_transition',
    payload: {
      order_id: current.order_id,
      pending_id: String(PENDING_ID),
      rule: 'P10',
      from_status: 'RECEIVED',
      event: 'PLATFORM_PAID',
      outcome: 'status_kept',
    },
  });
});

it('[AC-B1-08i#U13] 已归属订单归因参数变化：参数列不写，同一 trx 入队 order.attr_param_changed，载荷只列变化的列名', async () => {
  const { db, log } = scriptedDb(
    () => 1n,
    () => current,
  );
  const order: string[] = [];
  const { d, publish } = withBus(order);
  const changed = incoming({
    raw_status: 'received',
    attr_params: {
      relation_id: 'unit-rel-new',
      sub_union_id: null,
      custom_parameters: 'unit-buyer',
    },
  });
  const { outcome, trx } = await run(db, d, current, changed);
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const update = log.find((sql) => sql.startsWith('update "app"."orders"')) ?? '';
  for (const column of ['"pid"', '"relation_id"', '"sub_union_id"', '"custom_params"']) {
    expect(update.split(' where ')[0]).not.toContain(column);
  }
  expect(order).toEqual(['rebate', 'event:order.updated', 'event:order.attr_param_changed']);
  const alerts = named(publish, 'order.attr_param_changed');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.[0]).toBe(trx);
  expect(alerts[0]?.[1]).toEqual({
    appId: current.app_id,
    name: 'order.attr_param_changed',
    payload: {
      order_id: current.order_id,
      platform: 'pdd',
      changed: ['relation_id', 'custom_params'],
    },
  });
  const text = JSON.stringify(alerts[0]?.[1]);
  expect(text).not.toContain('unit-rel-new');
  expect(text).not.toContain('unit-buyer');
});

it('[AC-B1-08i#U14] 未归因订单重跑归属遇淘宝绑定冲突：不写 user_id，同一 trx 入队 order.attr_binding_conflict', async () => {
  const row = { ...current, platform: 'taobao', user_id: null } as Row;
  const { db, log } = scriptedDb(
    () => 1n,
    () => row,
  );
  const order: string[] = [];
  const bound = at('2026-10-01T00:00:00.000Z');
  const { d, publish } = withBus(order, {
    bindings: {
      findByRelation: vi.fn(() =>
        Promise.resolve([
          { user_id: 'unit-user-a', bound_at: bound, released_at: null, cooldown_until: null },
          { user_id: 'unit-user-b', bound_at: bound, released_at: null, cooldown_until: null },
        ]),
      ),
    },
  });
  const taobao = incoming({
    platform: 'taobao',
    raw_status: 'received',
    attr_params: { relation_id: 'unit-rel', sub_union_id: null, custom_parameters: null },
  });
  const { outcome, trx } = await run(db, d, row, taobao, { ...ctx, platform: 'taobao' });
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const update = log.find((sql) => sql.startsWith('update "app"."orders"')) ?? '';
  expect(update.split(' where ')[0]).not.toContain('"user_id"');
  expect(order).toEqual(['rebate', 'event:order.updated', 'event:order.attr_binding_conflict']);
  const alerts = named(publish, 'order.attr_binding_conflict');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.[0]).toBe(trx);
  expect(alerts[0]?.[1]).toEqual({
    appId: current.app_id,
    name: 'order.attr_binding_conflict',
    payload: { order_id: current.order_id, platform: 'taobao' },
  });
  expect(JSON.stringify(alerts[0]?.[1])).not.toContain('unit-user-');
});

it('[AC-B1-08i#U15] 映射表外的码（已入账整条拒收、未入账照常写）不入队 order.illegal_transition', async () => {
  for (const rebate of ['CREDITED', 'WAITING']) {
    const row = { ...current, rebate_status: rebate } as Row;
    const { db } = scriptedDb(
      () => 1n,
      () => row,
    );
    const order: string[] = [];
    const { d, publish } = withBus(order);
    const { outcome } = await run(db, d, row, incoming({ raw_status: 'unit-unknown' }));
    expect(outcome.kind).toBe(rebate === 'CREDITED' ? 'pending' : 'updated');
    expect(named(publish, 'order.illegal_transition')).toEqual([]);
    expect(order).toEqual(
      rebate === 'CREDITED' ? [] : ['unmapped', 'rebate', 'event:order.updated'],
    );
  }
});

it.each([
  { label: 'P10 倒退整条拒收', hold: true, outcome: 'rejected' },
  { label: 'P10 开关关照常写', hold: false, outcome: 'status_kept' },
])(
  '[AC-B1-08i#U18] $label：order.illegal_transition 入队抛错原样抛出、不打已处理日志，由所在事务整体回滚',
  async ({ hold, outcome }) => {
    const { db } = scriptedDb(
      () => 1n,
      () => current,
    );
    const order: string[] = [];
    const failure = new Error('unit-bus-failure');
    const { d, publish } = withBus(order, { regressionHold: () => hold });
    publish.mockImplementation((_trx, event) => {
      order.push(`event:${event.name}`);
      return event.name === 'order.illegal_transition'
        ? Promise.reject(failure)
        : Promise.resolve({ eventId: 'unit', duplicate: false });
    });
    await expect(run(db, d, current, incoming({ raw_status: 'paid' }))).rejects.toBe(failure);
    expect(order).toEqual(
      hold
        ? ['event:order.illegal_transition']
        : ['rebate', 'event:order.updated', 'event:order.illegal_transition'],
    );
    expect(named(publish, 'order.illegal_transition')[0]?.[1]).toMatchObject({
      payload: { outcome },
    });
    // 失败的这次不打「已拒收 / 已照写」告警日志，也不打 updated。
    expect(vi.mocked(d.logger!.error)).not.toHaveBeenCalled();
    expect(vi.mocked(d.logger!.info)).not.toHaveBeenCalled();
  },
);

const P10_DETAIL = 'order_illegal_transition P10 RECEIVED→PLATFORM_PAID';

it.each([
  {
    label: 'P10 倒退新开待处理',
    rebate: 'WAITING',
    raw: 'paid',
    reason: 'ILLEGAL_TRANSITION',
    rows: [pendingRow({ inserted: true, raw_status: 'paid', detail: P10_DETAIL })],
    logs: 1,
    events: ['event:order.illegal_transition'],
  },
  {
    label: 'P10 倒退真重复',
    rebate: 'WAITING',
    raw: 'paid',
    reason: 'ILLEGAL_TRANSITION',
    rows: [pendingRow({ raw_status: 'paid', detail: P10_DETAIL })],
    logs: 0,
    events: ['event:order.illegal_transition'],
  },
  {
    label: 'P10 倒退存量 detail 为空（首次入库路径开的行）',
    rebate: 'WAITING',
    raw: 'paid',
    reason: 'ILLEGAL_TRANSITION',
    rows: [pendingRow({ raw_status: 'paid', detail: null })],
    logs: 1,
    events: ['event:order.illegal_transition'],
  },
  {
    label: 'P10 倒退存量 detail 不同',
    rebate: 'WAITING',
    raw: 'paid',
    reason: 'ILLEGAL_TRANSITION',
    rows: [pendingRow({ raw_status: 'paid', detail: 'order_illegal_transition P10 other' })],
    logs: 1,
    events: ['event:order.illegal_transition'],
  },
  {
    label: '表外码真重复（detail 都为空）',
    rebate: 'CREDITED',
    raw: 'unit-unknown',
    reason: 'UNMAPPED_STATUS',
    rows: [pendingRow({ raw_status: 'unit-unknown' })],
    logs: 0,
    events: [],
  },
  {
    label: '表外码同键 open 已存在但 raw_status 不同',
    rebate: 'CREDITED',
    raw: 'unit-unknown',
    reason: 'UNMAPPED_STATUS',
    rows: [pendingRow({ raw_status: 'unit-other' })],
    logs: 1,
    events: [],
  },
  {
    label: '表外码新开待处理',
    rebate: 'CREDITED',
    raw: 'unit-unknown',
    reason: 'UNMAPPED_STATUS',
    rows: [pendingRow({ inserted: true, raw_status: 'unit-unknown' })],
    logs: 1,
    events: [],
  },
  {
    label: '表外码驱动未回行（无从判断，宁多不漏）',
    rebate: 'CREDITED',
    raw: 'unit-unknown',
    reason: 'UNMAPPED_STATUS',
    rows: [],
    logs: 1,
    events: [],
  },
])(
  '[AC-B1-08i#U20] $label：整条拒收的 P1 日志只有真重复不打，事件、待处理写入与返回值不变',
  async ({ rebate, raw, reason, rows, logs, events }) => {
    const row = { ...current, rebate_status: rebate } as Row;
    const { db, log } = scriptedDb(
      () => 1n,
      () => row,
      rows,
    );
    const order: string[] = [];
    const { d } = withBus(order);
    const { outcome } = await run(db, d, row, incoming({ raw_status: raw }));
    expect(outcome).toEqual({ kind: 'pending', order_id: current.order_id, reason });
    expect(
      log.filter((sql) => sql.startsWith('insert into "app"."order_sync_pending"')),
    ).toHaveLength(1);
    expect(order).toEqual(events);
    expect(vi.mocked(d.logger!.error)).toHaveBeenCalledTimes(logs);
  },
);

const settledMap: StatusMap = {
  platform: 'pdd',
  entries: new Map([
    ...map.entries,
    ['settled', { event: 'PLATFORM_SETTLED', source: 'unit', verified: false, note: '' }],
  ]),
};
const SETTLED_AT = at('2026-10-17T04:05:06.000Z');

/** deps 加结算记录端口：两个方法都往 order 里记名字。 */
function withRecords(order: string[], statementFen: bigint | null = null) {
  const base = deps(order);
  const recordApi = vi.fn<OrderSettlementRecordsPort['recordApi']>(() => {
    order.push('recordApi');
    return Promise.resolve();
  });
  const latestStatementFen = vi.fn<OrderSettlementRecordsPort['latestStatementFen']>(() => {
    order.push('latestStatementFen');
    return Promise.resolve(statementFen);
  });
  const rebate = { ...base.rebate, settlements: { recordApi, latestStatementFen } };
  return { d: { ...base, statusMaps: () => settledMap, rebate }, recordApi };
}

function updateSql(log: readonly string[]): string {
  const sql = log.find((text) => text.startsWith('update "app"."orders"'));
  if (sql === undefined) throw new Error('no orders update');
  return sql;
}

it('[AC-B2-04zj#U3] 结算额算数：读 STATEMENT → 写列 → 记录 → settlement 端口；记录拿报文原值与库内结算时间', async () => {
  const { db, log } = scriptedDb(
    () => 1n,
    () => undefined,
  );
  const order: string[] = [];
  const { d, recordApi } = withRecords(order);
  const report = incoming({
    raw_status: 'settled',
    settle_commission_fen: 15n,
    settled_at: SETTLED_AT,
  });
  await db
    .transaction()
    .execute((trx) => createOrderUpdateStep(d).apply(trx, current, report, ctx));
  expect(order).toEqual(['latestStatementFen', 'recordApi', 'rebate', 'event:order.updated']);
  expect(recordApi.mock.calls[0]?.[1]).toEqual({
    appId: current.app_id,
    orderId: current.order_id,
    commissionFen: 15n,
    reportedSettledAt: SETTLED_AT,
    orderSettledAt: null,
  });
  expect(updateSql(log)).toContain('"union_settled_at" =');
});

it('[AC-B2-04zj#U4] 有 STATEMENT：给 settlement 的是 STATEMENT 金额，记录仍是报文金额', async () => {
  const { db } = scriptedDb(
    () => 1n,
    () => undefined,
  );
  const order: string[] = [];
  const { d, recordApi } = withRecords(order, 12n);
  const report = incoming({ raw_status: 'settled', settle_commission_fen: 15n });
  await db
    .transaction()
    .execute((trx) => createOrderUpdateStep(d).apply(trx, current, report, ctx));
  expect(recordApi.mock.calls[0]?.[1]).toMatchObject({
    commissionFen: 15n,
    reportedSettledAt: null,
  });
  expect(vi.mocked(d.rebate.onUpdated).mock.calls[0]?.[1]).toMatchObject({
    settle_commission_fen: 12n,
  });
});

it('[AC-B2-03s#U3] commission_moved 取自列计划：有效 N 变了为 true，同值重报为 false', async () => {
  const { db } = scriptedDb(
    () => 1n,
    () => undefined,
  );
  const { d } = withRecords([]);
  const step = createOrderUpdateStep(d);
  const est = incoming().est_commission_fen ?? null;
  const moved = incoming({ raw_status: 'settled', settle_commission_fen: (est ?? 0n) + 1n });
  const same = incoming({ raw_status: 'settled', settle_commission_fen: est });
  const row = { ...current, est_commission_fen: est } as Row;
  await db.transaction().execute((trx) => step.apply(trx, row, moved, ctx));
  await db.transaction().execute((trx) => step.apply(trx, row, same, ctx));
  const calls = vi.mocked(d.rebate.onUpdated).mock.calls;
  expect(calls.map(([, change]) => change.commission_moved)).toEqual([true, false]);
});

it('[AC-B2-04zj#U5] 结算额不算数不记录；union_settled_at 报文给了就写，不看状态与结算额；没给不进 UPDATE', async () => {
  const { db, log } = scriptedDb(
    () => 1n,
    () => undefined,
  );
  const order: string[] = [];
  const { d, recordApi } = withRecords(order);
  const step = createOrderUpdateStep(d);
  const given = incoming({ raw_status: 'received', settled_at: SETTLED_AT });
  await db.transaction().execute((trx) => step.apply(trx, current, given, ctx));
  expect(updateSql(log)).toContain('"union_settled_at" =');
  log.length = 0;
  const absent = incoming({ raw_status: 'settled', settle_commission_fen: null });
  await db.transaction().execute((trx) => step.apply(trx, current, absent, ctx));
  expect(updateSql(log)).not.toContain('"union_settled_at"');
  expect(recordApi).not.toHaveBeenCalled();
});

it('[AC-B2-04zj#U6] CAS 两次未命中不写记录；整条拒收连 STATEMENT 都不读', async () => {
  const { db } = scriptedDb(
    () => 0n,
    () => current,
  );
  const order: string[] = [];
  const { d, recordApi } = withRecords(order);
  const step = createOrderUpdateStep(d);
  const report = incoming({ raw_status: 'settled', settle_commission_fen: 15n });
  await expect(
    db.transaction().execute((trx) => step.apply(trx, current, report, ctx)),
  ).rejects.toThrow('ORDER_CAS_CONFLICT');
  expect(recordApi).not.toHaveBeenCalled();

  order.length = 0;
  const backward = { ...current, platform_status: 'SETTLED' } as Row;
  const late = incoming({ raw_status: 'received', settle_commission_fen: 15n });
  await db.transaction().execute((trx) => step.apply(trx, backward, late, ctx));
  expect(order).not.toContain('latestStatementFen');
  expect(recordApi).not.toHaveBeenCalled();
});

// —— B1-08zzc r2（D10-3355 / D10-3406）：淘宝 orders.pid 存登记 pid 原值，更新时按 adzone 比「推广位变了」——

// 推广位键函数在生产由 union 给（taobaoAdzoneOf，单测见 union/infra/taobao/orders.test.ts）；这里替身按同一口径。
const tbSlotKey = (pid: string): string | null =>
  /^mm_\d+_\d+_([1-9][0-9]*)$/.exec(pid)?.[1] ?? (/^[1-9][0-9]*$/.test(pid) ? pid : null);

/** orders UPDATE 的 SET 子句里各列的值（列 → 参数）。 */
function setValues(calls: readonly { sql: string; parameters: readonly unknown[] }[]) {
  const update = calls.find((call) => call.sql.startsWith('update "app"."orders"'));
  if (update === undefined) throw new Error('no orders update');
  const values = new Map<string, unknown>();
  const setPart = update.sql.split(' where ')[0] ?? '';
  for (const [, column, index] of setPart.matchAll(/"(\w+)" = \$(\d+)/g)) {
    values.set(column!, update.parameters[Number(index) - 1]);
  }
  return values;
}

/** 未归因的淘宝订单（库内 pid = storedPid）收到推广位 slot、site_id = siteId 的报文；候选行由替身给。 */
async function taobaoUnattributed(
  storedPid: string | null,
  slot: string,
  rows: readonly SlotPidRow[],
  siteId: string | null = '3001',
) {
  const row = { ...current, platform: 'taobao', user_id: null, pid: storedPid } as Row;
  const { db, calls } = scriptedDb(
    () => 1n,
    () => row,
  );
  const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
    Promise.resolve(rows),
  );
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(() => Promise.resolve([]));
  const slotKey = vi.fn(() => tbSlotKey);
  const { d } = withBus([], { pids: { find, slotCandidates, slotKey } });
  const changed = incoming({
    platform: 'taobao',
    raw_status: 'received',
    promotion_slot: slot,
    site_id: siteId,
  });
  const { outcome } = await run(db, d, row, changed, { ...ctx, platform: 'taobao' });
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const warns = vi.mocked(d.logger!.warn).mock.calls.map(([fields]) => fields as object);
  expect(slotKey.mock.calls).toEqual([['taobao']]);
  return { set: setValues(calls), slotCandidates, warns };
}

it.each([
  { label: 'mm_ 登记', stored: 'mm_1001_3001_2002' },
  { label: '纯数字登记', stored: '2002' },
])(
  '[AC-B1-08zzc#u14] 淘宝未归因、adzone 未变且命中行即库内 pid（$label）：重新匹配一次，不写 pid、不告警',
  async ({ stored }) => {
    const rows: SlotPidRow[] = [
      { pid: stored, pid_scene: 'share', status: 'active', site_id: '3001' },
    ];
    const t = await taobaoUnattributed(stored, '2002', rows);
    expect(t.set.has('pid')).toBe(false);
    expect(t.set.has('relation_id')).toBe(true);
    expect(t.slotCandidates.mock.calls).toEqual([
      [{ appId: current.app_id, platform: 'taobao', unionAccountId: 'unit-account', slot: '2002' }],
    ]);
    expect(t.warns).not.toContainEqual(expect.objectContaining({ outcome: 'pid_changed' }));
    expect(t.warns).not.toContainEqual(expect.objectContaining({ outcome: 'pid_kept' }));
  },
);

it('[AC-B1-08zzc#u19] 淘宝未归因、adzone 未变而登记 pid 已改（mm_ → 纯数字）：写新登记的 pid，首次快照取其淘礼金场景（D10-3454）', async () => {
  const owner = '019a0000-0000-7000-8000-000000000042';
  const row = {
    ...current,
    platform: 'taobao',
    user_id: null,
    rebate_status: 'UNATTRIBUTED',
    pid: 'mm_1001_3001_2002',
    buy_type: 'self',
  } as Row;
  const { db, calls } = scriptedDb(
    () => 1n,
    () => row,
  );
  // 未归因期间登记行由 mm_1001_3001_2002 改成 2002（同账号、同站点、同为 taolijin）；旧 pid 已查不到。
  const registered: SlotPidRow = {
    pid: '2002',
    pid_scene: 'taolijin',
    status: 'pending',
    site_id: '3001',
  };
  const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
    Promise.resolve([registered]),
  );
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(({ pid }) =>
    Promise.resolve(
      pid === registered.pid
        ? [{ pid_scene: registered.pid_scene, status: registered.status, site_id: '3001' }]
        : [],
    ),
  );
  const create = vi.fn<CommissionSnapshotPort['create']>(() =>
    Promise.resolve({ kind: 'created' as const }),
  );
  const { d } = withBus([], {
    pids: { find, slotCandidates, slotKey: () => tbSlotKey },
    bindings: {
      findByRelation: () =>
        Promise.resolve([
          {
            user_id: owner,
            bound_at: at('2026-10-01T00:00:00.000Z'),
            released_at: null,
            cooldown_until: null,
          },
        ]),
    },
    snapshots: { create },
  });
  const changed = incoming({
    platform: 'taobao',
    raw_status: 'received',
    promotion_slot: '2002',
    site_id: '3001',
    attr_params: { relation_id: 'unit-relation', sub_union_id: null, custom_parameters: null },
  });
  const { outcome } = await run(db, d, row, changed, { ...ctx, platform: 'taobao' });
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const set = setValues(calls);
  expect(set.get('pid')).toBe('2002');
  expect(set.get('user_id')).toBe(owner);
  // B1-08zze（D10-3485）：场景取命中行，不再按写入后的 pid 二次查。
  expect(find).not.toHaveBeenCalled();
  expect(create.mock.calls).toHaveLength(1);
  expect(create.mock.calls[0]?.[1]).toMatchObject({
    ownerUserId: owner,
    rebateMode: 'none',
    tljRedpacketFen: null,
  });
  const warns = vi.mocked(d.logger!.warn).mock.calls.map(([fields]) => fields as object);
  expect(warns).not.toContainEqual(expect.objectContaining({ outcome: 'pid_kept' }));
});

/** 同一用户、同一商品的两次点击：较早的淘礼金、较晚的分享（② product 按订单推广位场景取其一）。 */
function sceneClicks(user: string): LinkLogCandidate[] {
  const click = (id: bigint, scene: string, iso: string): LinkLogCandidate => ({
    id,
    link_id: `019a0000-0000-7000-8000-0000000000${id.toString().padStart(2, '0')}`,
    user_id: user,
    platform: 'taobao',
    product_key: 'taobao:unit-item',
    shop_id: null,
    event: 'open',
    result_code: 0,
    pid_scene: scene,
    scene,
    agent_session_id: null,
    created_at: at(iso),
  });
  return [
    click(11n, 'taolijin', '2026-10-14T00:00:00.000Z'),
    click(12n, 'share', '2026-10-15T10:00:00.000Z'),
  ];
}

it.each([{ withSources: true }, { withSources: false }])(
  '[AC-B1-08zze#u1] 淘宝未归因重跑命中淘礼金行、之后端口再查会给分享场景：回填与首次快照仍用命中行场景，候选只查一次、不按 pid 再查（withSources=$withSources）',
  async ({ withSources }) => {
    const owner = '019a0000-0000-7000-8000-000000000042';
    const row = {
      ...current,
      platform: 'taobao',
      user_id: null,
      rebate_status: 'UNATTRIBUTED',
      pid: 'mm_1001_3001_2002',
      buy_type: 'self',
      source_match: null,
      shop_id: null,
    } as Row;
    const { db, calls } = scriptedDb(
      () => 1n,
      () => row,
    );
    const hit: SlotPidRow = {
      pid: '2002',
      pid_scene: 'taolijin',
      status: 'active',
      site_id: '3001',
    };
    // 命中之后登记行被改成分享场景：任何二次查询（候选或按 pid）都会给 share。
    const slotCandidates = vi
      .fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
        Promise.resolve([{ ...hit, pid_scene: 'share' }]),
      )
      .mockImplementationOnce(() => Promise.resolve([hit]));
    const find = vi.fn<OrderPipelineDeps['pids']['find']>(() =>
      Promise.resolve([{ pid_scene: 'share', status: 'active', site_id: '3001' }]),
    );
    const create = vi.fn<CommissionSnapshotPort['create']>(() =>
      Promise.resolve({ kind: 'created' as const }),
    );
    const linkLogs = vi.fn<OrderSourcePorts['linkLogs']>(() => Promise.resolve(sceneClicks(owner)));
    const productKey = vi.fn<OrderSourcePorts['productKey']>(() =>
      Promise.resolve('taobao:unit-item'),
    );
    const { d } = withBus([], {
      pids: { find, slotCandidates, slotKey: () => tbSlotKey },
      bindings: {
        findByRelation: () =>
          Promise.resolve([
            {
              user_id: owner,
              bound_at: at('2026-10-01T00:00:00.000Z'),
              released_at: null,
              cooldown_until: null,
            },
          ]),
      },
      snapshots: { create },
      ...(withSources ? { sources: { linkLogs, productKey } } : {}),
    });
    const changed = incoming({
      platform: 'taobao',
      raw_status: 'received',
      promotion_slot: '2002',
      site_id: '3001',
      attr_params: { relation_id: 'unit-relation', sub_union_id: null, custom_parameters: null },
    });
    const { outcome } = await run(db, d, row, changed, { ...ctx, platform: 'taobao' });
    expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
    const set = setValues(calls);
    expect(set.get('pid')).toBe('2002');
    expect(set.get('user_id')).toBe(owner);
    expect(slotCandidates).toHaveBeenCalledTimes(1);
    expect(find).not.toHaveBeenCalled();
    expect(create.mock.calls).toHaveLength(1);
    expect(create.mock.calls[0]?.[1]).toMatchObject({ ownerUserId: owner, rebateMode: 'none' });
    const warns = vi.mocked(d.logger!.warn).mock.calls.map(([fields]) => fields as object);
    expect(warns).not.toContainEqual(expect.objectContaining({ outcome: 'pid_kept' }));
    if (withSources) {
      expect(linkLogs).toHaveBeenCalledTimes(1);
      expect(set.get('source_match')).toBe('product');
      expect(set.get('source_scene')).toBe('taolijin');
      expect(set.get('link_id')).toBe('019a0000-0000-7000-8000-000000000011');
    } else {
      expect(set.has('source_match')).toBe(false);
    }
  },
);

it.each([
  { label: 'mm_ 登记', hit: 'mm_1001_3001_2002' },
  { label: '纯数字登记', hit: '2002' },
])(
  '[AC-B1-08zzc#u15] 淘宝未归因、adzone 变了且命中（$label）：按 site_id 取命中行，写它登记的 pid 原值',
  async ({ hit }) => {
    const rows: SlotPidRow[] = [
      { pid: 'mm_1001_3002_2002', pid_scene: 'share', status: 'active', site_id: '3002' },
      { pid: hit, pid_scene: 'taolijin', status: 'retired', site_id: '3001' },
    ];
    const t = await taobaoUnattributed('mm_1001_3001_1001', '2002', rows);
    expect(t.set.get('pid')).toBe(hit);
    expect(t.slotCandidates.mock.calls).toEqual([
      [{ appId: current.app_id, platform: 'taobao', unionAccountId: 'unit-account', slot: '2002' }],
    ]);
    expect(t.warns).toContainEqual(expect.objectContaining({ outcome: 'pid_changed' }));
    expect(t.warns).not.toContainEqual(expect.objectContaining({ outcome: 'pid_kept' }));
  },
);

it.each([
  {
    label: 'site 不符',
    rows: [{ pid: 'mm_1001_3002_2002', pid_scene: 'share', status: 'active', site_id: '3002' }],
    site: '3001',
    reason: 'site_mismatch',
  },
  { label: '无候选', rows: [], site: '3001', reason: 'not_ours' },
  {
    label: '报文缺 site_id',
    rows: [{ pid: '2002', pid_scene: 'share', status: 'active', site_id: '3001' }],
    site: null,
    reason: 'not_ours',
  },
])(
  '[AC-B1-08zzc#u16] 淘宝未归因、adzone 变了而找不到命中行（$label）：保留库内 pid，不写裸 adzone，告警一条',
  async ({ rows, site, reason }) => {
    const t = await taobaoUnattributed('mm_1001_3001_1001', '2002', rows, site);
    expect(t.set.has('pid')).toBe(false);
    expect(
      t.warns.filter((fields) => (fields as { outcome?: string }).outcome === 'pid_kept'),
    ).toEqual([{ platform: 'taobao', app_id: current.app_id, reason, outcome: 'pid_kept' }]);
  },
);

it('[AC-B1-08zzc#u17] 京东、拼多多不变：未归因写本次报文推广位，不查候选', async () => {
  for (const platform of ['jd', 'pdd'] as const) {
    const row = { ...current, platform, user_id: null, pid: 'slot-ours' } as Row;
    const { db, calls } = scriptedDb(
      () => 1n,
      () => row,
    );
    const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
      Promise.resolve([]),
    );
    const find = vi.fn<OrderPipelineDeps['pids']['find']>(() => Promise.resolve([]));
    // union 对京东、拼多多不给键函数（等值）。
    const { d } = withBus([], { pids: { find, slotCandidates, slotKey: () => null } });
    const changed = incoming({ platform, raw_status: 'received', promotion_slot: 'slot-new' });
    await run(db, d, row, changed, { ...ctx, platform });
    expect(setValues(calls).get('pid')).toBe('slot-new');
    expect(slotCandidates).not.toHaveBeenCalled();

    // 推广位未变：照旧写同值。
    const same = scriptedDb(
      () => 1n,
      () => row,
    );
    await run(same.db, d, row, incoming({ platform, raw_status: 'received' }), {
      ...ctx,
      platform,
    });
    expect(setValues(same.calls).get('pid')).toBe('slot-ours');
  }
});

// —— B1-08zzi（D10-3808，BR-CALC-19）：订单持久化命中时的推广位场景 attr_pid_scene ——

const SCENE_OWNER = '019a0000-0000-7000-8000-000000000042';

/**
 * 同 scriptedDb，另让 order_sync_pending 的查询回 open 的快照类待处理行（触发 B1-08t 补偿重试）；
 * 其余语句照旧（orders UPDATE 命中一行，orders 查询回 row）。
 */
function sceneDb(row: Row, openSnapshot: boolean) {
  const calls: { sql: string; parameters: readonly unknown[] }[] = [];
  const pending = openSnapshot
    ? [
        {
          id: PENDING_ID,
          reason: 'RULE_VERSION_PLATFORM_MISSING',
          detected_at: at('2026-10-16T00:00:00.000Z'),
          created_at: at('2026-10-16T00:00:00.000Z'),
          resolution_note: null,
        },
      ]
    : [];
  class SceneDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          calls.push({ sql: compiled.sql, parameters: compiled.parameters });
          if (compiled.sql.startsWith('update "app"."orders"')) {
            return Promise.resolve({ rows: [], numAffectedRows: 1n });
          }
          if (compiled.sql.startsWith('select') && compiled.sql.includes('"app"."orders"')) {
            return Promise.resolve({ rows: [row] as R[] });
          }
          if (
            compiled.sql.startsWith('select') &&
            compiled.sql.includes('"app"."order_sync_pending"')
          ) {
            return Promise.resolve({ rows: pending as R[] });
          }
          if (compiled.sql.startsWith('insert into "app"."order_sync_pending"')) {
            return Promise.resolve({ rows: [pendingRow({ inserted: true })] as R[] });
          }
          return Promise.resolve({ rows: [] });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new SceneDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, calls };
}

/** 已归属的淘宝订单：库内推广位 mm_1001_3001_2002、无店铺、尚无来源；场景列与平台状态由用例给。 */
function attributedTaobao(patch: Partial<Row>): Row {
  return {
    ...current,
    platform: 'taobao',
    user_id: SCENE_OWNER,
    rebate_status: 'ESTIMATED',
    pid: 'mm_1001_3001_2002',
    buy_type: 'self',
    activity_type: null,
    source_match: null,
    shop_id: null,
    paid_at_source: 'platform',
    is_presale: false,
    ...patch,
  } as Row;
}

/**
 * 跑一次已归属淘宝订单的更新：pids.find（现查登记行）给 liveScene；sources 注入时本次报文带店铺，
 * 走「已归属待补店铺」的来源重跑（update-step 的 shouldRetryOrderSource 分支）。
 */
async function runAttributedTaobao(input: {
  readonly row: Row;
  readonly openSnapshot: boolean;
  readonly raw: string;
  readonly liveScene: string;
  readonly withSources: boolean;
  readonly patch?: Partial<UnionOrder>;
}) {
  const { db, calls } = sceneDb(input.row, input.openSnapshot);
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(() =>
    Promise.resolve([{ pid_scene: input.liveScene, status: 'active', site_id: '3001' }]),
  );
  const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
    Promise.resolve([]),
  );
  const create = vi.fn<CommissionSnapshotPort['create']>(() =>
    Promise.resolve({ kind: 'created' as const }),
  );
  const linkLogs = vi.fn<OrderSourcePorts['linkLogs']>(() => Promise.resolve([]));
  const productKey = vi.fn<OrderSourcePorts['productKey']>(() =>
    Promise.resolve('taobao:unit-item'),
  );
  const { d } = withBus([], {
    pids: { find, slotCandidates, slotKey: () => tbSlotKey },
    snapshots: { create },
    ...(input.withSources ? { sources: { linkLogs, productKey } } : {}),
  });
  const changed = incoming({
    platform: 'taobao',
    raw_status: input.raw,
    promotion_slot: '2002',
    site_id: '3001',
    ...(input.withSources ? { shop_id: 'unit-shop' } : {}),
    ...input.patch,
  });
  const { outcome } = await run(db, d, input.row, changed, { ...ctx, platform: 'taobao' });
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  return { set: setValues(calls), find, slotCandidates, create, linkLogs };
}

it.each([
  {
    label: 'B1-08t 补偿重试',
    row: attributedTaobao({ platform_status: 'RECEIVED', attr_pid_scene: 'taolijin' }),
    openSnapshot: true,
    raw: 'received',
    patch: {},
  },
  {
    label: '首次跨入快照（定金单付尾款）',
    row: attributedTaobao({
      platform_status: 'DEPOSIT_PAID',
      received_at: null,
      is_presale: true,
      deposit_paid_at: at('2026-10-14T00:00:00.000Z'),
      paid_at: null,
      paid_at_source: null,
      attr_pid_scene: 'taolijin',
    }),
    openSnapshot: false,
    raw: 'paid',
    patch: { deposit_paid_at: at('2026-10-14T00:00:00.000Z') },
  },
])(
  '[AC-B1-08zzi#u1] 已归属、注入 sources 且本次走待补店铺的来源重跑（现查给分享）：$label 仍按库内场景列判淘礼金，不写场景列',
  async ({ row, openSnapshot, raw, patch }) => {
    const t = await runAttributedTaobao({
      row,
      openSnapshot,
      raw,
      liveScene: 'share',
      withSources: true,
      patch,
    });
    // 来源重跑确实走了（现查登记行一次、读点击一次），它的现查结果不盖过列。
    expect(t.find).toHaveBeenCalledTimes(1);
    expect(t.linkLogs).toHaveBeenCalledTimes(1);
    expect(t.set.get('source_match')).toBe('none');
    expect(t.slotCandidates).not.toHaveBeenCalled();
    expect(t.create.mock.calls).toHaveLength(1);
    expect(t.create.mock.calls[0]?.[1]).toMatchObject({
      ownerUserId: SCENE_OWNER,
      rebateMode: 'none',
      tljRedpacketFen: null,
    });
    // 已归因订单的任何路径都不写场景列（[AC-B1-08zzi#9] 同口径）。
    expect(t.set.has('attr_pid_scene')).toBe(false);
  },
);

it.each([
  { label: '补偿重试', platform_status: 'RECEIVED', openSnapshot: true, raw: 'received' },
  { label: '首次跨入', platform_status: 'DEPOSIT_PAID', openSnapshot: false, raw: 'paid' },
])(
  '[AC-B1-08zzi#u2] 已归属、场景列为空（存量单）：$label 照旧按订单推广位现查登记行',
  async ({ platform_status, openSnapshot, raw }) => {
    const deposit = at('2026-10-14T00:00:00.000Z');
    const row = attributedTaobao({
      platform_status,
      attr_pid_scene: null,
      ...(platform_status === 'DEPOSIT_PAID'
        ? {
            received_at: null,
            is_presale: true,
            deposit_paid_at: deposit,
            paid_at: null,
            paid_at_source: null,
          }
        : {}),
    });
    const t = await runAttributedTaobao({
      row,
      openSnapshot,
      raw,
      liveScene: 'taolijin',
      withSources: false,
      patch: platform_status === 'DEPOSIT_PAID' ? { deposit_paid_at: deposit } : {},
    });
    expect(t.find.mock.calls).toEqual([
      [
        {
          appId: current.app_id,
          platform: 'taobao',
          unionAccountId: 'unit-account',
          pid: 'mm_1001_3001_2002',
        },
      ],
    ]);
    expect(t.create.mock.calls).toHaveLength(1);
    expect(t.create.mock.calls[0]?.[1]).toMatchObject({ rebateMode: 'none' });
    expect(t.set.has('attr_pid_scene')).toBe(false);
  },
);

it('[AC-B1-08zzi#u3] 未归因重跑命中分享行、库内场景列为淘礼金：首次快照按命中场景，命中场景随同一条 CAS 写入场景列', async () => {
  const row = {
    ...current,
    platform: 'taobao',
    user_id: null,
    rebate_status: 'UNATTRIBUTED',
    pid: 'mm_1001_3001_2002',
    buy_type: 'self',
    attr_pid_scene: 'taolijin',
  } as Row;
  const { db, calls } = sceneDb(row, false);
  const hit: SlotPidRow = {
    pid: 'mm_1001_3001_2002',
    pid_scene: 'share',
    status: 'active',
    site_id: '3001',
  };
  const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
    Promise.resolve([hit]),
  );
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(() =>
    Promise.resolve([{ pid_scene: 'taolijin', status: 'active', site_id: '3001' }]),
  );
  const create = vi.fn<CommissionSnapshotPort['create']>(() =>
    Promise.resolve({ kind: 'created' as const }),
  );
  const { d } = withBus([], {
    pids: { find, slotCandidates, slotKey: () => tbSlotKey },
    bindings: {
      findByRelation: () =>
        Promise.resolve([
          {
            user_id: SCENE_OWNER,
            bound_at: at('2026-10-01T00:00:00.000Z'),
            released_at: null,
            cooldown_until: null,
          },
        ]),
    },
    snapshots: { create },
  });
  const changed = incoming({
    platform: 'taobao',
    raw_status: 'received',
    promotion_slot: '2002',
    site_id: '3001',
    attr_params: { relation_id: 'unit-relation', sub_union_id: null, custom_parameters: null },
  });
  const { outcome } = await run(db, d, row, changed, { ...ctx, platform: 'taobao' });
  expect(outcome).toEqual({ kind: 'updated', order_id: current.order_id });
  const set = setValues(calls);
  expect(set.get('user_id')).toBe(SCENE_OWNER);
  expect(set.get('attr_pid_scene')).toBe('share');
  const update = calls.find((call) => call.sql.startsWith('update "app"."orders"'));
  expect(update?.sql).toContain('"user_id" is null');
  expect(find).not.toHaveBeenCalled();
  expect(create.mock.calls).toHaveLength(1);
  expect(create.mock.calls[0]?.[1]).toMatchObject({
    ownerUserId: SCENE_OWNER,
    rebateMode: null,
    tljRedpacketFen: 0n,
  });
});

it('[AC-B1-08zzi#u4] 未归因重跑命中但仍未归因：照写命中场景；没命中不写场景列', async () => {
  const hit: SlotPidRow[] = [
    { pid: 'mm_1001_3001_2002', pid_scene: 'share', status: 'active', site_id: '3001' },
  ];
  const matched = await taobaoUnattributed('mm_1001_3001_2002', '2002', hit);
  expect(matched.set.has('user_id')).toBe(false);
  expect(matched.set.get('attr_pid_scene')).toBe('share');

  const missed = await taobaoUnattributed('mm_1001_3001_2002', '2002', []);
  expect(missed.set.has('attr_pid_scene')).toBe(false);
});

// —— 京东已结算的开关（B2-19a，BR-FUND-02 细则第 4 点）——

const jdMap: StatusMap = {
  platform: 'jd',
  entries: new Map(
    (
      [
        ['16', 'PLATFORM_PAID'],
        ['17', 'PLATFORM_RECEIVED'],
      ] as [string, PlatformStatusEvent][]
    ).map(([code, event]) => [code, { event, source: 'unit', verified: false, note: '' }]),
  ),
};
const settledRow = {
  ...current,
  platform_status: 'SETTLED',
  settle_commission_fen: 789n,
  settled_at: at('2026-10-16T16:00:00.000Z'),
} as Row;

/** 一张已 SETTLED 的单收到 raw_status；返回结果、开关读口、UPDATE 条数与同步后的结算佣金参数。 */
async function settledReport(
  platform: 'jd' | 'pdd' | 'taobao',
  rawStatus: string,
  answer: (() => Promise<boolean>) | null,
) {
  const { db, log } = scriptedDb(
    () => 1n,
    () => settledRow,
  );
  const settle = vi.fn((appId: string) => {
    expect(appId).toBe('unit-app');
    return answer === null ? Promise.resolve(true) : answer();
  });
  const { d } = withBus([], {
    statusMaps: () => jdMap,
    ...(answer === null ? {} : { settleByPayMonth: settle }),
  });
  const { outcome } = await run(
    db,
    d,
    { ...settledRow, platform },
    incoming({ platform, raw_status: rawStatus }),
    { ...ctx, platform },
  );
  const updates = log.filter((sql) => sql.startsWith('update "app"."orders"')).length;
  return { outcome, settle, updates, onUpdated: vi.mocked(d.rebate.onUpdated) };
}

const PENDING = { kind: 'pending', reason: 'ILLEGAL_TRANSITION' };

// 错实现：不读开关（关着也 P10）；未注入当关。
it('[AC-B2-19a-UNIT#6] 已 SETTLED 的京东单收到不带信号的 17：关 → 照写且状态、结算佣金不变；开或未注入 → P10 整条不落库', async () => {
  const off = await settledReport('jd', '17', () => Promise.resolve(false));
  expect(off.outcome).toMatchObject({ kind: 'updated' });
  expect(off.updates).toBe(1);
  expect(off.onUpdated.mock.calls[0]?.[1]).toMatchObject({
    from_status: 'SETTLED',
    to_status: 'SETTLED',
    settle_commission_fen: 789n,
    commission_moved: false,
  });
  for (const answer of [() => Promise.resolve(true), null]) {
    const on = await settledReport('jd', '17', answer);
    expect(on.outcome).toMatchObject(PENDING);
    expect(on.updates).toBe(0);
    expect(on.onUpdated).not.toHaveBeenCalled();
  }
});

// 错实现：开关关就豁免京东的一切倒退；不限平台（同一 App 的拼多多、淘宝也豁免）。
it.each([
  ['jd', '16'],
  ['pdd', '17'],
  ['taobao', '17'],
] as const)(
  '[AC-B2-19a-UNIT#7] 京东开关为 false：%s 的 SETTLED 单收到倒退的 %s 仍走 P10，不读开关',
  async (platform, rawStatus) => {
    const result = await settledReport(platform, rawStatus, () => Promise.resolve(false));
    expect(result.outcome).toMatchObject(PENDING);
    expect(result.updates).toBe(0);
    expect(result.settle).not.toHaveBeenCalled();
  },
);

// 错实现：读失败当关（照写）或当开（写待处理）。
it('[AC-B2-19a-UNIT#8] 开关读失败：抛错、整事务回滚，不当作开或关', async () => {
  await expect(
    settledReport('jd', '17', () => Promise.reject(new Error('unit: config store down'))),
  ).rejects.toThrow('unit: config store down');
});

const JD_MAP: StatusMap = {
  platform: 'jd',
  entries: new Map([['16', { event: 'PLATFORM_PAID', source: 'unit', verified: false, note: '' }]]),
};
const TRACKS =
  '"raw_payload_id" = case when order_sync_pending.raw_payload_id is null or excluded.raw_payload_id is null';

// 错实现：reject 不传选项 → 前两例红；不限平台 / 状态 → 中间各例红；P10 开关关（不整条拒收）也推进 → 末例红。
it.each<[string, Partial<Row>, string, boolean, boolean]>([
  ['京东 RECEIVED 倒退', {}, '16', true, true],
  ['京东 RECEIVED 已入账收到表外码', { rebate_status: 'CREDITED' }, '999', true, true],
  [
    '京东 PAID 已入账收到表外码',
    { platform_status: 'PAID', rebate_status: 'CREDITED' },
    '999',
    true,
    false,
  ],
  ['京东 SETTLED 倒退', { platform_status: 'SETTLED' }, '16', true, false],
  [
    '京东 INVALID 已入账收到表外码',
    { platform_status: 'INVALID', rebate_status: 'CREDITED' },
    '999',
    true,
    false,
  ],
  ['拼多多 RECEIVED 倒退', { platform: 'pdd' }, '16', true, false],
  ['淘宝 RECEIVED 倒退', { platform: 'taobao' }, '16', true, false],
  ['京东 RECEIVED 未入账收到表外码', {}, '999', true, false],
  ['京东 RECEIVED 倒退而 P10 开关关', {}, '16', false, false],
])(
  '[AC-B2-19a-UNIT#36] 整条拒收合并待处理时推进归档号只限京东 RECEIVED——%s',
  async (_name, patch, raw_status, regressionHold, tracked) => {
    const row: Row = { ...current, platform: 'jd', ...patch };
    const platform = row.platform as OrderPipelineContext['platform'];
    const { db, calls } = scriptedDb(
      () => 1n,
      () => row,
    );
    const d: OrderUpdateDeps = {
      ...deps([]),
      statusMaps: () => ({ ...JD_MAP, platform }),
      regressionHold: () => regressionHold,
    };
    await run(db, d, row, incoming({ platform, raw_status }), { ...ctx, platform });
    const inserts = calls.filter(({ sql }) =>
      sql.startsWith('insert into "app"."order_sync_pending"'),
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.sql.includes(TRACKS)).toBe(tracked);
    expect(inserts[0]?.parameters).toContain(2n);
  },
);
