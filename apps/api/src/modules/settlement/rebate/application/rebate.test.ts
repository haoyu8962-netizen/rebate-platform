// B2-04zj 源码旁单元测试：维权吸收截止时间只取决定 orders.settle_commission_fen 的记录（BR-FUND-09）。
// 不连库：脚本化驱动按表回预设行，order_rights 的 UPDATE 在内存里按 updated_at < 截止时间生效。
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
import { expect, it } from 'vitest';
import type { OrderUpdateChange } from '../../../orders/index.ts';
import { FixedClock } from '../../../platform/index.ts';
import { createJdRemainingZeroGuard, createRebatePort, type RebateDependencies } from './rebate.ts';

const NOW = '2026-10-22T03:00:00.000Z';
const clock = new FixedClock(NOW);
const APP = 'unit-app';
const ORDER = '019a0000-0000-7000-8000-000000000001';
const ATTR_AT = new Date('2026-10-01T00:00:00.000Z');
const at = (minute: number) => new Date(Date.UTC(2026, 9, 21, 8, minute));

interface SettlementRow {
  readonly source: 'API' | 'STATEMENT';
  readonly created_at: Date;
}

interface Rights {
  readonly updated_at: Date;
  answered_at: Date | null;
}

function database(
  records: readonly SettlementRow[],
  rights: Rights,
  log: string[] = [],
  rebateStatus = 'WAITING',
  patch: Record<string, unknown> = {},
) {
  const order = {
    app_id: APP,
    order_id: ORDER,
    attr_at: ATTR_AT,
    platform: 'taobao',
    rebate_status: rebateStatus,
    platform_status: 'SETTLED',
    rights_pending: false,
    commission_version: 1,
    ...patch,
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          const { sql, parameters } = compiled;
          log.push(sql);
          if (sql.startsWith('update "app"."order_rights"')) {
            const before = parameters.at(-1) as Date;
            const answers = rights.answered_at === null && rights.updated_at < before;
            if (answers) rights.answered_at = parameters[0] as Date;
            return Promise.resolve({ rows: [], numAffectedRows: answers ? 1n : 0n });
          }
          if (sql.includes('from "app"."order_settlements"')) {
            return Promise.resolve({ rows: records as unknown as R[] });
          }
          if (sql.includes('from "app"."orders"')) {
            return Promise.resolve({ rows: [order as R] });
          }
          if (sql.startsWith('update "app"."orders"')) {
            return Promise.resolve({ rows: [], numAffectedRows: 1n });
          }
          return Promise.resolve({ rows: [] });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

const deps: RebateDependencies = {
  clock,
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  events: { publish: () => Promise.resolve() } as unknown as RebateDependencies['events'],
  config: { get: () => Promise.resolve(null) },
  estimates: {
    bases: () => Promise.resolve({ before: 900n, after: 900n }),
    refresh: () => Promise.resolve(),
  },
  audit: { append: () => Promise.resolve() },
};

/** A settled order's sync that carried this amount; only the rights records can move. */
const change = (settleCommissionFen: bigint): OrderUpdateChange => ({
  app_id: APP,
  order_id: ORDER,
  attr_at: ATTR_AT,
  from_status: 'SETTLED',
  to_status: 'SETTLED',
  rule: null,
  received_at: at(0),
  est_before: 1000n,
  est_after: 1000n,
  settle_commission_fen: settleCommissionFen,
  attributed_now: false,
});

async function sync(records: readonly SettlementRow[], rights: Rights, fen: bigint): Promise<void> {
  const db = database(records, rights);
  const port = createRebatePort(deps);
  await db.transaction().execute((trx) =>
    port.onUpdated(trx, change(fen), {
      event: null,
      raw_status: 'SETTLED',
    } as unknown as Parameters<typeof port.onUpdated>[2]),
  );
}

it('[AC-B2-04zj#U16] seq1 API 1000、seq2 STATEMENT 900、后到维权 100、再来 API 900：新 API 不决定列值，扣款不被标 answered', async () => {
  const rights: Rights = { updated_at: at(3), answered_at: null };
  const records: SettlementRow[] = [
    { source: 'API', created_at: at(4) },
    { source: 'STATEMENT', created_at: at(2) },
    { source: 'API', created_at: at(1) },
  ];
  await sync(records, rights, 900n);
  expect(rights.answered_at).toBeNull();
});

it('[AC-B2-04zj#U17] 维权早于最新 STATEMENT：照常被吸收，answered_at 取 Clock', async () => {
  const rights: Rights = { updated_at: at(1), answered_at: null };
  const records: SettlementRow[] = [
    { source: 'API', created_at: at(4) },
    { source: 'STATEMENT', created_at: at(2) },
  ];
  await sync(records, rights, 900n);
  expect(rights.answered_at).toEqual(clock.now());
});

it('[AC-B2-04zj#U18] 没有 STATEMENT：最新 API 决定列值，它之前收到的维权被吸收', async () => {
  const rights: Rights = { updated_at: at(3), answered_at: null };
  const records: SettlementRow[] = [
    { source: 'API', created_at: at(4) },
    { source: 'API', created_at: at(2) },
  ];
  await sync(records, rights, 900n);
  expect(rights.answered_at).toEqual(clock.now());
});

/** B1-18i: a settled WAITING order whose version orders moved on the subsidy alone. */
async function subsidyOnlySync(estimates: RebateDependencies['estimates'], log: string[]) {
  const db = database([], { updated_at: at(3), answered_at: null }, log);
  const events: string[] = [];
  const port = createRebatePort({
    ...deps,
    estimates,
    events: {
      publish: (_trx: unknown, event: { name: string }) => {
        events.push(event.name);
        return Promise.resolve();
      },
    } as unknown as RebateDependencies['events'],
  });
  await db
    .transaction()
    .execute((trx) =>
      port.onUpdated(
        trx,
        { ...change(1000n), est_before: 1000n, commission_moved: true, subsidy_only: true },
        { event: 'PLATFORM_SETTLED', raw_status: 'SETTLED' } as unknown as Parameters<
          typeof port.onUpdated
        >[2],
      ),
    );
  return { port, events };
}

it('[AC-B1-18i#U4] 仅补贴变化的版本：只调 refreshSubsidy，不按 N 重算、不改返利状态、不发事件', async () => {
  const calls: string[] = [];
  const log: string[] = [];
  const estimates: RebateDependencies['estimates'] = {
    bases: () => Promise.resolve({ before: 1000n, after: 1000n }),
    refresh: () => {
      calls.push('refresh');
      return Promise.resolve();
    },
    recordedSubsidy: () => Promise.resolve(200n),
    refreshSubsidy: () => {
      calls.push('refreshSubsidy');
      return Promise.resolve();
    },
  };
  const { events } = await subsidyOnlySync(estimates, log);
  expect(calls).toEqual(['refreshSubsidy']);
  expect(events).toEqual([]);
  expect(log.filter((sql) => sql.startsWith('update "app"."orders"'))).toEqual([]);
  expect(log.filter((sql) => sql.includes('order_status_history'))).toEqual([]);
});

it('[AC-B1-18i#U5] recordedSubsidy：估值端口缺 recordedSubsidy 或 refreshSubsidy 任一个都回 undefined（不因补贴推版本）', async () => {
  const db = database([], { updated_at: at(3), answered_at: null });
  const without = createRebatePort(deps);
  const half = createRebatePort({
    ...deps,
    estimates: { ...deps.estimates, recordedSubsidy: () => Promise.resolve(200n) },
  });
  const full = createRebatePort({
    ...deps,
    estimates: {
      ...deps.estimates,
      recordedSubsidy: () => Promise.resolve(200n),
      refreshSubsidy: () => Promise.resolve(),
    },
  });
  const ref = { appId: APP, orderId: ORDER, attrAt: ATTR_AT };
  await db.transaction().execute(async (trx) => {
    expect(await without.recordedSubsidy?.(trx, ref)).toBeUndefined();
    expect(await half.recordedSubsidy?.(trx, ref)).toBeUndefined();
    expect(await full.recordedSubsidy?.(trx, ref)).toBe(200n);
  });
});

/** B1-18k (D10-1272): a terminal order's sync; moved / subsidyOnly say what orders did to the version. */
async function terminalSync(
  status: 'VOID' | 'CLAWED_BACK',
  moved: { readonly commission_moved?: true; readonly subsidy_only?: true },
) {
  const log: string[] = [];
  const calls: string[] = [];
  const events: string[] = [];
  const db = database([], { updated_at: at(3), answered_at: null }, log, status);
  const port = createRebatePort({
    ...deps,
    estimates: {
      bases: () => Promise.resolve({ before: 1000n, after: 800n }),
      refresh: (_trx, _ref, value) => {
        calls.push(value === undefined ? 'refresh' : 'refresh(value)');
        return Promise.resolve();
      },
      recordedSubsidy: () => Promise.resolve(200n),
      refreshSubsidy: () => {
        calls.push('refreshSubsidy');
        return Promise.resolve();
      },
    },
    events: {
      publish: (_trx: unknown, event: { name: string }) => {
        events.push(event.name);
        return Promise.resolve();
      },
    } as unknown as RebateDependencies['events'],
  });
  const input: OrderUpdateChange = {
    ...change(800n),
    est_before: 1000n,
    est_after: 800n,
    ...moved,
  };
  const source = { event: null, raw_status: 'SETTLED' } as unknown as Parameters<
    typeof port.onUpdated
  >[2];
  await db.transaction().execute((trx) => port.onUpdated(trx, input, source));
  const statusWrites = log.filter(
    (sql) => sql.startsWith('update "app"."orders"') || sql.includes('order_status_history'),
  );
  return { calls, events, statusWrites };
}

for (const status of ['VOID', 'CLAWED_BACK'] as const) {
  it(`[AC-B1-18k#U1] ${status} 且 N 变化推了版本：只按新 N 调 refresh，不改返利状态、不写历史、不发事件`, async () => {
    const r = await terminalSync(status, { commission_moved: true });
    expect(r.calls).toEqual(['refresh']);
    expect(r.statusWrites).toEqual([]);
    expect(r.events).toEqual([]);
  });

  it(`[AC-B1-18k#U2] ${status} 且仅补贴变化推了版本：只调 refreshSubsidy，不按 N 重算、不改返利状态`, async () => {
    const r = await terminalSync(status, { commission_moved: true, subsidy_only: true });
    expect(r.calls).toEqual(['refreshSubsidy']);
    expect(r.statusWrites).toEqual([]);
    expect(r.events).toEqual([]);
  });

  it(`[AC-B1-18k#U3] ${status} 且版本未推进：无计划，不调任何估值写入`, async () => {
    const r = await terminalSync(status, {});
    expect(r.calls).toEqual([]);
    expect(r.statusWrites).toEqual([]);
    expect(r.events).toEqual([]);
  });
}

// B2-04zzu：返利判定里的配置一律在调用方事务上读；键、次数与判定结果不变。
const PERIOD_BASIS = 'settle.period_basis';
const JD_SWITCH = 'orders.jd.refunded_quantity_r9_enabled';
const UNMAPPED_SWITCH = 'order_sync.unmapped_status_hold.enabled';
const RECEIVED = {
  platform_status: 'RECEIVED',
  user_id: 'unit-user',
  locked: false,
  hold: false,
  received_at: at(0),
  received_synced_at: null,
  settle_period: null,
  settle_commission_fen: null,
  row_version: 1,
} as const;
const JD_EMPTY = { ...RECEIVED, platform: 'jd', quantity: 2, refunded_quantity: 2 } as const;

function transactionReads(values: Readonly<Record<string, unknown>>, configOn = true) {
  const reads: string[] = [];
  const reader = (handle: string) => ({
    get: (_app: string, key: string) => {
      reads.push(`${handle}:${key}`);
      return Promise.resolve(values[key]);
    },
  });
  const warnings: Record<string, unknown>[] = [];
  const events: string[] = [];
  const own: RebateDependencies = {
    ...deps,
    logger: {
      ...deps.logger,
      warn: (fields: unknown) => {
        warnings.push(fields as Record<string, unknown>);
      },
    } as RebateDependencies['logger'],
    events: {
      publish: (_trx: unknown, event: { name: string }) => {
        events.push(event.name);
        return Promise.resolve();
      },
    } as unknown as RebateDependencies['events'],
    config: reader('pool'),
    ...(configOn ? { configOn: (trx) => reader(trx.isTransaction ? 'transaction' : 'other') } : {}),
  };
  return { own, reads, warnings, events };
}

/** 改返利状态的那条 UPDATE；没有写就是空。 */
const statusWrites = (log: readonly string[]) =>
  log.filter((sql) => sql.startsWith('update "app"."orders"') && sql.includes('"rebate_status" ='));

async function importOne(patch: Record<string, unknown>, t: ReturnType<typeof transactionReads>) {
  const log: string[] = [];
  const db = database([], { updated_at: at(3), answered_at: null }, log, 'UNATTRIBUTED', patch);
  const port = createRebatePort(t.own);
  await db.transaction().execute((trx) =>
    port.onImported(trx, {
      app_id: APP,
      order_id: ORDER,
      attr_at: ATTR_AT,
    } as unknown as Parameters<typeof port.onImported>[1]),
  );
  return log;
}

it('[AC-B2-04zzu-U#11] 首次入库已收货：结算周期取法在调用方事务上读一次；未配置进 WAITING，不支持的取值停在 ESTIMATED', async () => {
  for (const [basis, received] of [
    [undefined, true],
    ['unit-unsupported', false],
  ] as const) {
    const t = transactionReads({ [`${PERIOD_BASIS}.taobao`]: basis });
    const log = await importOne(RECEIVED, t);
    expect(t.reads).toEqual([`transaction:${PERIOD_BASIS}.taobao`]);
    const writes = statusWrites(log);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.includes('"settle_period"')).toBe(received);
  }
});

it('[AC-B2-04zzu-U#12] 京东剩余数量为 0：首次入库与同步更新都在调用方事务上读退件数开关一次；开则作废', async () => {
  const imported = transactionReads({ [JD_SWITCH]: true });
  await importOne(JD_EMPTY, imported);
  expect(imported.reads).toEqual([`transaction:${JD_SWITCH}`]);
  expect(imported.events).toContain('order.invalidated');

  const updated = transactionReads({ [JD_SWITCH]: true });
  const port = createRebatePort(updated.own);
  const db = database([], { updated_at: at(3), answered_at: null }, [], 'WAITING', JD_EMPTY);
  await db.transaction().execute((trx) =>
    port.onUpdated(trx, { ...change(0n), settle_commission_fen: null }, {
      event: null,
      raw_status: 'RECEIVED',
    } as unknown as Parameters<typeof port.onUpdated>[2]),
  );
  expect(updated.reads).toEqual([`transaction:${JD_SWITCH}`]);
  expect(updated.events).toContain('order.invalidated');
});

it('[AC-B2-04zzu-U#13] 未映射状态暂缓的开关在调用方事务上读一次；关则只告警、不写', async () => {
  const t = transactionReads({ [UNMAPPED_SWITCH]: false });
  const log: string[] = [];
  const db = database([], { updated_at: at(3), answered_at: null }, log, 'WAITING', RECEIVED);
  const port = createRebatePort(t.own);
  await db
    .transaction()
    .execute((trx) =>
      port.onUnmappedStatus(
        trx,
        { app_id: APP, order_id: ORDER, attr_at: ATTR_AT, rebate_status: 'WAITING' },
        { event: null, raw_status: 'unit-unmapped' },
      ),
    );
  expect(t.reads).toEqual([`transaction:${UNMAPPED_SWITCH}`]);
  expect(t.warnings).toMatchObject([{ outcome: 'hold_disabled' }]);
  expect(log).toEqual([]);
});

it('[AC-B2-04zzu-U#14] 入账前守卫的退件数开关在入账事务上读一次：开则作废，关则告警并照常入账', async () => {
  for (const enabled of [true, false]) {
    const t = transactionReads({ [JD_SWITCH]: enabled });
    const db = database([], { updated_at: at(3), answered_at: null }, [], 'WAITING', JD_EMPTY);
    const guard = createJdRemainingZeroGuard(t.own);
    const voided = await db
      .transaction()
      .execute((trx) => guard(trx, { appId: APP, orderId: ORDER, attrAt: ATTR_AT }));
    expect(voided).toBe(enabled);
    expect(t.reads).toEqual([`transaction:${JD_SWITCH}`]);
    expect(t.events).toEqual(enabled ? ['order.invalidated'] : []);
    expect(t.warnings).toHaveLength(enabled ? 0 : 1);
  }
});

it('[AC-B2-04zzu-U#15] 不给 configOn 时退回 config，键与次数相同', async () => {
  const t = transactionReads({ [JD_SWITCH]: false }, false);
  await importOne(JD_EMPTY, t);
  expect(t.reads).toEqual([`pool:${JD_SWITCH}`, `pool:${PERIOD_BASIS}.jd`]);
});
