// B2-04zzu 源码旁单元测试（不连库）：settle 队列处理器的装配把按连接读取的配置口给到每个接收方——批次执行的
// 两个开关、入账前守卫的退件数开关、入账后核对的开关、账单生成的配置。只有事务之前读的账单日走连接池。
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
import { FixedClock } from '../../platform/index.ts';
import { createSettleWorkerHandler, type SettleWorkerHandlerRuntime } from './assemble.ts';
import type { SettlementWorkerPorts } from './ports.ts';

const APP = 'unit-app';
const BATCH = '01900000-0000-7000-8000-000000000001';
const ORDER = '019a0000-0000-7000-8000-000000000001';
const SELF = 'unit-self';

/** 一张京东待入账单，已全部退件；退件数开关关，所以守卫只告警、照常入账。 */
const ROWS: readonly (readonly [RegExp, Record<string, unknown>])[] = [
  [/pg_try_advisory_lock/u, { locked: true }],
  [
    /^select .* from "app"\."settle_batches"/u,
    {
      batch_id: BATCH,
      app_id: APP,
      bill_id: '2032-06',
      platform: 'jd',
      kind: 'main',
      status: 'CONFIRMED',
      settle_mode: 'IMMEDIATE',
      scheduled_at: null,
      paused_by_switch_at: null,
      settle_run_id: null,
      row_version: 1,
    },
  ],
  [
    /^select .* from "app"\."settle_batch_items" as "i"/u,
    {
      id: 'i-1',
      item_type: 'order',
      order_id: ORDER,
      user_id: null,
      role: null,
      beneficiary_credit_id: null,
      settle_seq: 1,
      platform: 'jd',
      sub_order_id: 'unit-sub-1',
    },
  ],
  [/^select count\(\*\)/u, { n: '0' }],
  [/max\("seq"\)/u, { seq: 1 }],
  [
    /^select .* from "app"\."orders"/u,
    {
      app_id: APP,
      order_id: ORDER,
      platform: 'jd',
      sub_order_id: 'unit-sub-1',
      attr_at: new Date('2032-06-20T02:00:00Z'),
      rebate_status: 'WAITING',
      platform_status: 'SETTLED',
      hold: false,
      rights_pending: false,
      quantity: 2,
      refunded_quantity: 2,
      settle_commission_fen: 1000n,
      commission_version: 1,
      row_version: 0,
    },
  ],
  [/^insert into "app"\."settle_jobs"/u, { id: 'job-1' }],
  [/^select \* from "app"\."settle_bills"/u, { platform_order_counts: null }],
];

function assembled() {
  const reads: string[] = [];
  const sent: string[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>({ sql }: { sql: string }): Promise<QueryResult<R>> {
          const row = ROWS.find(([pattern]) => pattern.test(sql))?.[1];
          return Promise.resolve({
            rows: row === undefined ? [] : [row as R],
            numAffectedRows: 1n,
          });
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
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const attribution = {
    reserveBp: 0,
    beneficiaries: [{ userId: SELF, role: 'self', ratioBp: 5000, initialStatus: 'active' }],
    forfeitedEvents: [],
  };
  const ports = {
    platforms: ['jd'],
    readAttribution: async () => attribution,
    readSnapshot: async () => attribution,
    readTljDeductFen: async () => 0n,
    appendBeneficiaryEvent: async () => undefined,
    readUnionAuthoritative: async () => new Set<string>(),
    snapshotStatus: async () => ({ state: 'complete', snapshotId: 's-1', waitingComparable: true }),
    registerDiff: async () => ({ inserted: true }),
    readOrderNets: () => Promise.reject(new Error('not reached')),
    ledger: () => ({
      openUserAccount: async () => undefined,
      lockBalances: async () => [{ user_id: SELF, account_id: 'unit-account' }],
      post: async () => ({ kind: 'posted', voucherId: 'unit-voucher' }),
    }),
    lockUsers: async () => new Set([SELF]),
    deletionStatus: () => ({ read: async () => new Map() }),
    realnameStatus: () => ({ read: async () => new Map() }),
    riskState: () => ({ read: async () => new Map([[SELF, 'normal']]) }),
    minors: () => ({ read: async () => new Set<string>() }),
    config: (handle: Kysely<DB>) => ({
      get: async (_app: string, key: string) => {
        const held = handle.isTransaction ? 'transaction' : 'connection';
        reads.push(`${handle === db ? 'pool' : held}:${key}`);
        return key.startsWith('credit.enabled.') ? true : undefined;
      },
    }),
  } as unknown as SettlementWorkerPorts;
  const handle = createSettleWorkerHandler(ports, {
    db,
    clock: new FixedClock('2032-07-24T10:00:00+08:00'),
    queue: {
      send: async (_queue: string, name: string) => {
        sent.push(name);
        return 'sent';
      },
    },
    crypto: {},
    events: { publish: async () => ({ eventId: 'e-1', duplicate: false }) },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  } as unknown as SettleWorkerHandlerRuntime);
  const deliver = (name: string, payload: Record<string, string>) =>
    handle({ id: 'unit-job', queue: 'settle', name, payload, attempt: 1 });
  return { deliver, reads, sent };
}

it('[AC-B2-04zzu-U#23] 批次执行：两个开关、退件数开关与核对开关都在执行者的连接或明细事务上读，连接池上一次不读', async () => {
  const a = assembled();
  await a.deliver('batch_execute', { app_id: APP, batch_id: BATCH });
  expect(a.reads).toEqual([
    'connection:settle.auto.enabled',
    'connection:credit.enabled.jd',
    'connection:settle.auto.enabled',
    'connection:credit.enabled.jd',
    'transaction:settle.auto.enabled',
    'transaction:credit.enabled.jd',
    'transaction:orders.jd.refunded_quantity_r9_enabled',
    'transaction:ledger.credit_postcheck.enabled',
  ]);
  expect(a.sent).toEqual(['credit_postcheck']);
});

it('[AC-B2-04zzu-U#24] 账单生成：连接池上只读事务之前的账单日，其余配置在生成事务上读', async () => {
  const a = assembled();
  await a.deliver('bill', { app_id: APP, platform: 'jd', accounting_date: '2032-07-24' });
  expect(a.reads).toEqual([
    'pool:settle.bill_day',
    'transaction:settle.batch.match_tolerance_fen',
    'transaction:settle.batch.max_orders',
    'transaction:credit.enabled.jd',
    'transaction:credit.enabled.jd',
  ]);
  expect(a.sent).toEqual(['settle_adjust']);
});
