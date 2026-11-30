// B1-08h 源码旁单元测试：BR-ATTR-01 开启乱序判定、平台没给修改时间时，首次入库（新建订单行）也累加
// order_sync_no_mtime（D10-39）；B1-08i：首次入库的告警事件与 order.created 经同一个 events 总线、与写库同一事务
// 入队，入队失败整事务回滚。不连库：DummyDriver 不回任何行
// （锁后读 order_keys 为空 → 新子订单；写待处理时回一个 id），只记录编译后的语句与事务边界。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import type { UnionOrder } from '../../union/index.ts';
import type { PlatformStatusEvent, StatusMap } from '../domain/status-map.ts';
import type { CommissionSnapshotPort } from './commission-snapshot-step.ts';
import { createOrderPipeline } from './pipeline-port.ts';
import type { OrderPipelineContext, OrderPipelineDeps, SlotPidRow } from './pipeline-types.ts';
import type { OrderSettlementRecordsPort } from './update-step.ts';

const NOW = '2026-10-17T17:30:00.000Z'; // +08:00 日 2026-10-18
const ATTR = '2026-10-15T16:00:00.000Z'; // +08:00 日 2026-10-16
const APP = 'unit-app';
const USER = '019a0000-0000-7000-8000-000000000042';
const PENDING_ID = 91n;
const at = (iso: string) => new FixedClock(iso).now();

interface Statement {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

/** B1-08zzl：已发记录的 INSERT 抛错；补发读未发键时回这些行。 */
interface AlertDbOptions {
  readonly failSentInsert?: boolean;
  readonly unsentRows?: readonly Record<string, unknown>[];
}

/** dropKeyInserted：丢弃键 INSERT 回 1 行（首次写入）；缺省 0 行（DummyDriver 原样，视为已记过）。 */
function recordingDb(
  dropKeyInserted = false,
  failCommit = false,
  alertDb: AlertDbOptions = {},
): { db: Kysely<DB>; statements: Statement[] } {
  const statements: Statement[] = [];
  const mark = (sql: string): Promise<void> => {
    statements.push({ sql, parameters: [] });
    return Promise.resolve();
  };
  class RecordingDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: { sql: string }): Promise<QueryResult<R>> {
          if (
            alertDb.failSentInsert === true &&
            compiled.sql.startsWith('insert into "app"."sync_drop_alert_sent"')
          ) {
            return Promise.reject(new Error('unit: sent record insert failed'));
          }
          if (compiled.sql.startsWith('select') && compiled.sql.includes('order_sync_drop_keys')) {
            return Promise.resolve({ rows: [...(alertDb.unsentRows ?? [])] as R[] });
          }
          const pending = compiled.sql.startsWith('insert into "app"."order_sync_pending"');
          const dropKey =
            dropKeyInserted && compiled.sql.startsWith('insert into "app"."order_sync_drop_keys"');
          return Promise.resolve({
            rows: (pending ? [{ id: PENDING_ID }] : []) as R[],
            ...(dropKey ? { numAffectedRows: 1n } : {}),
          });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
    override beginTransaction(): Promise<void> {
      return mark('begin');
    }
    override commitTransaction(): Promise<void> {
      if (failCommit) {
        statements.push({ sql: 'commit failed', parameters: [] });
        return Promise.reject(new Error('unit: connection lost before commit'));
      }
      return mark('commit');
    }
    override rollbackTransaction(): Promise<void> {
      return mark('rollback');
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new RecordingDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      if (event.level === 'query') {
        statements.push({ sql: event.query.sql, parameters: event.query.parameters });
      }
    },
  });
  return { db, statements };
}

function statusMap(platform: string): StatusMap {
  const events: [string, PlatformStatusEvent][] = [
    ['paid', 'PLATFORM_PAID'],
    ['rights', 'PLATFORM_RIGHTS'],
  ];
  return {
    platform,
    entries: new Map(
      events.map(([code, event]) => [code, { event, source: 'unit', verified: false, note: '' }]),
    ),
  };
}

function order(patch: Partial<UnionOrder> = {}): UnionOrder {
  // Synthetic normalized DTO; codes are test labels, not platform recordings.
  return {
    platform: 'pdd',
    order_id: 'unit-order',
    sub_order_id: 'unit-child',
    parent_order_id: 'unit-parent',
    promotion_slot: 'slot-ours',
    attr_params: {
      relation_id: null,
      sub_union_id: null,
      custom_parameters: '{"app":"n","uid":"abcd1234"}',
    },
    raw_status: 'paid',
    goods_id: 'unit-item',
    paid_fen: 12345n,
    commission_fen: 789n,
    est_commission_fen: 789n,
    settle_commission_fen: null,
    deposit_paid_at: null,
    paid_at: at(ATTR),
    received_at: null,
    settled_at: null,
    modified_at: null,
    raw_payload_id: '101',
    ...patch,
  };
}

const ctx: OrderPipelineContext = {
  app_id: APP,
  platform: 'pdd',
  union_account_id: 'unit-account',
  query_kind: 'increment',
  scene: '-',
  window_start: '2026-10-01T00:00:00.000Z',
  window_end: NOW,
  requestId: 'unit-request',
};

function setup(overrides: Partial<OrderPipelineDeps> = {}) {
  const { db, statements } = recordingDb();
  const onImported = vi.fn<OrderPipelineDeps['rebate']['onImported']>(() => {
    statements.push({ sql: 'rebate.onImported', parameters: [] });
    return Promise.resolve();
  });
  const deps: OrderPipelineDeps = {
    db,
    clock: new FixedClock(NOW),
    statusMaps: statusMap,
    pids: {
      find: () => Promise.resolve([{ pid_scene: 'self_buy', status: 'active', site_id: null }]),
    },
    accounts: { syncStartAt: () => Promise.resolve(at('2026-10-01T00:00:00.000Z')) },
    users: { findByAttrCode: () => Promise.resolve(USER) },
    bindings: { findByRelation: () => Promise.resolve([]) },
    rebate: { onImported },
    ...overrides,
  };
  return { pipeline: createOrderPipeline(deps), statements, onImported };
}

const isCounter = (s: Statement) => s.sql.includes('"app"."order_sync_counters"');
const writesOrder = (s: Statement) =>
  s.sql.startsWith('insert into "app"."order_keys"') ||
  s.sql.startsWith('insert into "app"."orders"');

it.each([
  { deposit: null, day: '2026-10-16' },
  // 预售：attr_at 取定金时刻（UTC 15:59:59.999 = +08:00 当日 23:59:59.999）。
  { deposit: '2026-10-14T15:59:59.999Z', day: '2026-10-14' },
])(
  '[AC-B1-08h#U6] 开启排序且无 mtime：首次入库同事务计一次 order_sync_no_mtime，日期取 attr_at（定金 $deposit）',
  async ({ deposit, day }) => {
    const { pipeline, statements, onImported } = setup({ mtimeOrdering: () => true });
    const incoming = order({ deposit_paid_at: deposit === null ? null : at(deposit) });
    await expect(pipeline.process(incoming, ctx)).resolves.toMatchObject({ kind: 'inserted' });
    const counters = statements.filter(isCounter);
    expect(counters).toHaveLength(1);
    expect(counters[0]!.parameters).toEqual([APP, 'pdd', day, 'order_sync_no_mtime', 1n]);
    expect(counters[0]!.sql).toContain('on conflict ("app_id", "platform", "date", "counter")');
    // 同一事务：在 begin 与 commit 之间，写订单之后、返利首态端口之前。
    const index = statements.indexOf(counters[0]!);
    const ordersAt = statements.findIndex((s) => s.sql.startsWith('insert into "app"."orders"'));
    expect(statements[0]!.sql).toBe('begin');
    expect(statements.at(-1)!.sql).toBe('commit');
    expect(statements.filter((s) => s.sql === 'begin' || s.sql === 'commit')).toHaveLength(2);
    expect(ordersAt).toBeGreaterThan(0);
    expect(index).toBeGreaterThan(ordersAt);
    expect(index).toBeLessThan(statements.findIndex((s) => s.sql === 'rebate.onImported'));
    expect(onImported).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { label: '排序关', mtimeOrdering: () => false, modified: null },
  { label: '未注入排序（默认关）', mtimeOrdering: undefined, modified: null },
  { label: '排序开但有 mtime', mtimeOrdering: () => true, modified: '2026-10-16T08:09:10.000Z' },
])(
  '[AC-B1-08h#U7] $label：首次入库不计 order_sync_no_mtime',
  async ({ mtimeOrdering, modified }) => {
    const { pipeline, statements } = setup(mtimeOrdering === undefined ? {} : { mtimeOrdering });
    const incoming = order({ modified_at: modified === null ? null : at(modified) });
    await expect(pipeline.process(incoming, ctx)).resolves.toMatchObject({ kind: 'inserted' });
    expect(statements.some(writesOrder)).toBe(true);
    expect(statements.filter(isCounter)).toEqual([]);
  },
);

it.each([
  { label: 'PID_NOT_OURS', deps: { pids: { find: () => Promise.resolve([]) } }, patch: {} },
  { label: 'NO_PAY_TIME', deps: {}, patch: { paid_at: null, deposit_paid_at: null } },
  {
    label: 'BEFORE_SYNC_START',
    deps: { accounts: { syncStartAt: () => Promise.resolve(at('2026-10-15T16:00:00.001Z')) } },
    patch: {},
  },
  { label: 'UNMAPPED_STATUS', deps: {}, patch: { raw_status: 'outside-map' } },
  { label: 'ILLEGAL_TRANSITION', deps: {}, patch: { raw_status: 'rights' } },
] satisfies { label: string; deps: Partial<OrderPipelineDeps>; patch: Partial<UnionOrder> }[])(
  '[AC-B1-08h#U8] 开启排序且无 mtime，但 $label 不建行：不计 order_sync_no_mtime',
  async ({ label, deps, patch }) => {
    const { pipeline, statements, onImported } = setup({ ...deps, mtimeOrdering: () => true });
    const result = await pipeline.process(order(patch), ctx);
    expect(['dropped', 'pending']).toContain(result.kind);
    expect(result.reason).toBe(label);
    expect(statements.some(writesOrder)).toBe(false);
    expect(statements.filter(isCounter)).toEqual([]);
    expect(onImported).not.toHaveBeenCalled();
  },
);

// —— 告警事件（B1-08i；D10-47 / D10-48 / D10-57：与领域事件同一个 events 总线）——

type Publish = NonNullable<OrderPipelineDeps['events']>['publish'];

/** 事件总线替身：每次入队在语句流里记 event:<事件名>（参数为是否在事务内）。 */
function bus(statements: Statement[]) {
  return vi.fn<Publish>((trx, event) => {
    statements.push({ sql: `event:${event.name}`, parameters: [trx.isTransaction] });
    return Promise.resolve({ eventId: event.eventId ?? 'unit', duplicate: false });
  });
}

it('[AC-B1-08i#U16] 首态为表外事件（非法首态）：不建行，写待处理后同一事务入队 order.illegal_transition；映射表外的码不入队', async () => {
  const publish = vi.fn<Publish>();
  const { pipeline, statements } = setup({ events: { publish } });
  publish.mockImplementation(bus(statements));
  const result = await pipeline.process(order({ raw_status: 'rights' }), ctx);
  expect(result).toEqual({ kind: 'pending', reason: 'ILLEGAL_TRANSITION' });
  expect(statements.some(writesOrder)).toBe(false);
  const sqls = statements.map((s) => s.sql);
  const pendingAt = sqls.findIndex((sql) =>
    sql.startsWith('insert into "app"."order_sync_pending"'),
  );
  const alertAt = sqls.indexOf('event:order.illegal_transition');
  expect(sqls[0]).toBe('begin');
  expect(sqls.at(-1)).toBe('commit');
  expect(pendingAt).toBeGreaterThan(0);
  expect(alertAt).toBeGreaterThan(pendingAt);
  expect(statements[alertAt]?.parameters).toEqual([true]);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0]?.[1]).toEqual({
    appId: APP,
    name: 'order.illegal_transition',
    payload: {
      order_id: null,
      pending_id: String(PENDING_ID),
      platform: 'pdd',
      reason: 'ILLEGAL_TRANSITION',
      rule: 'illegal',
      from_status: null,
      event: 'PLATFORM_RIGHTS',
      outcome: 'rejected',
    },
    eventId: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ),
  });
  expect(JSON.stringify(publish.mock.calls[0]?.[1])).not.toContain('unit-child');

  const unmapped = setup({ events: { publish } });
  await expect(
    unmapped.pipeline.process(order({ raw_status: 'outside-map' }), ctx),
  ).resolves.toEqual({
    kind: 'pending',
    reason: 'UNMAPPED_STATUS',
  });
  expect(publish).toHaveBeenCalledTimes(1);
});

it('[AC-B1-08i#U17] 首次入库遇淘宝绑定冲突：未归因入库，与 order.created 同一总线、同一 trx（与返利首态端口同一 trx）入队 order.attr_binding_conflict', async () => {
  const publish = vi.fn<Publish>();
  const bound = at('2026-10-01T00:00:00.000Z');
  const { pipeline, statements, onImported } = setup({
    events: { publish },
    bindings: {
      findByRelation: () =>
        Promise.resolve([
          { user_id: 'unit-user-a', bound_at: bound, released_at: null, cooldown_until: null },
          { user_id: 'unit-user-b', bound_at: bound, released_at: null, cooldown_until: null },
        ]),
    },
  });
  publish.mockImplementation(bus(statements));
  const taobao = order({
    platform: 'taobao',
    attr_params: { relation_id: 'unit-rel', sub_union_id: null, custom_parameters: null },
  });
  const result = await pipeline.process(taobao, { ...ctx, platform: 'taobao' });
  expect(result).toMatchObject({ kind: 'inserted' });
  expect(onImported.mock.calls[0]?.[1]).toMatchObject({ attributed: false });
  expect(publish.mock.calls.map(([, event]) => event.name)).toEqual([
    'order.created',
    'order.attr_binding_conflict',
  ]);
  for (const [trx] of publish.mock.calls) expect(trx).toBe(onImported.mock.calls[0]?.[0]);
  expect(publish.mock.calls[0]?.[1]).toMatchObject({ payload: { attributed: false } });
  expect(publish.mock.calls[1]?.[1]).toEqual({
    appId: APP,
    name: 'order.attr_binding_conflict',
    payload: { order_id: result.order_id, platform: 'taobao' },
  });
  expect(JSON.stringify(publish.mock.calls[1]?.[1])).not.toContain('unit-user-');
  const sqls = statements.map((s) => s.sql);
  expect(sqls.indexOf('event:order.attr_binding_conflict')).toBeGreaterThan(
    sqls.indexOf('rebate.onImported'),
  );
  expect(sqls.at(-1)).toBe('commit');
});

it.each([
  { label: '非法首态', alert: 'order.illegal_transition', patch: { raw_status: 'rights' } },
  {
    label: '淘宝绑定冲突',
    alert: 'order.attr_binding_conflict',
    patch: {
      platform: 'taobao',
      attr_params: { relation_id: 'unit-rel', sub_union_id: null, custom_parameters: null },
    },
  },
] satisfies { label: string; alert: string; patch: Partial<UnionOrder> }[])(
  '[AC-B1-08i#U19] $label：$alert 入队失败，待处理 / 订单写入随整事务回滚，错误原样抛出',
  async ({ alert, patch }) => {
    const failure = new Error('unit-bus-failure');
    const publish = vi.fn<Publish>();
    const bound = at('2026-10-01T00:00:00.000Z');
    const { pipeline, statements } = setup({
      events: { publish },
      bindings: {
        findByRelation: () =>
          Promise.resolve([
            { user_id: 'unit-user-a', bound_at: bound, released_at: null, cooldown_until: null },
            { user_id: 'unit-user-b', bound_at: bound, released_at: null, cooldown_until: null },
          ]),
      },
    });
    const record = bus(statements);
    publish.mockImplementation(async (trx, event) => {
      await record(trx, event);
      if (event.name === alert) throw failure;
      return { eventId: 'unit', duplicate: false };
    });
    const platform = patch.platform ?? 'pdd';
    await expect(pipeline.process(order(patch), { ...ctx, platform })).rejects.toBe(failure);
    const sqls = statements.map((s) => s.sql);
    expect(sqls[0]).toBe('begin');
    expect(sqls).toContain(`event:${alert}`);
    expect(sqls.at(-1)).toBe('rollback');
    expect(sqls).not.toContain('commit');
  },
);

const SETTLED_AT = at('2026-10-17T04:05:06.000Z');

function settledStatusMap(platform: string): StatusMap {
  const entries = new Map(statusMap(platform).entries);
  entries.set('settled', {
    event: 'PLATFORM_SETTLED',
    source: 'unit',
    verified: false,
    note: '',
  });
  return { platform, entries };
}

/** A pipeline over a status map with a settled code and the record port; both record their call. */
function settledPipeline(snapshots?: CommissionSnapshotPort) {
  const { db, statements } = recordingDb();
  const mark = (sql: string) => {
    statements.push({ sql, parameters: [] });
    return Promise.resolve();
  };
  const recordApi = vi.fn<OrderSettlementRecordsPort['recordApi']>(() => mark('recordApi'));
  const pipeline = createOrderPipeline({
    db,
    clock: new FixedClock(NOW),
    statusMaps: settledStatusMap,
    pids: {
      find: () => Promise.resolve([{ pid_scene: 'self_buy', status: 'active', site_id: null }]),
    },
    accounts: { syncStartAt: () => Promise.resolve(at('2026-10-01T00:00:00.000Z')) },
    users: { findByAttrCode: () => Promise.resolve(USER) },
    bindings: { findByRelation: () => Promise.resolve([]) },
    rebate: {
      onImported: () => mark('rebate.onImported'),
      settlements: {
        recordApi,
        latestStatementFen: () => Promise.reject(new Error('a first import reads no STATEMENT')),
      },
    },
    ...(snapshots === undefined ? {} : { snapshots }),
  });
  return { pipeline, statements, recordApi };
}

it('[AC-B2-04zj#U7] P12 有结算额：订单行之后、settlement 端口之前记一条，报文原值，订单回退为空', async () => {
  const { pipeline, statements, recordApi } = settledPipeline();
  const report = order({
    raw_status: 'settled',
    settle_commission_fen: 15n,
    settled_at: SETTLED_AT,
  });
  await expect(pipeline.process(report, ctx)).resolves.toMatchObject({ kind: 'inserted' });
  expect(recordApi.mock.calls[0]?.[1]).toMatchObject({
    appId: APP,
    commissionFen: 15n,
    reportedSettledAt: SETTLED_AT,
    orderSettledAt: null,
  });
  const sqls = statements.map((s) => s.sql);
  const inserted = sqls.findIndex((sql) => sql.startsWith('insert into "app"."orders"'));
  expect(sqls.indexOf('recordApi')).toBeGreaterThan(inserted);
  expect(sqls.indexOf('rebate.onImported')).toBeGreaterThan(sqls.indexOf('recordApi'));
  expect(sqls[inserted]).toContain('"settle_commission_fen"');
  expect(sqls[inserted]).toContain('"union_settled_at"');
});

it('[AC-B2-04zj#U8] P12 无结算额不记录，union_settled_at 仍随 INSERT 写', async () => {
  const { pipeline, statements, recordApi } = settledPipeline();
  const report = order({ raw_status: 'settled', settled_at: SETTLED_AT });
  await expect(pipeline.process(report, ctx)).resolves.toMatchObject({ kind: 'inserted' });
  expect(recordApi).not.toHaveBeenCalled();
  const insert = statements.find((s) => s.sql.startsWith('insert into "app"."orders"'));
  expect(insert?.parameters).toContainEqual(SETTLED_AT);
  expect(insert?.sql).toContain('"union_settled_at"');
});

function snapshotSpy() {
  const create = vi.fn<CommissionSnapshotPort['create']>(() =>
    Promise.resolve({ kind: 'existing' }),
  );
  return { create };
}

it('[AC-B2-04zj#U13] P12 有结算额：快照基数取将写入的结算额，不取预估（BR-CALC-02）', async () => {
  const snapshots = snapshotSpy();
  const { pipeline } = settledPipeline(snapshots);
  const report = order({
    raw_status: 'settled',
    est_commission_fen: 1000n,
    settle_commission_fen: 800n,
    service_fee_fen: 0n,
    settled_at: SETTLED_AT,
  });
  await pipeline.process(report, ctx);
  expect(snapshots.create.mock.calls[0]?.[1]).toMatchObject({ nBaseFen: 800n });
});

it('[AC-B2-04zj#U14] P12 结算额为 0 不回退预估；无结算额才取预估', async () => {
  const zero = snapshotSpy();
  await settledPipeline(zero).pipeline.process(
    order({
      raw_status: 'settled',
      est_commission_fen: 1000n,
      settle_commission_fen: 0n,
      service_fee_fen: 0n,
      settled_at: SETTLED_AT,
    }),
    ctx,
  );
  expect(zero.create.mock.calls[0]?.[1]).toMatchObject({ nBaseFen: 0n });

  const none = snapshotSpy();
  await settledPipeline(none).pipeline.process(
    order({
      raw_status: 'settled',
      est_commission_fen: 1000n,
      service_fee_fen: 0n,
      settled_at: SETTLED_AT,
    }),
    ctx,
  );
  expect(none.create.mock.calls[0]?.[1]).toMatchObject({ nBaseFen: 1000n });
});

// —— B1-08zzc：淘宝推广位按 adzone + site_id 匹配（BR-ATTR-02、D10-3355）——
// 两种存法（mm_ / 纯数字）取 adzone 在 union 的 slotCandidates 里做（见 order-sync-ports.test.ts）；这里替身直接给候选行。
// r2（D10-3406）：候选行带登记 pid，淘宝命中后 orders.pid 写它；SITE_MISMATCH 的 P1 在事务提交成功之后才发。

const TB_CTX: OrderPipelineContext = { ...ctx, platform: 'taobao' };

function tbRow(
  site_id: string,
  pid_scene = 'self_buy',
  status = 'active',
  pid = `mm_1001_${site_id}_2002`,
): SlotPidRow {
  return { pid, site_id, pid_scene, status };
}

/** B1-08zzl（S1-1 / S1-2）：注入时钟的起点、logger 的级别探针（pino isLevelEnabled 的替身）、或不注入 logger。 */
interface LogOptions {
  readonly clockAt?: string;
  readonly isLevelEnabled?: (level: string) => boolean;
  readonly noLogger?: boolean;
}

function slotSetup(
  rows: readonly SlotPidRow[],
  dropKeyInserted = false,
  failCommit = false,
  alertDb: AlertDbOptions = {},
  logOptions: LogOptions = {},
) {
  const { db, statements } = recordingDb(dropKeyInserted, failCommit, alertDb);
  const slotCandidates = vi.fn<NonNullable<OrderPipelineDeps['pids']['slotCandidates']>>(() =>
    Promise.resolve(rows),
  );
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(() => Promise.resolve([]));
  const syncStartAt = vi.fn<OrderPipelineDeps['accounts']['syncStartAt']>(() =>
    Promise.resolve(at('2026-10-01T00:00:00.000Z')),
  );
  // 告警打出时在语句流里记一笔，用来核对它与 commit 的先后。
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn((fields: unknown) => {
      if ((fields as { alert?: string } | undefined)?.alert === 'P1') {
        statements.push({ sql: 'P1 alert', parameters: [] });
      }
    }),
    ...(logOptions.isLevelEnabled === undefined
      ? {}
      : { isLevelEnabled: logOptions.isLevelEnabled }),
  };
  const clock = new FixedClock(logOptions.clockAt ?? NOW);
  const pipeline = createOrderPipeline({
    db,
    clock,
    statusMaps: statusMap,
    pids: { find, slotCandidates },
    accounts: { syncStartAt },
    users: { findByAttrCode: () => Promise.resolve(USER) },
    bindings: { findByRelation: () => Promise.resolve([]) },
    rebate: { onImported: () => Promise.resolve() },
    ...(logOptions.noLogger === true ? {} : { logger }),
  });
  const p1 = () =>
    [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].filter(
      ([fields]) => (fields as { alert?: string } | undefined)?.alert === 'P1',
    );
  return { pipeline, statements, slotCandidates, find, syncStartAt, p1, logger, clock };
}

function taobaoOrder(patch: Partial<UnionOrder> = {}): UnionOrder {
  return order({ platform: 'taobao', promotion_slot: '2002', site_id: '3001', ...patch });
}

const ordersInsert = (statements: Statement[]) =>
  statements.find((s) => s.sql.startsWith('insert into "app"."orders"'));
const dropKeyInsert = (statements: Statement[]) =>
  statements.find((s) => s.sql.startsWith('insert into "app"."order_sync_drop_keys"'));
/** orders INSERT 里 "pid" 列的值。 */
const insertedPid = (statements: Statement[]): unknown => {
  const insert = ordersInsert(statements);
  const columns = /\(([^)]*)\) values/.exec(insert?.sql ?? '')?.[1]?.split(', ') ?? [];
  return insert?.parameters[columns.indexOf('"pid"')];
};

it.each([
  { first: 'share', hit: 'self_buy', expected: 'self', absent: 'share' },
  { first: 'self_buy', hit: 'share', expected: 'share', absent: 'self' },
])(
  '[AC-B1-08zzc#u1] 同 adzone 多行：取 site_id 相等的那行（$hit），不沿用首行；orders.pid 写该行登记的 pid',
  async ({ first, hit, expected, absent }) => {
    const t = slotSetup([tbRow('3002', first, 'pending'), tbRow('3001', hit)]);
    await expect(t.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toMatchObject({
      kind: 'inserted',
    });
    const insert = ordersInsert(t.statements);
    const params = insert?.parameters ?? [];
    expect(params).toContain(expected);
    expect(params).not.toContain(absent);
    // r2（D10-3406）："pid" 列写命中行登记的 pid 原值，不是报文的 adzone_id。
    expect(insertedPid(t.statements)).toBe('mm_1001_3001_2002');
    expect(t.slotCandidates.mock.calls).toEqual([
      [{ appId: APP, platform: 'taobao', unionAccountId: 'unit-account', slot: '2002' }],
    ]);
    expect(t.find).not.toHaveBeenCalled();
    expect(t.p1()).toEqual([]);
  },
);

it.each([
  { label: '无付款时间', patch: { paid_at: null, deposit_paid_at: null } },
  { label: '早于同步起点', patch: { paid_at: at('2026-09-20T02:00:00.000Z') } },
])(
  '[AC-B1-08zzc#u2] adzone 命中、site 不符且$label：记 SITE_MISMATCH，首次写入时发一条不含订单数据的 P1',
  async ({ patch }) => {
    const rows = [tbRow('3001'), tbRow('3002', 'share', 'retired')];
    const t = slotSetup(rows, true);
    const incoming = taobaoOrder({ site_id: '3003', ...patch });
    await expect(t.pipeline.process(incoming, TB_CTX)).resolves.toEqual({
      kind: 'dropped',
      reason: 'SITE_MISMATCH',
    });
    expect(dropKeyInsert(t.statements)?.parameters).toEqual([
      APP,
      'taobao',
      'unit-child',
      'SITE_MISMATCH',
      at(NOW),
    ]);
    expect(t.statements.some(writesOrder)).toBe(false);
    expect(t.syncStartAt).not.toHaveBeenCalled();
    const alerts = t.p1();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.[0]).toEqual({
      alert: 'P1',
      platform: 'taobao',
      app_id: APP,
      reason: 'SITE_MISMATCH',
      outcome: 'dropped',
    });

    // 同一子订单已记过（丢弃键未新写）：照样丢弃，不重复告警。
    const again = slotSetup(rows, false);
    await expect(again.pipeline.process(incoming, TB_CTX)).resolves.toMatchObject({
      reason: 'SITE_MISMATCH',
    });
    expect(again.p1()).toEqual([]);
  },
);

it('[AC-B1-08zzc#u3] 订单缺 site_id 或候选为空：PID_NOT_OURS，不告警', async () => {
  // 缺键、null、空串三种缺法。
  for (const patch of [{ site_id: null }, { site_id: '' }, {}] satisfies Partial<UnionOrder>[]) {
    const t = slotSetup([tbRow('3001')], true);
    const incoming = order({ platform: 'taobao', promotion_slot: '2002', ...patch });
    await expect(t.pipeline.process(incoming, TB_CTX)).resolves.toEqual({
      kind: 'dropped',
      reason: 'PID_NOT_OURS',
    });
    expect(dropKeyInsert(t.statements)?.parameters).toContain('PID_NOT_OURS');
    expect(t.p1()).toEqual([]);
  }
  const miss = slotSetup([], true);
  await expect(miss.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'PID_NOT_OURS',
  });
  expect(miss.p1()).toEqual([]);
});

it('[AC-B1-08zzc#u4] 候选按本 App、本联盟账号读取；京东、拼多多候选无 site_id 取首行，不看订单 site_id', async () => {
  const t = slotSetup([]);
  await t.pipeline.process(taobaoOrder(), {
    ...TB_CTX,
    app_id: 'other-app',
    union_account_id: 'acc-2',
  });
  expect(t.slotCandidates.mock.calls).toEqual([
    [{ appId: 'other-app', platform: 'taobao', unionAccountId: 'acc-2', slot: '2002' }],
  ]);

  for (const platform of ['jd', 'pdd'] as const) {
    const other = slotSetup([
      { pid: '1001_2002', pid_scene: 'share', status: 'retired', site_id: null },
    ]);
    const incoming = order({ platform, promotion_slot: '1001_2002' });
    await expect(other.pipeline.process(incoming, { ...ctx, platform })).resolves.toMatchObject({
      kind: 'inserted',
    });
    expect(other.slotCandidates.mock.calls).toEqual([
      [{ appId: APP, platform, unionAccountId: 'unit-account', slot: '1001_2002' }],
    ]);
    expect(ordersInsert(other.statements)?.parameters).toContain('share');
    // 京东、拼多多不变：orders.pid 写订单推广位。
    expect(insertedPid(other.statements)).toBe('1001_2002');
  }
});

it('[AC-B1-08zzc#u5] 只注入 find 的替身：沿用推广位等值匹配', async () => {
  const find = vi.fn<OrderPipelineDeps['pids']['find']>(() =>
    Promise.resolve([{ pid_scene: 'self_buy', status: 'active', site_id: null }]),
  );
  const { pipeline } = setup({ pids: { find } });
  await expect(pipeline.process(taobaoOrder({ site_id: null }), TB_CTX)).resolves.toMatchObject({
    kind: 'inserted',
  });
  expect(find.mock.calls).toEqual([
    [{ appId: APP, platform: 'taobao', unionAccountId: 'unit-account', pid: '2002' }],
  ]);
});

it.each([
  { label: 'mm_ 登记', pid: 'mm_1001_3001_2002' },
  { label: '纯数字登记', pid: '2002' },
])(
  '[AC-B1-08zzc#u11] 淘宝首次入库（$label）：orders.pid 写命中行登记的 pid 原值',
  async ({ pid }) => {
    const t = slotSetup([tbRow('3001', 'taolijin', 'active', pid)]);
    await expect(t.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toMatchObject({
      kind: 'inserted',
    });
    expect(insertedPid(t.statements)).toBe(pid);
  },
);

it('[AC-B1-08zzc#u12] SITE_MISMATCH：提交失败不发 P1；提交成功后才发一次，且在 commit 之后', async () => {
  const rows = [tbRow('3001')];
  const incoming = taobaoOrder({ site_id: '3003' });

  const failed = slotSetup(rows, true, true);
  await expect(failed.pipeline.process(incoming, TB_CTX)).rejects.toThrow('connection lost');
  expect(dropKeyInsert(failed.statements)).toBeDefined();
  expect(failed.p1()).toEqual([]);

  const ok = slotSetup(rows, true);
  await expect(ok.pipeline.process(incoming, TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'SITE_MISMATCH',
  });
  expect(ok.p1()).toHaveLength(1);
  const marks = ok.statements.map((statement) => statement.sql);
  expect(marks.indexOf('P1 alert')).toBeGreaterThan(marks.indexOf('commit'));
  expect(marks.indexOf('commit')).toBeGreaterThan(-1);
});

// —— B1-08zzl（D10-4036 乙）：SITE_MISMATCH 的 P1 至少一次：首发后插已发记录，订单同步补发缺已发记录的键 ——

const sentInserts = (statements: Statement[]) =>
  statements.filter((s) => s.sql.startsWith('insert into "app"."sync_drop_alert_sent"'));
const P1_FIELDS = {
  alert: 'P1',
  platform: 'taobao',
  app_id: APP,
  reason: 'SITE_MISMATCH',
  outcome: 'dropped',
};

it('[AC-B1-08zzl#u1] 首发：commit 之后发 P1，紧接着在事务外插该键的已发记录（同键冲突不写）', async () => {
  const t = slotSetup([tbRow('3001')], true);
  await expect(t.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'SITE_MISMATCH',
  });
  const marks = t.statements.map((statement) => statement.sql);
  const commit = marks.indexOf('commit');
  const alert = marks.indexOf('P1 alert');
  const inserts = sentInserts(t.statements);
  expect(inserts).toHaveLength(1);
  const insert = marks.indexOf(inserts[0]!.sql);
  expect(commit).toBeGreaterThan(-1);
  expect(alert).toBeGreaterThan(commit);
  expect(insert).toBeGreaterThan(alert);
  expect(inserts[0]!.sql).toContain(
    'on conflict on constraint "sync_drop_alert_sent_key" do nothing',
  );
  expect(inserts[0]!.parameters).toEqual([APP, 'taobao', 'unit-child', 'SITE_MISMATCH', at(NOW)]);
  expect(t.p1().map(([fields]) => fields)).toEqual([P1_FIELDS]);
});

it('[AC-B1-08zzl#u2] 已发记录插入失败只记 warn（不含订单号），本单照常返回 dropped', async () => {
  const t = slotSetup([tbRow('3001')], true, false, { failSentInsert: true });
  await expect(t.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'SITE_MISMATCH',
  });
  expect(t.p1()).toHaveLength(1);
  expect(t.logger.warn).toHaveBeenCalledExactlyOnceWith(
    {
      platform: 'taobao',
      app_id: APP,
      reason: 'SITE_MISMATCH',
      outcome: 'alert_sent_record_failed',
      error_name: 'Error',
    },
    expect.any(String),
  );
  expect(JSON.stringify(t.logger.warn.mock.calls)).not.toContain('unit-child');
});

it('[AC-B1-08zzl#u3] 丢弃键已记过、提交失败或其他丢弃原因：都不写已发记录', async () => {
  const again = slotSetup([tbRow('3001')], false);
  await again.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX);
  expect(sentInserts(again.statements)).toEqual([]);

  const failed = slotSetup([tbRow('3001')], true, true);
  await expect(failed.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX)).rejects.toThrow(
    'connection lost',
  );
  expect(sentInserts(failed.statements)).toEqual([]);

  const other = slotSetup([], true);
  await expect(other.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'PID_NOT_OURS',
  });
  expect(sentInserts(other.statements)).toEqual([]);
  expect(other.p1()).toEqual([]);
});

it('[AC-B1-08zzl#u4] 补发只读本 App、本平台、宽限外、无已发记录的 SITE_MISMATCH 键，不加锁', async () => {
  const t = slotSetup([]);
  await expect(t.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' })).resolves.toBe(
    0,
  );
  expect(t.statements).toHaveLength(1);
  const read = t.statements[0]!;
  expect(read.sql).toMatch(/^select .* from "app"\."order_sync_drop_keys" as "k" /);
  expect(read.sql).toContain(
    'not exists (select 1 as "one" from "app"."sync_drop_alert_sent" as "s" where "s"."app_id" = "k"."app_id" and "s"."platform" = "k"."platform" and "s"."sub_order_id" = "k"."sub_order_id" and "s"."reason" = "k"."reason")',
  );
  expect(read.sql).toContain('"k"."created_at" < $4');
  expect(read.sql).not.toMatch(/for update|for share|skip locked/);
  // 宽限 5 分钟，只用注入的 Clock（NOW），不读库时钟。
  expect(read.parameters).toEqual([
    APP,
    'taobao',
    'SITE_MISMATCH',
    new Date(at(NOW).getTime() - 5 * 60_000),
    500,
  ]);
  expect(read.sql).not.toContain('now()');
  expect(t.p1()).toEqual([]);
  expect(t.statements.some((s) => s.sql === 'begin')).toBe(false);
});

it('[AC-B1-08zzl#u5] 补发：逐键先发一条 P1 再插已发记录；插失败只 warn，其余键照发', async () => {
  const keys = ['k-1', 'k-2'].map((sub_order_id) => ({
    app_id: APP,
    platform: 'taobao',
    sub_order_id,
    reason: 'SITE_MISMATCH',
  }));
  const t = slotSetup([], false, false, { unsentRows: keys });
  await expect(t.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' })).resolves.toBe(
    2,
  );
  const marks = t.statements.map((s) => (s.sql === 'P1 alert' ? 'P1' : s.sql.split(' (')[0]));
  expect(marks.slice(1)).toEqual([
    'P1',
    'insert into "app"."sync_drop_alert_sent"',
    'P1',
    'insert into "app"."sync_drop_alert_sent"',
  ]);
  expect(sentInserts(t.statements).map((s) => s.parameters[2])).toEqual(['k-1', 'k-2']);
  expect(t.p1().map(([fields]) => fields)).toEqual([P1_FIELDS, P1_FIELDS]);

  const failing = slotSetup([], false, false, { unsentRows: keys, failSentInsert: true });
  await expect(
    failing.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' }),
  ).resolves.toBe(2);
  expect(failing.p1()).toHaveLength(2);
  expect(failing.logger.warn).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(failing.logger.warn.mock.calls)).not.toMatch(/k-1|k-2/);
});

it('[AC-B1-08zzl#u6] 丢弃键的建键时刻显式写注入 Clock 的当前时刻，不用库的 DEFAULT now()；各丢弃原因一样', async () => {
  const CLOCK_AT = '2031-01-02T03:04:05.000Z';
  const mismatch = slotSetup([tbRow('3001')], true, false, {}, { clockAt: CLOCK_AT });
  await mismatch.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX);
  const notOurs = slotSetup([], true, false, {}, { clockAt: CLOCK_AT });
  await expect(notOurs.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toMatchObject({
    reason: 'PID_NOT_OURS',
  });
  for (const t of [mismatch, notOurs]) {
    const insert = dropKeyInsert(t.statements);
    expect(insert?.sql).toMatch(
      /^insert into "app"\."order_sync_drop_keys" \("app_id", "platform", "sub_order_id", "reason", "created_at"\) values \(\$1, \$2, \$3, \$4, \$5\)/,
    );
    expect(insert?.sql).not.toContain('now()');
    expect(insert?.parameters[4]).toEqual(at(CLOCK_AT));
  }
  // 推进注入时钟后再丢一单：建键时刻跟着 Clock 走（库时钟没变）。
  const later = slotSetup([tbRow('3001')], true, false, {}, { clockAt: CLOCK_AT });
  later.clock.advanceMs(42_000);
  await later.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX);
  expect(dropKeyInsert(later.statements)?.parameters[4]).toEqual(
    new Date(at(CLOCK_AT).getTime() + 42_000),
  );
});

it('[AC-B1-08zzl#u7] error 级别关着或没注入 logger：首发与补发都不记已发；级别打开后补发恰好一条并记已发', async () => {
  let enabled = false;
  const isLevelEnabled = vi.fn((level: string) => enabled && level === 'error');
  const off = slotSetup([tbRow('3001')], true, false, {}, { isLevelEnabled });
  await expect(off.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX)).resolves.toEqual({
    kind: 'dropped',
    reason: 'SITE_MISMATCH',
  });
  expect(isLevelEnabled).toHaveBeenCalledWith('error');
  expect(sentInserts(off.statements)).toEqual([]);
  expect(off.p1()).toEqual([]);

  const key = { app_id: APP, platform: 'taobao', sub_order_id: 'k-1', reason: 'SITE_MISMATCH' };
  const redispatch = slotSetup([], false, false, { unsentRows: [key] }, { isLevelEnabled });
  // 级别仍关着：补发读到键，但不记已发（键留给下一轮）。
  await redispatch.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' });
  expect(sentInserts(redispatch.statements)).toEqual([]);
  expect(redispatch.p1()).toEqual([]);
  // 级别打开：下一轮补发恰好一条 P1，并记已发。
  enabled = true;
  await expect(
    redispatch.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' }),
  ).resolves.toBe(1);
  expect(redispatch.p1().map(([fields]) => fields)).toEqual([P1_FIELDS]);
  const inserts = sentInserts(redispatch.statements);
  expect(inserts).toHaveLength(1);
  expect(inserts[0]!.parameters).toEqual([APP, 'taobao', 'k-1', 'SITE_MISMATCH', at(NOW)]);

  // 没注入 logger：首发与补发都不记已发。
  const none = slotSetup([tbRow('3001')], true, false, { unsentRows: [key] }, { noLogger: true });
  await none.pipeline.process(taobaoOrder({ site_id: '3003' }), TB_CTX);
  await none.pipeline.redispatchDropAlerts({ app_id: APP, platform: 'taobao' });
  expect(sentInserts(none.statements)).toEqual([]);
  expect(none.p1()).toEqual([]);
});

// —— B1-08zzi（D10-3808，BR-CALC-19）：首次入库把命中时的推广位场景写进 orders.attr_pid_scene ——

/** orders INSERT 里某列的值；没有这一列为 undefined。 */
const insertedColumn = (statements: Statement[], column: string): unknown => {
  const insert = ordersInsert(statements);
  const columns = /\(([^)]*)\) values/.exec(insert?.sql ?? '')?.[1]?.split(', ') ?? [];
  const index = columns.indexOf(`"${column}"`);
  return index === -1 ? undefined : insert?.parameters[index];
};

it.each([{ scene: 'taolijin' }, { scene: 'share' }])(
  '[AC-B1-08zzi#u5] 淘宝首次入库、未归因（命中 $scene）：orders INSERT 仍带 attr_pid_scene = 命中行场景',
  async ({ scene }) => {
    // slotSetup 的绑定读口回空：淘宝按 relation_id 归因不到，未归因入库。
    const t = slotSetup([tbRow('3001', scene)]);
    await expect(t.pipeline.process(taobaoOrder(), TB_CTX)).resolves.toMatchObject({
      kind: 'inserted',
    });
    expect(insertedColumn(t.statements, 'user_id')).toBeNull();
    expect(insertedColumn(t.statements, 'attr_pid_scene')).toBe(scene);
  },
);

it('[AC-B1-08zzi#u6] 拼多多按推广位等值命中：orders INSERT 带命中行的 attr_pid_scene', async () => {
  const t = setup();
  await expect(t.pipeline.process(order(), ctx)).resolves.toMatchObject({ kind: 'inserted' });
  expect(insertedColumn(t.statements, 'attr_pid_scene')).toBe('self_buy');
});
