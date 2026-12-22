// 单元测试（不连库）：settle.auto.enabled 没有存储值时取开关登记表的默认值（on）；一次执行的会计日只在快照检查
// 之前取一次，与逐单循环共用；开关在执行者持有的连接 / 明细事务上读。Kysely 跑在脚本化驱动上，不模拟 PG。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { expect, it } from 'vitest';
import { FixedClock } from '../../../platform/index.ts';
import {
  autoSwitchValue,
  createBatchExecutor,
  type BatchExecutorDependencies,
} from './executor.ts';
import { switchOn } from './rules.ts';

it('[AC-B2-04p-UNIT#4] settle.auto.enabled 未配置（undefined / null）按登记表默认 on；显式 off 仍为 off', () => {
  expect(switchOn(autoSwitchValue(undefined))).toBe(true);
  expect(switchOn(autoSwitchValue(null))).toBe(true);
  expect(switchOn(autoSwitchValue(true))).toBe(true);
  expect(switchOn(autoSwitchValue('on'))).toBe(true);
  expect(switchOn(autoSwitchValue(false))).toBe(false);
  expect(switchOn(autoSwitchValue('off'))).toBe(false);
});

it('[AC-B2-04p-UNIT#5] credit.enabled.<platform> 不走默认：未配置即 off（BR-CALC-03）', () => {
  expect(switchOn(undefined)).toBe(false);
  expect(switchOn(null)).toBe(false);
});

const APP = 'unit-app';
const BATCH = '01900000-0000-7000-8000-000000000001';
const AUTO = 'settle.auto.enabled';
const CREDIT = 'credit.enabled.taobao';
const BEFORE_MIDNIGHT = '2032-07-24T23:59:59+08:00';
const AFTER_MIDNIGHT = '2032-07-25T00:01:00+08:00';

type SnapshotState = 'complete' | 'pending' | 'timed_out';
type Status = 'CONFIRMED' | 'EXECUTING';
type Handle = 'pool' | 'connection' | 'transaction';

/**
 * 一批两单的一次投递。midnightAt：时钟在哪一步走到新一天——check 是快照检查进行中，cas 是批次 CAS 等行锁时；
 * nextDay 是新一天要等的那份快照（D = 07-24）的状态。
 */
function delivery(options: {
  readonly status: Status;
  readonly midnightAt?: 'check' | 'cas';
  readonly nextDay?: SnapshotState;
  readonly configOn?: false;
}) {
  const clock = new FixedClock(BEFORE_MIDNIGHT);
  const batch = { status: options.status as string, row_version: 1 };
  const checkedDays: string[] = [];
  const credits: string[] = [];
  const reads: [Handle, string][] = [];
  const affected = <R>(): QueryResult<R> => ({ rows: [], numAffectedRows: 1n });
  const connection: DatabaseConnection = {
    executeQuery<R>({ sql: text, parameters }: CompiledQuery): Promise<QueryResult<R>> {
      const rows = (out: unknown[]) => Promise.resolve({ rows: out as R[] });
      if (text.includes('pg_try_advisory_lock')) return rows([{ locked: true }]);
      if (text.includes('advisory')) return rows([]);
      if (/^select .* from "app"\."settle_batches"/.test(text)) {
        return rows([
          {
            ...batch,
            batch_id: BATCH,
            app_id: APP,
            bill_id: '2032-06',
            platform: 'taobao',
            kind: 'main',
            settle_mode: 'IMMEDIATE',
            scheduled_at: null,
            paused_by_switch_at: null,
            settle_run_id: null,
          },
        ]);
      }
      if (/^update "app"\."settle_batches" set "status"/.test(text)) {
        if (options.midnightAt === 'cas') clock.set(AFTER_MIDNIGHT);
        batch.status = String(parameters[0]);
        batch.row_version += 1;
        return Promise.resolve(affected<R>());
      }
      if (/^select .* from "app"\."settle_batch_items" as "i"/.test(text)) {
        return rows(
          ['a', 'b'].map((sub) => ({
            id: `i-${sub}`,
            item_type: 'order',
            order_id: `o-${sub}`,
            user_id: null,
            role: null,
            beneficiary_credit_id: null,
            settle_seq: 1,
            platform: 'taobao',
            sub_order_id: sub,
          })),
        );
      }
      if (text.startsWith('select count(*)')) return rows([{ n: '0' }]);
      if (text.startsWith('update')) return Promise.resolve(affected<R>());
      return Promise.reject(new Error(`unscripted statement: ${text}`));
    },
    async *streamQuery() {
      throw new Error('not used');
    },
  };
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve(connection);
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const readerOf = (handle: Handle): BatchExecutorDependencies['config'] => ({
    get: async (_app, key) => {
      reads.push([handle, key]);
      return true;
    },
  });
  const executor = createBatchExecutor({
    db,
    clock,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    config: readerOf('pool'),
    ...(options.configOn === false
      ? {}
      : {
          configOn: (on) =>
            readerOf(on === db ? 'pool' : on.isTransaction ? 'transaction' : 'connection'),
        }),
    snapshotStatus: async (_on, { accountingDate }) => {
      checkedDays.push(accountingDate);
      if (options.midnightAt === 'check') clock.set(AFTER_MIDNIGHT);
      return {
        state: accountingDate === '2032-07-23' ? 'complete' : (options.nextDay ?? 'pending'),
      } as Awaited<ReturnType<BatchExecutorDependencies['snapshotStatus']>>;
    },
    creditOrder: {
      credit: async (_trx, input) => {
        credits.push(input.orderId);
        return { outcome: 'credited' } as Awaited<
          ReturnType<BatchExecutorDependencies['creditOrder']['credit']>
        >;
      },
    },
    creditBeneficiary: { execute: () => Promise.reject(new Error('not used')) },
    events: { publish: async () => ({ eventId: 'e-1', duplicate: false }) },
  });
  const run = async () => (await executor.run({ appId: APP, batchId: BATCH })).outcome;
  return { run, batch, checkedDays, credits, reads };
}

/** 停在 EXECUTING：一条明细都没开始，检查过的是 D = 07-23，再是新一天要等的 D = 07-24。 */
async function expectStopped(status: Status, midnightAt: 'check' | 'cas') {
  const d = delivery({ status, midnightAt });
  expect(await d.run()).toBe('day_rollover');
  expect(d.batch.status).toBe('EXECUTING');
  expect(d.credits).toEqual([]);
  expect(d.checkedDays).toEqual(['2032-07-23', '2032-07-24']);
}

it('[AC-B2-04zzu-U#1] 开始执行：快照检查之后、第一条明细之前跨日，新一天的快照没完成 → 一条不入，停在 EXECUTING', async () => {
  expect.hasAssertions();
  await expectStopped('CONFIRMED', 'cas');
});

it('[AC-B2-04zzu-U#2] 接管续跑：同样的跨日 → 一条不入，停在 EXECUTING', async () => {
  expect.hasAssertions();
  await expectStopped('EXECUTING', 'cas');
});

it('[AC-B2-04zzu-U#3] 会计日取自快照检查之前：检查进行中跨日，开始执行与接管都在第一条明细之前停下', async () => {
  expect.hasAssertions();
  await expectStopped('CONFIRMED', 'check');
  await expectStopped('EXECUTING', 'check');
});

it('[AC-B2-04zzu-U#4] 跨日但新一天的快照已完成或已超时：开始执行与接管都照常做完，新一天只检查一次', async () => {
  for (const status of ['CONFIRMED', 'EXECUTING'] as const) {
    for (const nextDay of ['complete', 'timed_out'] as const) {
      const d = delivery({ status, midnightAt: 'cas', nextDay });
      expect(await d.run()).toBe('done');
      expect(d.credits).toEqual(['o-a', 'o-b']);
      expect(d.checkedDays).toEqual(['2032-07-23', '2032-07-24']);
    }
  }
});

it('[AC-B2-04zzu-U#5] 没有跨日：只检查一次快照，逐单循环不再检查', async () => {
  const d = delivery({ status: 'CONFIRMED' });
  expect(await d.run()).toBe('done');
  expect(d.checkedDays).toEqual(['2032-07-23']);
});

it('[AC-B2-04zzu-U#6] 开关都在执行者持有的连接上读：开始前与每条明细前用那条连接，取到平台锁后用明细事务；次数与先后不变', async () => {
  const d = delivery({ status: 'CONFIRMED' });
  expect(await d.run()).toBe('done');
  const pair = (handle: Handle) => [
    [handle, AUTO],
    [handle, CREDIT],
  ];
  expect(d.reads).toEqual([
    ...pair('connection'),
    ...pair('connection'),
    ...pair('transaction'),
    ...pair('connection'),
    ...pair('transaction'),
  ]);
});

it('[AC-B2-04zzu-U#7] 不给 configOn 时退回 config，读的键、次数与先后相同', async () => {
  const given = delivery({ status: 'EXECUTING' });
  const absent = delivery({ status: 'EXECUTING', configOn: false });
  expect(await given.run()).toBe('done');
  expect(await absent.run()).toBe('done');
  expect(absent.reads.map(([, key]) => key)).toEqual(given.reads.map(([, key]) => key));
  expect(new Set(absent.reads.map(([handle]) => handle))).toEqual(new Set(['pool']));
});
