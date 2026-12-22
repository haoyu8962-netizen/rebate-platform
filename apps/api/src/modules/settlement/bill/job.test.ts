// B2-04zzu 源码旁单元测试（不连库）：账单生成的配置读取。账单日在生成事务之前读；容差、批次上限与入账开关在
// 生成事务自己的连接上读，取到平台结算锁之后再读一次入账开关。拆批与金额由规则测试覆盖。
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
import { FixedClock } from '../../platform/index.ts';
import { createBillJob, type BillJobDependencies } from './job.ts';

const APP = 'unit-app';
const RUN = '2032-07-24T00:00:00+08:00';

/** 跑到读账单来源为止（以 STOP 中止生成事务）；steps 是配置读取与平台锁的先后。 */
async function configSteps(on: boolean): Promise<string[]> {
  const steps: string[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>({ sql }: { sql: string }): Promise<QueryResult<R>> {
          if (sql.includes('pg_advisory_xact_lock')) steps.push('gate');
          const row = sql.includes('from "app"."settle_bills"')
            ? { platform_order_counts: null }
            : { id: 'job-1', status: 'running' };
          return Promise.resolve({ rows: [row as R], numAffectedRows: 1n });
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
  const reader = (handle: string): BillJobDependencies['config'] => ({
    get: (_app, key) => {
      steps.push(`${handle}:${key}`);
      return Promise.resolve(null);
    },
  });
  const unused = () => Promise.reject(new Error('not reached'));
  const job = createBillJob({
    clock: new FixedClock('2032-07-24T00:40:00+08:00'),
    config: {
      ...reader('pool'),
      ...(on
        ? { on: (trx: Transaction<DB>) => reader(trx.isTransaction ? 'transaction' : 'other') }
        : {}),
    },
    readSource: () => Promise.reject(new Error('STOP')),
    readSnapshot: unused,
    readTljDeductFen: unused,
    snapshotStatus: () =>
      Promise.resolve({ state: 'complete', snapshotId: 's-1', waitingComparable: true }),
    registerDiff: unused,
    saveValidations: unused,
  });
  await expect(
    job.run(db, { appId: APP, platform: 'taobao', runAt: new Date(RUN) }),
  ).rejects.toThrow('STOP');
  return steps;
}

it('[AC-B2-04zzu-U#21] 生成事务里的配置都在该事务上读，次数与先后不变；只有账单日在事务之前读', async () => {
  expect(await configSteps(true)).toEqual([
    'pool:settle.bill_day',
    'transaction:settle.batch.match_tolerance_fen',
    'transaction:settle.batch.max_orders',
    'transaction:credit.enabled.taobao',
    'gate',
    'transaction:credit.enabled.taobao',
  ]);
});

it('[AC-B2-04zzu-U#22] 不给 on 时退回 get，键、次数与先后相同', async () => {
  const given = await configSteps(true);
  const absent = await configSteps(false);
  expect(absent).toEqual(given.map((step) => step.replace('transaction:', 'pool:')));
});
