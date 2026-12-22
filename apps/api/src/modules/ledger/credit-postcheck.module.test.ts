// B2-05x implementer unit tests (no database): the hold port app.module hands to the post-credit
// check (BR-WDR-05 新增和解除都记审计) is the daily check's, bound per transaction: identity's users
// lock, the withdraw_holds insert and admin's system audit insert (system:ledger) all run on the
// transaction given to add, and a failing audit insert fails add. Kysely runs over a DummyDriver;
// a plugin attached to the transaction only records (or fails) its statements. The real
// PostgreSQL rows are covered by test/spec/payout/system-hold-audit.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type KyselyPlugin,
  type Transaction,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import { ledgerWithdrawHolds } from '../../app.module.ts';
import { FixedClock, createRootLogger, loadConfig, type RootLogger } from '../platform/index.ts';
import { LedgerCreditPostcheckModule } from './credit-postcheck.module.ts';
import { LedgerDailyCheckModule } from './daily-check.module.ts';

const APP = 'unit-app';
const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01';
const NOW = '2032-06-15T02:00:00.000Z';
const AUDIT_INSERT = /insert\s+into\s+(?:"?app"?\.)?"?audit_logs\b/i;

function capturedLogger(): { logger: RootLogger; lines: () => Record<string, unknown>[] } {
  const raw: string[] = [];
  const logger = createRootLogger(
    { level: 'trace', entry: 'worker', appEnv: 'test' },
    { write: (line: string) => void raw.push(line) },
  );
  return { logger, lines: () => raw.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

/** Runs `run` in a transaction whose own plugin records its statements (and fails `fail`). */
async function onTransaction<T>(
  run: (trx: Transaction<DB>) => Promise<T>,
  fail?: RegExp,
): Promise<{ queries: CompiledQuery[]; result: Promise<T> }> {
  const queries: CompiledQuery[] = [];
  const compiler = new PostgresQueryCompiler();
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      const query = compiler.compileQuery(node, queryId);
      queries.push(query);
      if (fail?.test(query.sql) === true) throw new Error('synthetic audit failure');
      return node;
    },
    transformResult: ({ result }) => Promise.resolve(result),
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const result = db.withPlugin(plugin).transaction().execute(run);
  await result.catch(() => undefined);
  await db.destroy();
  return { queries, result };
}

const input = {
  appId: APP,
  userId: USER,
  reason: 'ledger_mismatch' as const,
  sourceRef: 'recon_diff:0199a3b4-5c6d-7e8f-9a0b-d1d1d1d1d1d1',
  createdBy: 'system',
  holdUntil: null,
};

it('[AC-B2-05x#wiring] worker 入口：入账后复核与日终校验拿到同一个按事务绑定的暂缓端口 ledgerWithdrawHolds', async () => {
  const { AppModule } = await import('../../app.module.ts');
  const credit = vi
    .spyOn(LedgerCreditPostcheckModule, 'forWorker')
    .mockReturnValue({ module: LedgerCreditPostcheckModule });
  const daily = vi
    .spyOn(LedgerDailyCheckModule, 'forWorker')
    .mockReturnValue({ module: LedgerDailyCheckModule });
  try {
    AppModule.forEntry({
      entry: 'worker',
      config: loadConfig({ APP_ENV: 'test' }),
      clock: new FixedClock(NOW),
      logger: capturedLogger().logger,
    });
    expect(credit).toHaveBeenCalledTimes(1);
    expect(daily).toHaveBeenCalledTimes(1);
    expect(credit.mock.calls[0]![0].holds).toBe(ledgerWithdrawHolds);
    expect(daily.mock.calls[0]![0].holds).toBe(ledgerWithdrawHolds);
  } finally {
    credit.mockRestore();
    daily.mockRestore();
  }
});

it('[AC-B2-05x#1] 入账后复核的暂缓端口：锁 users、插 withdraw_holds、插 audit_logs（system:ledger）都在传入的事务上，created_by 仍为 system', async () => {
  const { logger, lines } = capturedLogger();
  const holds = ledgerWithdrawHolds(new FixedClock(NOW), logger);
  const { queries, result } = await onTransaction((trx) => holds.add(trx, input));
  const { id } = await result;
  expect(queries.map((query) => query.sql.trim().split(/\s+/).slice(0, 3).join(' '))).toStrictEqual(
    ['select "id" from', 'insert into "app"."withdraw_holds"', 'insert into app.audit_logs'],
  );
  expect(queries[1]!.parameters).toContain('system');
  const audit = queries[2]!;
  expect(audit.sql).toMatch(AUDIT_INSERT);
  expect(audit.sql).toMatch(/values \(\$1, null, \$2, \$3,/);
  expect(audit.parameters.slice(0, 4)).toStrictEqual([
    APP,
    'system:ledger',
    'withdraw_hold.add',
    id,
  ]);
  expect(JSON.parse(audit.parameters[5] as string)).toStrictEqual({
    user_id: USER,
    reason: 'ledger_mismatch',
    source_ref: input.sourceRef,
    hold_until: null,
  });
  const logged = lines().filter((line) => line['msg'] === 'withdraw_hold_system_audit');
  expect(logged.map((line) => [line['actor'], line['target'], line['user_id']])).toStrictEqual([
    ['system', id, undefined],
  ]);
});

it('[AC-B2-05x#2] 入账后复核的暂缓端口：audit_logs 插入失败时 add 抛错，不打 withdraw_hold_system_audit', async () => {
  const { logger, lines } = capturedLogger();
  const holds = ledgerWithdrawHolds(new FixedClock(NOW), logger);
  const { queries, result } = await onTransaction((trx) => holds.add(trx, input), AUDIT_INSERT);
  await expect(result).rejects.toThrow('synthetic audit failure');
  expect(queries.filter((query) => AUDIT_INSERT.test(query.sql))).toHaveLength(1);
  expect(lines().filter((line) => line['msg'] === 'withdraw_hold_system_audit')).toEqual([]);
});
