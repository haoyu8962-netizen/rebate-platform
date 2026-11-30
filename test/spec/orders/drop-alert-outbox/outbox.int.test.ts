import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import {
  PostgresQueryCompiler,
  sql,
  type Kysely,
  type KyselyPlugin,
  type QueryId,
  type Transaction,
} from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createOrderPipeline } from '../../../../apps/api/src/modules/orders/application/pipeline-port.ts';
import type { OrderSyncWindow } from '../../../../apps/api/src/modules/orders/application/sync-ports.ts';
import { createSyncCursorStore } from '../../../../apps/api/src/modules/orders/infra/sync-cursors.ts';
import { handleOrderSyncWindow } from '../../../../apps/api/src/modules/orders/jobs/order-sync.ts';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/index.ts';
import {
  createUnionOrderReaders,
  type UnionOrder,
} from '../../../../apps/api/src/modules/union/index.ts';
import { win } from '../../union/taobao-orders/kit.ts';
import { at, capture, order, snapshot, statusMap } from '../attribution/kit.ts';
import { ADZONE, FULL_PID, SITE } from '../taobao-slot-match/adapter-kit.ts';
import { account, built, pid } from '../wiring/db-kit.ts';

const REASON = 'SITE_MISMATCH';
const DROPPED = { ok: true, value: { kind: 'dropped', reason: REASON } };
const SYNCED = { ok: true, value: undefined };
const DAY_MS = 86_400_000;
const OLD = '2026-10-28T00:00:00.000Z';

let database: TestDatabase | undefined;
let db: Kysely<DB>;
beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);
afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 30_000);

async function setup(plugin?: KyselyPlugin) {
  const table = await sql<{ present: boolean }>`
    select to_regclass('app.order_drop_alert_sent') is not null as present
  `.execute(db);
  expect(table.rows).toEqual([{ present: true }]);

  const acc = await account(db, { platform: 'taobao', status: 'active' });
  await pid(db, acc, { pid: FULL_PID, site_id: SITE });
  const window: OrderSyncWindow = {
    app_id: acc.app_id,
    union_account_id: acc.id,
    platform: 'taobao',
    query_kind: 'increment',
    scene: '-',
    window_start: win.from,
    window_end: win.to,
  };
  const ctx = { ...window, requestId: randomUUID() };
  const incoming = {
    ...order({ platform: 'taobao', promotion_slot: ADZONE, site_id: '3003' }),
    sub_order_id: randomUUID(),
  };
  const clock = new FixedClock('2026-10-30T04:00:00.000Z');
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const pipelineDb = plugin ? db.withPlugin(plugin) : db.withSchema('app');
  const pipeline = await built(() =>
    createOrderPipeline({
      db: pipelineDb,
      clock,
      ...createUnionOrderReaders(db),
      statusMaps: statusMap,
      bindings: { findByRelation: async () => [] },
      users: { findByAttrCode: async () => null },
      rebate: { onImported: async () => undefined },
      logger,
    }),
  );
  const alerts = () =>
    [...logger.error.mock.calls, ...logger.warn.mock.calls, ...logger.info.mock.calls].filter(
      ([fields]) => fields?.alert === 'P1',
    );
  const cursors = createSyncCursorStore(db, clock);
  function sync(orders: readonly UnionOrder[] = [], onFetch: () => void = () => {}) {
    return capture(() =>
      handleOrderSyncWindow(
        { id: randomUUID(), queue: 'order-sync', name: 'window', attempt: 1, payload: window },
        {
          access: {
            listEnabledAccounts: async () => [],
            siteAuthAvailable: async () => true,
            offlineCircuitOpen: async () => false,
            queryableAccount: async () => acc.id,
          },
          cursors,
          registry: {
            get: () => ({
              listOrders: async () => {
                onFetch();
                return { items: orders, nextCursor: null };
              },
            }),
          },
          pipeline,
          logger,
        },
      ),
    );
  }
  return {
    appId: acc.app_id,
    clock,
    pipelineDb,
    incoming,
    alerts,
    errorCalls: logger.error.mock.calls,
    sync,
    process: (input: UnionOrder = incoming) => capture(() => pipeline.process(input, ctx)),
  };
}

function dropKeys(conn: Kysely<DB>, appId: string) {
  return conn
    .selectFrom('order_sync_drop_keys')
    .selectAll()
    .where('app_id', '=', appId)
    .orderBy('sub_order_id')
    .execute();
}

function alertKey(appId: string, subOrderId: string, platform = 'taobao') {
  return { app_id: appId, platform, sub_order_id: subOrderId, reason: REASON };
}

async function sentKeys(conn: Kysely<DB>, appId: string) {
  const result = await sql<ReturnType<typeof alertKey>>`
    select app_id, platform, sub_order_id, reason from app.order_drop_alert_sent
    where app_id = ${appId}
    order by platform, sub_order_id, reason
  `.execute(conn);
  return result.rows;
}

async function seedDropKey(
  appId: string,
  subOrderId: string,
  createdAt: Date,
  platform = 'taobao',
) {
  await db
    .insertInto('order_sync_drop_keys')
    .values({ ...alertKey(appId, subOrderId, platform), created_at: createdAt })
    .execute();
}

async function processWithCommitHooks(
  h: Awaited<ReturnType<typeof setup>>,
  hooks: {
    beforeCommit?: (trx: Transaction<DB>) => Promise<void>;
    afterCommit?: () => Promise<void>;
  },
) {
  const transaction = h.pipelineDb.transaction.bind(h.pipelineDb);
  const spy = vi.spyOn(h.pipelineDb, 'transaction').mockImplementation(() => {
    const builder = transaction();
    const execute = builder.execute.bind(builder);
    return Object.assign(builder, {
      async execute<T>(work: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
        const committed = await execute(async (trx) => {
          const result = await work(trx);
          await hooks.beforeCommit?.(trx);
          return result;
        });
        await hooks.afterCommit?.();
        return committed;
      },
    });
  });
  try {
    return await h.process();
  } finally {
    spy.mockRestore();
  }
}

it('[AC-B1-08zzl#1] 丢弃键随事务落库，提交后恰好一条 P1 并插已发记录', async () => {
  const h = await setup();
  const key = alertKey(h.appId, h.incoming.sub_order_id);
  const beforeCommitReturns = vi.fn();
  const result = await processWithCommitHooks(h, {
    afterCommit: async () => {
      beforeCommitReturns(await dropKeys(db, h.appId), await sentKeys(db, h.appId), h.alerts());
    },
  });
  expect(result).toEqual(DROPPED);
  expect(h.alerts()).toHaveLength(1);
  expect(beforeCommitReturns.mock.calls).toEqual([[[expect.objectContaining(key)], [], []]]);
  expect(await sentKeys(db, h.appId)).toEqual([key]);
  expect(await snapshot(db, h.appId)).toMatchObject({
    keys: [],
    orders: [],
    dropKeys: [key],
    drops: [{ platform: 'taobao', day: '2026-10-16', reason: REASON, count: 1n }],
  });
});

it('[AC-B1-08zzl#2] 提交回执丢失后下轮拉单前补发，重拉同一单不重复发或计数', async () => {
  const h = await setup();
  const key = alertKey(h.appId, h.incoming.sub_order_id);
  const lostAck = new Error('synthetic failure after PostgreSQL commit');
  const result = await processWithCommitHooks(h, {
    afterCommit: async () => {
      throw lostAck;
    },
  });
  expect(result).toEqual({ ok: false, error: lostAck });
  expect(h.alerts()).toEqual([]);
  const keys = await dropKeys(db, h.appId);
  expect(keys).toMatchObject([key]);
  expect(await sentKeys(db, h.appId)).toEqual([]);
  h.clock.set(keys[0]!.created_at);
  h.clock.advanceMs(DAY_MS);

  const alertsAtFetch = vi.fn();
  expect(await h.sync([h.incoming], () => alertsAtFetch(h.alerts().length))).toEqual(SYNCED);
  expect(alertsAtFetch.mock.calls).toEqual([[1]]);
  expect(await sentKeys(db, h.appId)).toEqual([key]);
  expect(await h.sync([h.incoming])).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(1);
  expect(await sentKeys(db, h.appId)).toEqual([key]);
  expect(await snapshot(db, h.appId)).toMatchObject({
    keys: [],
    orders: [],
    dropKeys: [key],
    drops: [{ reason: REASON, count: 1n }],
  });
});

it('[AC-B1-08zzl#3] 回滚撤销待发键和计数，事务内外均无 P1', async () => {
  const h = await setup();
  const key = alertKey(h.appId, h.incoming.sub_order_id);
  const fault = new Error('synthetic failure before PostgreSQL commit');
  const inside = vi.fn();
  const result = await processWithCommitHooks(h, {
    beforeCommit: async (trx) => {
      inside(await dropKeys(trx, h.appId), await sentKeys(trx, h.appId), h.alerts());
      throw fault;
    },
  });
  expect(result).toEqual({ ok: false, error: fault });
  expect(await snapshot(db, h.appId)).toMatchObject({
    keys: [],
    orders: [],
    dropKeys: [],
    drops: [],
  });
  expect(h.alerts()).toEqual([]);
  expect(await sentKeys(db, h.appId)).toEqual([]);
  expect(inside.mock.calls).toEqual([[[expect.objectContaining(key)], [], []]]);
});

it('[AC-B1-08zzl#4] 两轮并发补发无行锁认领，每个丢弃键 1–2 条 P1、已发记录只有一行', async () => {
  const selected = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const dropKeyReads = new WeakSet<QueryId>();
  const compiler = new PostgresQueryCompiler();
  const subOrderIds = ['ready-a', 'ready-b'];
  const batchSizes: number[] = [];
  const writes: { subOrderIds: string[]; alerts: number }[] = [];
  let countAlerts = () => 0;
  let recordedAlerts = 0;
  const h = await setup({
    transformQuery({ node, queryId }) {
      const { sql: query, parameters } = compiler.compileQuery(node, queryId);
      if (/^\s*(select|with)\b.*\border_sync_drop_keys\b/is.test(query)) {
        dropKeyReads.add(queryId);
      }
      if (/\binsert\s+into\s+(?:"?app"?\.)?"?order_drop_alert_sent\b/i.test(query)) {
        // 日志没有订单号，按紧随告警的已发记录写入识别丢弃键。
        const total = countAlerts();
        writes.push({
          subOrderIds: subOrderIds.filter((id) => parameters.includes(id)),
          alerts: total - recordedAlerts,
        });
        recordedAlerts = total;
      }
      return node;
    },
    async transformResult({ queryId, result }) {
      if (dropKeyReads.has(queryId)) {
        batchSizes.push(result.rows.length);
        if (batchSizes.length === 1 && result.rows.length > 0) {
          selected.resolve();
          await release.promise;
        }
      }
      return result;
    },
  });
  countAlerts = () => h.alerts().length;
  for (const subOrderId of subOrderIds) {
    await seedDropKey(h.appId, subOrderId, at(OLD));
  }
  const expectedSent = subOrderIds.map((id) => alertKey(h.appId, id));
  const timeout = new AbortController();
  const deadline = delay(10_000, '两轮同步未完成交错', { signal: timeout.signal });
  const rounds: ReturnType<typeof h.sync>[] = [];
  try {
    const first = h.sync();
    rounds.push(first);
    expect(await Promise.race([selected.promise, first, deadline])).toBeUndefined();
    expect(h.alerts()).toEqual([]);

    const second = h.sync();
    rounds.push(second);
    expect(await Promise.race([second, deadline])).toEqual(SYNCED);
    expect(batchSizes.slice(0, 2)).toEqual([subOrderIds.length, subOrderIds.length]);
    expect(h.alerts()).toHaveLength(subOrderIds.length);
    expect(await sentKeys(db, h.appId)).toEqual(expectedSent);

    release.resolve();
    expect(await Promise.race([first, deadline])).toEqual(SYNCED);
  } finally {
    release.resolve();
    timeout.abort();
    await Promise.all(rounds);
  }

  for (const write of writes) {
    expect(write.subOrderIds).toHaveLength(1);
    expect(write.alerts).toBe(1);
  }
  const alertsAfterOverlap = h.alerts().length;
  expect(alertsAfterOverlap).toBe(recordedAlerts);
  for (const id of subOrderIds) {
    const alertsForKey = writes.filter((write) => write.subOrderIds.includes(id)).length;
    expect(alertsForKey, id).toBeGreaterThanOrEqual(1);
    expect(alertsForKey, id).toBeLessThanOrEqual(2);
  }
  expect(await sentKeys(db, h.appId)).toEqual(expectedSent);
  expect(await dropKeys(db, h.appId)).toMatchObject(expectedSent);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(alertsAfterOverlap);
  expect(await sentKeys(db, h.appId)).toEqual(expectedSent);
});

it('[AC-B1-08zzl#5] 存量丢弃键已有已发记录，空轮和重拉都不补发', async () => {
  const h = await setup();
  const key = alertKey(h.appId, h.incoming.sub_order_id);
  await seedDropKey(h.appId, key.sub_order_id, at(OLD));
  // 模拟迁移为存量 SITE_MISMATCH 键补插的已发记录。
  await sql`
    insert into app.order_drop_alert_sent (app_id, platform, sub_order_id, reason)
    values (${key.app_id}, ${key.platform}, ${key.sub_order_id}, ${key.reason})
  `.execute(db);

  expect(await h.sync()).toEqual(SYNCED);
  expect(await h.sync([h.incoming])).toEqual(SYNCED);
  expect(h.alerts()).toEqual([]);
  expect(await sentKeys(db, h.appId)).toEqual([key]);
  expect(await dropKeys(db, h.appId)).toMatchObject([key]);
});

it('[AC-B1-08zzl#6] 宽限内不抢发，推进注入时钟后只补发本 App 本平台的键', async () => {
  const h = await setup();
  const otherApp = randomUUID();
  const subOrderId = h.incoming.sub_order_id;
  const oneMinuteOld = randomUUID();
  h.clock.set('2099-10-30T04:00:00.000Z');
  const seedClock = new FixedClock(h.clock.now());
  seedClock.advanceMs(-1_000);
  await seedDropKey(h.appId, subOrderId, seedClock.now());
  seedClock.advanceMs(-59_000);
  await seedDropKey(h.appId, oneMinuteOld, seedClock.now());
  await seedDropKey(h.appId, subOrderId, at(OLD), 'jd');
  await seedDropKey(otherApp, subOrderId, at(OLD));

  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toEqual([]);
  expect(await sentKeys(db, h.appId)).toEqual([]);
  expect(await sentKeys(db, otherApp)).toEqual([]);

  h.clock.advanceMs(DAY_MS);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(2);
  const sent = await sentKeys(db, h.appId);
  expect(sent).toHaveLength(2);
  expect(sent).toEqual(
    expect.arrayContaining([alertKey(h.appId, subOrderId), alertKey(h.appId, oneMinuteOld)]),
  );
  expect(await sentKeys(db, otherApp)).toEqual([]);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(2);
});

it('[AC-B1-08zzl#7] 首发和补发均使用原有 P1 字段，日志不含订单号或归属参数', async () => {
  const h = await setup();
  const fields = {
    alert: 'P1',
    platform: 'taobao',
    app_id: h.appId,
    reason: REASON,
    outcome: 'dropped',
  };
  expect(await h.process()).toEqual(DROPPED);
  expect(h.alerts()).toEqual([[fields, expect.any(String)]]);
  const missed = randomUUID();
  await seedDropKey(h.appId, missed, at(OLD));
  expect(await h.sync()).toEqual(SYNCED);

  const calls = h.alerts();
  expect(calls.map(([entry]) => entry)).toEqual([fields, fields]);
  for (const call of calls) {
    expect(h.errorCalls).toContain(call);
    expect(call).toEqual([fields, expect.any(String)]);
    for (const secret of [h.incoming.sub_order_id, h.incoming.order_id, missed, 'abcd1234']) {
      expect(call[1]).not.toContain(secret);
    }
  }
});

it('[AC-B1-08zzl#8] 其他丢弃原因照常判定和计数，不产生已发记录', async () => {
  const h = await setup();
  const ours = { ...h.incoming, site_id: SITE, deposit_paid_at: null };
  const cases = [
    ['PID_NOT_OURS', { ...ours, promotion_slot: null }],
    ['NO_PAY_TIME', { ...ours, paid_at: null }],
    ['BEFORE_SYNC_START', { ...ours, paid_at: at('2026-09-30T00:00:00.000Z') }],
  ] as const;
  for (const [reason, input] of cases) {
    const dropped = { ok: true, value: { kind: 'dropped', reason } };
    expect(await h.process(input)).toEqual(dropped);
    expect(await h.process(input)).toEqual(dropped);
  }
  expect(h.alerts()).toEqual([]);
  const saved = await snapshot(db, h.appId);
  expect(saved.keys).toEqual([]);
  expect(saved.orders).toEqual([]);
  expect(saved.dropKeys).toMatchObject(cases.map(([reason]) => ({ reason })));
  expect(saved.drops).toMatchObject(cases.map(([reason]) => ({ reason, count: 1n })));
  expect(await sentKeys(db, h.appId)).toEqual([]);

  h.clock.set(saved.dropKeys.at(-1)!.created_at);
  h.clock.advanceMs(DAY_MS);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toEqual([]);
  expect(await sentKeys(db, h.appId)).toEqual([]);
});
