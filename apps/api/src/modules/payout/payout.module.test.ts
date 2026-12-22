// B2-05x implementer unit tests (no database): payout's system withdraw holds (BR-WDR-05 新增和解除
// 都记审计). Kysely runs over a DummyDriver (nothing is sent anywhere); a plugin attached to the
// transaction only records (or fails) its statements, so a statement it sees went through that
// transaction. The real PostgreSQL rows are covered by test/spec/payout/system-hold-audit.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
import { withdrawHoldSystemAudit } from '../../app.module.ts';
import { FixedClock, createRootLogger, loadConfig, type RootLogger } from '../platform/index.ts';
import {
  PayoutModule,
  systemWithdrawHolds,
  type WithdrawHoldSystemAuditPort,
} from './payout.module.ts';

const APP = 'unit-app';
const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01';
const HOLD = '0199a3b4-5c6d-7e8f-9a0b-0a0b0c0d0e0f';
const NOW = '2032-06-15T02:00:00.000Z';
const AUDIT_INSERT = /insert\s+into\s+(?:"?app"?\.)?"?audit_logs\b/i;

function dummyDb(): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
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
  const db = dummyDb();
  const result = db.withPlugin(plugin).transaction().execute(run);
  await result.catch(() => undefined);
  await db.destroy();
  return { queries, result };
}

function capturedLogger(): { logger: RootLogger; lines: () => Record<string, unknown>[] } {
  const raw: string[] = [];
  const logger = createRootLogger(
    { level: 'trace', entry: 'worker', appEnv: 'test' },
    { write: (line: string) => void raw.push(line) },
  );
  return { logger, lines: () => raw.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

const addInput = {
  appId: APP,
  userId: USER,
  reason: 'recon_diff' as const,
  sourceRef: `recon_diff:${HOLD}`,
  createdBy: 'system:payout-recon',
  holdUntil: null,
};

it('[AC-B2-05x#1] 系统新增暂缓：审计经传入的事务写，操作者为装配给定的 system:payout，动作、target、after 与端口所给一致；created_by 不变', async () => {
  const clock = new FixedClock(NOW);
  const calls: { trx: Transaction<DB>; input: unknown }[] = [];
  const audit: WithdrawHoldSystemAuditPort = {
    appendAction: (trx, input) => {
      calls.push({ trx, input });
      return Promise.resolve();
    },
  };
  const { logger } = capturedLogger();
  let seen: Transaction<DB> | undefined;
  const { queries, result } = await onTransaction((trx) => {
    seen = trx;
    return systemWithdrawHolds({
      clock,
      lockUsersForUpdate: () => Promise.resolve(new Set([USER])),
      actor: 'system:payout',
      audit,
      logger,
    }).add(trx, addInput);
  });
  const { id } = await result;
  expect(calls).toHaveLength(1);
  expect(calls[0]!.trx).toBe(seen);
  expect(calls[0]!.input).toStrictEqual({
    appId: APP,
    actor: 'system:payout',
    action: 'withdraw_hold.add',
    target: id,
    before: null,
    after: {
      user_id: USER,
      reason: 'recon_diff',
      source_ref: `recon_diff:${HOLD}`,
      hold_until: null,
    },
  });
  const insert = queries.find((query) => /insert into "app"."withdraw_holds"/.test(query.sql));
  expect(insert?.parameters).toContain('system:payout-recon');
});

it('[AC-B2-05x#2] 系统新增暂缓：审计写失败时 add 抛出原错误，不打 withdraw_hold_system_audit', async () => {
  const failure = new Error('audit down');
  const { logger, lines } = capturedLogger();
  const { result } = await onTransaction((trx) =>
    systemWithdrawHolds({
      clock: new FixedClock(NOW),
      lockUsersForUpdate: () => Promise.resolve(new Set([USER])),
      actor: 'system:payout',
      audit: { appendAction: () => Promise.reject(failure) },
      logger,
    }).add(trx, addInput),
  );
  await expect(result).rejects.toBe(failure);
  expect(lines().filter((line) => line['msg'] === 'withdraw_hold_system_audit')).toEqual([]);
});

it('[AC-B2-05x#1] withdraw_hold_system_audit 日志行保留，每次新增恰一行，只含 app_id、actor、action、target，不含用户标识', async () => {
  const { logger, lines } = capturedLogger();
  logger.info({}, 'baseline');
  const { result } = await onTransaction((trx) =>
    systemWithdrawHolds({
      clock: new FixedClock(NOW),
      lockUsersForUpdate: () => Promise.resolve(new Set([USER])),
      actor: 'system:payout',
      audit: { appendAction: () => Promise.resolve() },
      logger,
    }).add(trx, { ...addInput, sourceRef: null }),
  );
  const { id } = await result;
  const [baseline, ...rest] = lines();
  const logged = rest.filter((line) => line['msg'] === 'withdraw_hold_system_audit');
  expect(logged).toHaveLength(1);
  const fields = Object.fromEntries(
    Object.entries(logged[0]!).filter(([key]) => !(key in baseline!)),
  );
  expect(fields).toStrictEqual({
    app_id: APP,
    actor: 'system:payout-recon',
    action: 'withdraw_hold.add',
    target: id,
  });
  expect(JSON.stringify(logged[0])).not.toContain(USER);
});

it('[AC-B2-05x#1] admin 系统审计写入器经 app.module 装配：在传入的事务上插入 audit_logs（admin_id 为空，system_actor 为给定值）；插入失败则抛错', async () => {
  const port = withdrawHoldSystemAudit(new FixedClock(NOW));
  const input = {
    appId: APP,
    actor: 'system:payout' as const,
    action: 'withdraw_hold.add' as const,
    target: HOLD,
    before: null,
    after: { user_id: USER, reason: 'recon_diff', source_ref: null, hold_until: null },
  };
  const ok = await onTransaction((trx) => port.appendAction(trx, input));
  await expect(ok.result).resolves.toBeUndefined();
  expect(ok.queries).toHaveLength(1);
  expect(ok.queries[0]!.sql).toMatch(AUDIT_INSERT);
  expect(ok.queries[0]!.sql).toMatch(/values \(\$1, null, \$2, \$3,/);
  expect(ok.queries[0]!.parameters.slice(0, 4)).toStrictEqual([
    APP,
    'system:payout',
    'withdraw_hold.add',
    HOLD,
  ]);
  const failed = await onTransaction((trx) => port.appendAction(trx, input), AUDIT_INSERT);
  await expect(failed.result).rejects.toThrow('synthetic audit failure');
});

it('[AC-B2-05x#wiring] app.module 给 PayoutModule.forWorker 的 holdAudit 就是 admin 系统审计端口；打款对账的暂缓端口按事务绑定、操作者 system:payout，不再只打日志', async () => {
  const { AppModule } = await import('../../app.module.ts');
  const forWorker = vi.spyOn(PayoutModule, 'forWorker').mockReturnValue({ module: PayoutModule });
  try {
    AppModule.forEntry({
      entry: 'worker',
      config: loadConfig({ APP_ENV: 'test' }),
      clock: new FixedClock(NOW),
      logger: capturedLogger().logger,
    });
    expect(forWorker).toHaveBeenCalledTimes(1);
    expect(forWorker.mock.calls[0]![0].holdAudit).toBe(withdrawHoldSystemAudit);
  } finally {
    forWorker.mockRestore();
  }
  const source = readFileSync(
    fileURLToPath(new URL('./payout.module.ts', import.meta.url)),
    'utf8',
  );
  const recon = source.slice(source.indexOf('createPayoutReconJob({'));
  expect(recon).toMatch(
    /^createPayoutReconJob\(\{[\s\S]*?holds: systemWithdrawHolds\(\{[\s\S]*?actor: 'system:payout',\s*audit: options\.holdAudit\(clock\),/,
  );
  // The only createWithdrawHolds of the module is the per-transaction one in systemWithdrawHolds.
  expect(source.match(/\bcreateWithdrawHolds\(/g)).toHaveLength(1);
});
