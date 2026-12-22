// B2-04zzu 源码旁单元测试（不连库）：生产装配（app.module 的管理端与 worker 入口）给出的配置口，在事务里读
// config_items 时用的就是那个事务的连接。脚本化驱动每次借出一条新连接，记录每条语句所在的连接与同时借出的条数。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
  type Transaction,
} from 'kysely';
import { expect, it } from 'vitest';
import { AppModule, rebatePortFactory } from '../../app.module.ts';
import type { OrderUpdateChange } from '../orders/index.ts';
import {
  FixedClock,
  createRootLogger,
  loadConfig,
  type EventBus,
  type HandlerResult,
  type JobHandler,
} from '../platform/index.ts';
import {
  confirmBlacklistClawback,
  type BlacklistClawbackDeps,
} from './application/blacklist-clawback.ts';
import type { ClawbackOrder } from './clawback/index.ts';
import { ADMIN_BLACKLIST_CLAWBACK } from './http/admin/blacklist-clawback.controller.ts';
import { SettlementAdminModule, SettlementModule } from './settlement.module.ts';

const APP = 'unit-app';
const ORDER = '019a0000-0000-7000-8000-000000000001';
const DIFF = '019a0000-0000-7000-8000-0000000000e1';
const ATTR_AT = new Date('2032-06-20T02:00:00Z');
const JD_SWITCH = 'orders.jd.refunded_quantity_r9_enabled';
const clock = new FixedClock('2032-07-24T10:00:00+08:00');
const logger = createRootLogger(
  { level: 'silent', entry: 'worker', appEnv: 'test' },
  { write: () => undefined },
);
const events = {
  publish: () => Promise.resolve({ eventId: 'e-1', duplicate: false }),
} as unknown as EventBus;

/** 开关都存为 false，账单参数没有配置；配置语句的参数是 (app_id, key)。 */
function database() {
  const configReads: { readonly key: unknown; readonly connection: number }[] = [];
  const transactions: number[] = [];
  let opened = 0;
  let held = 0;
  let mostHeld = 0;
  const numbers = new WeakMap<DatabaseConnection, number>();
  const rowOf = (sql: string, key: unknown): Record<string, unknown> | undefined => {
    if (sql.includes('"config_items"')) {
      return String(key).startsWith('settle.') ? undefined : { value: false, version: 1 };
    }
    if (sql.includes('into "app"."settle_jobs"')) return { id: 'job-1' };
    if (sql.startsWith('select * from "app"."settle_bills"')) {
      return { platform_order_counts: null };
    }
    if (sql.includes('"recon_diffs"')) {
      return {
        id: DIFF,
        type: 'blacklist_after_credit',
        status: 'open',
        ref_type: 'order',
        ref_id: 'jd:1#BLACKLIST#channel',
      };
    }
    if (sql.includes('from "app"."orders"')) {
      return {
        app_id: APP,
        order_id: ORDER,
        attr_at: ATTR_AT,
        platform: 'jd',
        sub_order_id: '1',
        rebate_status: 'CREDITED',
        settle_commission_fen: 1000n,
        booked_base_fen: 1000n,
        booked_n_fen: 1000n,
        quantity: 3,
        refunded_quantity: 1,
        refunded_quantity_at_credit: 0,
        refunded_quantity_r9_baseline: null,
        commission_version: 1,
        row_version: 1,
      };
    }
    return undefined;
  };
  class CountingDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      const connection = ++opened;
      held += 1;
      mostHeld = Math.max(mostHeld, held);
      const created: DatabaseConnection = {
        executeQuery<R>(query: {
          sql: string;
          parameters: readonly unknown[];
        }): Promise<QueryResult<R>> {
          if (query.sql.includes('"config_items"')) {
            configReads.push({ key: query.parameters[1], connection });
          }
          const row = rowOf(query.sql, query.parameters[1]);
          return Promise.resolve({
            rows: row === undefined ? [] : [row as R],
            numAffectedRows: 1n,
          });
        },
        streamQuery() {
          throw new Error('not used');
        },
      };
      numbers.set(created, connection);
      return Promise.resolve(created);
    }
    override beginTransaction(...args: unknown[]): Promise<void> {
      transactions.push(numbers.get(args[0] as DatabaseConnection) ?? 0);
      return Promise.resolve();
    }
    override releaseConnection(): Promise<void> {
      held -= 1;
      return Promise.resolve();
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new CountingDriver(),
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, configReads, transactions, mostHeld: () => mostHeld };
}

interface FactoryProvider {
  readonly provide?: unknown;
  readonly useFactory?: (...args: unknown[]) => unknown;
}

/** 生产入口里 settlement 模块的一个提供者。 */
function provider(
  entry: 'admin' | 'worker',
  module: unknown,
  matches: (token: unknown) => boolean,
): NonNullable<FactoryProvider['useFactory']> {
  const app = AppModule.forEntry({
    entry,
    config: loadConfig({
      APP_ENV: 'test',
      ...(entry === 'admin' ? { ADMIN_IP_ALLOWLIST: '127.0.0.1' } : {}),
    }),
    clock,
    logger,
  });
  const found = (app.imports ?? [])
    .map((item) => item as { module?: unknown; providers?: FactoryProvider[] })
    .filter((item) => item.module === module)
    .flatMap((item) => item.providers ?? [])
    .find((item) => matches(item.provide));
  if (found?.useFactory === undefined) throw new Error('provider not found');
  return found.useFactory;
}

/** 管理端的黑名单确认依赖；幂等只剩「在自己的事务里跑处理函数」。 */
function adminClawback(db: Kysely<DB>): BlacklistClawbackDeps {
  const idempotency = {
    executeInTransaction: (
      _request: unknown,
      handler: (trx: Transaction<DB>) => Promise<HandlerResult>,
    ) => db.transaction().execute(handler),
  };
  const build = provider('admin', SettlementAdminModule, (t) => t === ADMIN_BLACKLIST_CLAWBACK);
  return build(clock, logger, db, idempotency, events, {}) as BlacklistClawbackDeps;
}

it('[AC-B2-04zzu-U#25] 管理端：黑名单确认的入口开关用确认事务的那条连接读，全程只借一条连接', async () => {
  const d = database();
  const answer = await confirmBlacklistClawback(
    adminClawback(d.db),
    { appId: APP, adminId: 'unit-admin', ip: null },
    DIFF,
    { body: {}, key: 'unit-key', traceId: 'unit-trace' },
  );
  expect(JSON.stringify(answer)).toContain('blacklist_clawback_disabled');
  expect(d.transactions).toEqual([1]);
  expect(d.configReads).toEqual([{ key: 'order.blacklist_clawback.enabled', connection: 1 }]);
  expect(d.mostHeld()).toBe(1);
});

it('[AC-B2-04zzu-U#26] 入账后扣回的生产装配：京东退件数开关用调用方事务的连接读', async () => {
  const d = database();
  // 管理端与 worker 用同一个装配函数；onUpdated 是 worker 同步的入口。
  const clawback = adminClawback(d.db).clawback as ClawbackOrder;
  const change: OrderUpdateChange = {
    app_id: APP,
    order_id: ORDER,
    attr_at: ATTR_AT,
    from_status: 'SETTLED',
    to_status: 'SETTLED',
    rule: null,
    received_at: null,
    est_before: 1000n,
    est_after: 1000n,
    settle_commission_fen: 1000n,
    attributed_now: false,
  };
  const result = await d.db
    .transaction()
    .execute((trx) =>
      clawback.onUpdated(trx, change, { event: 'PLATFORM_SETTLED', raw_status: 'unit' }),
    );
  expect(result).toMatchObject({ outcome: 'skipped' });
  expect(d.configReads).toEqual([{ key: JD_SWITCH, connection: 1 }]);
  expect(d.mostHeld()).toBe(1);
});

it('[AC-B2-04zzu-U#27] 返利判定的生产装配：未映射暂缓的开关用调用方事务的连接读', async () => {
  const d = database();
  const port = rebatePortFactory()({ db: d.db, clock, logger, events });
  await d.db
    .transaction()
    .execute((trx) =>
      port.onUnmappedStatus(
        trx,
        { app_id: APP, order_id: ORDER, attr_at: ATTR_AT, rebate_status: 'WAITING' },
        { event: null, raw_status: 'unit-unmapped' },
      ),
    );
  expect(d.configReads).toEqual([
    { key: 'order_sync.unmapped_status_hold.enabled', connection: 1 },
  ]);
  expect(d.mostHeld()).toBe(1);
});

it('[AC-B2-04zzu-U#28] worker：账单任务在生成事务里读的配置都用该事务的连接，任何时刻只借一条连接', async () => {
  const d = database();
  let handler: JobHandler | undefined;
  const queue = {
    register: (_queue: string, registered: JobHandler) => {
      handler = registered;
    },
    send: () => Promise.resolve('sent'),
  };
  const build = provider('worker', SettlementModule, (t) => String(t).includes('SETTLE_WORKER'));
  build(clock, logger, d.db, queue, {}, events);
  await handler!({
    id: 'unit-job',
    queue: 'settle',
    name: 'bill',
    payload: { app_id: APP, platform: 'taobao', accounting_date: '2032-07-24' },
    attempt: 1,
  });
  const inTransaction = d.configReads.filter((read) => read.key !== 'settle.bill_day');
  expect(inTransaction.map((read) => read.key)).toEqual([
    'settle.batch.match_tolerance_fen',
    'settle.batch.max_orders',
    'credit.enabled.taobao',
    'credit.enabled.taobao',
  ]);
  expect(new Set(inTransaction.map((read) => read.connection))).toEqual(
    new Set([d.transactions[0]]),
  );
  expect(d.mostHeld()).toBe(1);
});
