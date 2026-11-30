import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import {
  PostgresDriver,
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
  // SELECT * works on both schema versions. A missing flag fails the behavioral assertion.
  return conn
    .selectFrom('order_sync_drop_keys')
    .selectAll()
    .where('app_id', '=', appId)
    .orderBy('sub_order_id')
    .execute();
}

async function seedPending(
  appId: string,
  subOrderId: string,
  createdAt: Date,
  platform = 'taobao',
) {
  const columns = await sql<{ column_name: string }>`
    select column_name from information_schema.columns
    where table_schema = 'app' and table_name = 'order_sync_drop_keys'
      and column_name = 'alert_pending'
  `.execute(db);
  expect(columns.rows).toEqual([{ column_name: 'alert_pending' }]);
  const insert = sql`
    insert into app.order_sync_drop_keys
      (app_id, platform, sub_order_id, reason, created_at, alert_pending)
    values (${appId}, ${platform}, ${subOrderId}, ${REASON}, ${createdAt}, true)
  `;
  const inserted = await capture(() => insert.execute(db));
  expect(inserted).toMatchObject({ ok: true });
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

it('[AC-B1-08zzl#1] 丢弃键随事务记待发，提交后恰好一条 P1 并清标记', async () => {
  const h = await setup();
  const beforeCommitReturns = vi.fn();
  const result = await processWithCommitHooks(h, {
    afterCommit: async () => {
      beforeCommitReturns(await dropKeys(db, h.appId), h.alerts());
    },
  });
  expect(result).toEqual(DROPPED);
  expect(h.alerts()).toHaveLength(1);
  expect(beforeCommitReturns.mock.calls).toEqual([
    [
      [
        expect.objectContaining({
          sub_order_id: h.incoming.sub_order_id,
          reason: REASON,
          alert_pending: true,
        }),
      ],
      [],
    ],
  ]);
  expect(await snapshot(db, h.appId)).toMatchObject({
    keys: [],
    orders: [],
    dropKeys: [{ sub_order_id: h.incoming.sub_order_id, reason: REASON, alert_pending: false }],
    drops: [{ platform: 'taobao', day: '2026-10-16', reason: REASON, count: 1n }],
  });
});

it('[AC-B1-08zzl#2] 提交回执丢失后下轮拉单前补发，重拉同一单不重复发或计数', async () => {
  const h = await setup();
  const lostAck = new Error('synthetic failure after PostgreSQL commit');
  const result = await processWithCommitHooks(h, {
    afterCommit: async () => {
      throw lostAck;
    },
  });
  expect(result).toEqual({ ok: false, error: lostAck });
  expect(h.alerts()).toEqual([]);
  const keys = await dropKeys(db, h.appId);
  expect(keys).toMatchObject([
    { sub_order_id: h.incoming.sub_order_id, reason: REASON, alert_pending: true },
  ]);
  h.clock.set(keys[0]!.created_at);
  h.clock.advanceMs(DAY_MS);

  const alertsAtFetch = vi.fn();
  expect(await h.sync([h.incoming], () => alertsAtFetch(h.alerts().length))).toEqual(SYNCED);
  expect(alertsAtFetch.mock.calls).toEqual([[1]]);
  expect(await h.sync([h.incoming])).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(1);
  expect(await snapshot(db, h.appId)).toMatchObject({
    keys: [],
    orders: [],
    dropKeys: [{ sub_order_id: h.incoming.sub_order_id, reason: REASON, alert_pending: false }],
    drops: [{ reason: REASON, count: 1n }],
  });
});

it('[AC-B1-08zzl#3] 回滚撤销待发键和计数，事务内外均无 P1', async () => {
  const h = await setup();
  const fault = new Error('synthetic failure before PostgreSQL commit');
  const inside = vi.fn();
  const result = await processWithCommitHooks(h, {
    beforeCommit: async (trx) => {
      inside(await dropKeys(trx, h.appId), h.alerts());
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
  expect(inside.mock.calls).toEqual([
    [
      [
        expect.objectContaining({
          sub_order_id: h.incoming.sub_order_id,
          reason: REASON,
          alert_pending: true,
        }),
      ],
      [],
    ],
  ]);
});

it('[AC-B1-08zzl#4] 两轮并发补发跳过锁定键，每个丢弃键只发一次', async () => {
  const selected = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const pendingReads = new WeakSet<QueryId>();
  const compiler = new PostgresQueryCompiler();
  let firstRead = false;
  const h = await setup({
    transformQuery({ node, queryId }) {
      const { sql: query } = compiler.compileQuery(node, queryId);
      const readsDropKeys = /\bselect\b.+\border_sync_drop_keys\b/is.test(query);
      if (readsDropKeys && /\balert_pending\b/i.test(query)) {
        pendingReads.add(queryId);
      }
      return node;
    },
    async transformResult({ queryId, result }) {
      if (!firstRead && pendingReads.has(queryId) && result.rows.length > 0) {
        firstRead = true;
        selected.resolve(result.rows.length);
        await release.promise;
      }
      return result;
    },
  });
  await seedPending(h.appId, 'locked', at(OLD));
  await seedPending(h.appId, 'ready-a', at(OLD));
  await seedPending(h.appId, 'ready-b', at(OLD));

  const afterFirstCommit = vi.fn();
  const commit = PostgresDriver.prototype.commitTransaction;
  let observeCommit = false;
  const spy = vi
    .spyOn(PostgresDriver.prototype, 'commitTransaction')
    .mockImplementation(async function (this: PostgresDriver, connection) {
      await commit.call(this, connection);
      if (observeCommit) {
        observeCommit = false;
        afterFirstCommit(h.alerts().length, await dropKeys(db, h.appId));
      }
    });
  const rounds: ReturnType<typeof h.sync>[] = [];
  const concurrent = await capture(async () => {
    try {
      return await db.transaction().execute(async (trx) => {
        await trx
          .selectFrom('order_sync_drop_keys')
          .select('id')
          .where('app_id', '=', h.appId)
          .where('sub_order_id', '=', 'locked')
          .forUpdate()
          .executeTakeFirstOrThrow();
        const timeout = new AbortController();
        const deadline = delay(10_000, '同步未在持锁期间完成交错', { signal: timeout.signal });
        try {
          const first = h.sync();
          rounds.push(first);
          const claimCount = await Promise.race([selected.promise, first, deadline]);
          if (typeof claimCount !== 'number') return { firstBeforeClaim: claimCount };

          const second = h.sync();
          rounds.push(second);
          const secondWhilePaused = await Promise.race([second, deadline]);
          if (typeof secondWhilePaused === 'string') return { secondWhilePaused };
          const alertsWhilePaused = h.alerts().length;
          // SELECT 的结果钩子也会暂停尚未提交的只读事务。额外观察它释放锁的时刻。
          observeCommit = true;
          release.resolve();
          return {
            claimCount,
            secondWhilePaused,
            alertsWhilePaused,
            rounds: await Promise.race([Promise.all(rounds), deadline]),
          };
        } finally {
          timeout.abort();
        }
      });
    } finally {
      // 先释放夹具锁再等两轮收尾，阻塞实现也能报出断言失败。
      release.resolve();
      await Promise.all(rounds);
      spy.mockRestore();
    }
  });
  const afterConcurrent = [
    { sub_order_id: 'locked', alert_pending: true },
    { sub_order_id: 'ready-a', alert_pending: false },
    { sub_order_id: 'ready-b', alert_pending: false },
  ];
  expect(concurrent).toEqual({
    ok: true,
    value: {
      claimCount: expect.any(Number),
      secondWhilePaused: SYNCED,
      alertsWhilePaused: expect.any(Number),
      rounds: [SYNCED, SYNCED],
    },
  });
  if (concurrent.ok && typeof concurrent.value.claimCount === 'number') {
    expect(concurrent.value.alertsWhilePaused).toBe(2 - concurrent.value.claimCount);
  }
  expect(afterFirstCommit.mock.calls).toMatchObject([[2, afterConcurrent]]);
  expect(h.alerts()).toHaveLength(2);
  expect(await dropKeys(db, h.appId)).toMatchObject(afterConcurrent);

  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(3);
  expect(await dropKeys(db, h.appId)).toMatchObject([
    { sub_order_id: 'locked', alert_pending: false },
    { sub_order_id: 'ready-a', alert_pending: false },
    { sub_order_id: 'ready-b', alert_pending: false },
  ]);
});

it('[AC-B1-08zzl#5] 旧丢弃键使用待发默认值 false，空轮和重拉都不补发', async () => {
  const h = await setup();
  await db
    .insertInto('order_sync_drop_keys')
    .values({
      app_id: h.appId,
      platform: 'taobao',
      sub_order_id: h.incoming.sub_order_id,
      reason: REASON,
      created_at: at(OLD),
    })
    .execute();
  expect(await h.sync()).toEqual(SYNCED);
  expect(await h.sync([h.incoming])).toEqual(SYNCED);
  expect(h.alerts()).toEqual([]);
  expect(await dropKeys(db, h.appId)).toMatchObject([
    { sub_order_id: h.incoming.sub_order_id, reason: REASON, alert_pending: false },
  ]);
});

it('[AC-B1-08zzl#6] 宽限内不抢发，推进注入时钟后只补发本 App 本平台的键', async () => {
  const h = await setup();
  const otherApp = randomUUID();
  const subOrderId = h.incoming.sub_order_id;
  const oneMinuteOld = randomUUID();
  h.clock.set('2099-10-30T04:00:00.000Z');
  const seedClock = new FixedClock(h.clock.now());
  seedClock.advanceMs(-1_000);
  await seedPending(h.appId, subOrderId, seedClock.now());
  seedClock.advanceMs(-59_000);
  await seedPending(h.appId, oneMinuteOld, seedClock.now());
  await seedPending(h.appId, subOrderId, at(OLD), 'jd');
  await seedPending(otherApp, subOrderId, at(OLD));

  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toEqual([]);
  const recentKeys = [subOrderId, oneMinuteOld];
  expect(await dropKeys(db, h.appId)).toEqual(
    expect.arrayContaining(
      recentKeys.map((id) =>
        expect.objectContaining({ sub_order_id: id, platform: 'taobao', alert_pending: true }),
      ),
    ),
  );
  h.clock.advanceMs(DAY_MS);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(2);
  expect(await dropKeys(db, h.appId)).toEqual(
    expect.arrayContaining([
      ...recentKeys.map((id) =>
        expect.objectContaining({ sub_order_id: id, platform: 'taobao', alert_pending: false }),
      ),
      expect.objectContaining({ platform: 'jd', alert_pending: true }),
    ]),
  );
  expect(await dropKeys(db, otherApp)).toMatchObject([{ alert_pending: true }]);
  expect(await h.sync()).toEqual(SYNCED);
  expect(h.alerts()).toHaveLength(2);
});

it('[AC-B1-08zzl#7] 首发和补发均使用原有 P1 字段，日志不含订单号或归属参数', async () => {
  const h = await setup();
  expect(await h.process()).toEqual(DROPPED);
  const missed = randomUUID();
  await seedPending(h.appId, missed, at(OLD));
  expect(await h.sync()).toEqual(SYNCED);

  const fields = {
    alert: 'P1',
    platform: 'taobao',
    app_id: h.appId,
    reason: REASON,
    outcome: 'dropped',
  };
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

it('[AC-B1-08zzl#8] 其他丢弃原因照常判定和计数，待发标记保持 false', async () => {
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
  expect(saved.dropKeys).toMatchObject(cases.map(([reason]) => ({ reason, alert_pending: false })));
  expect(saved.drops).toMatchObject(cases.map(([reason]) => ({ reason, count: 1n })));
});
