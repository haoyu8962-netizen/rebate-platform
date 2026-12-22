import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { accountingDate } from '@couli/domain';
import { PostgresQueryCompiler, type Kysely, type KyselyPlugin } from 'kysely';
import { expect, vi } from 'vitest';
import {
  LedgerCreditPostcheckModule,
  createDailyCheckExecutor,
  type DailyCheckFiledDifference,
} from '../../../../apps/api/src/modules/ledger/index.ts';
import { PayoutModule } from '../../../../apps/api/src/modules/payout/index.ts';
import * as recon from '../../../../apps/api/src/modules/payout/jobs/recon-job.ts';
import type { JobHandler, JobPayload } from '../../../../apps/api/src/modules/platform/index.ts';
import type { Fixture } from '../../ledger/admin-recon-close/kit.ts';
import { QUEUE, r5Side } from '../../ledger/credit-postcheck/kit.ts';
import * as daily from '../../ledger/daily-check-schedule/kit.ts';
import { creditKey } from '../../settlement/credit/kit.ts';
import * as payout from '../review-overdue/kit.ts';

export const ADD = 'withdraw_hold.add';

export async function dailyPorts({ clock }: Fixture) {
  const root = daily.rootLogger();
  const options = await daily.capturedWorkerOptions(clock, root.logger);
  return {
    root,
    holds: options.holds(clock, root.logger),
    autoSettlement: options.autoSettlement(clock, root.logger),
  };
}

/** Reuse the same account and difference when the same day is delivered twice. */
export async function dailyCheck(f: Fixture) {
  const { db, clock, appId } = f;
  const { root, holds, autoSettlement } = await dailyPorts(f);
  const executor = createDailyCheckExecutor({ clock, logger: root.logger, holds, autoSettlement });
  const account = await daily.userAccount(db, clock, appId);
  const difference: DailyCheckFiledDifference = {
    file: '01_user-balances.sql',
    invariant: '01',
    scope: 'account',
    app_id: appId,
    account_id: account.accountId,
    detail: {
      check: 'balance_cache',
      sub_account: 'available',
      cache_present: true,
      cache_fen: '500',
      expected_cache_fen: '300',
      entries_sum_fen: '-300',
    },
  };
  return {
    ...root,
    run: () => executor.execute(db, { accountingDate: daily.DAY, differences: [difference] }),
  };
}

/** Capture the credit options during the same worker assembly as the daily check. */
async function creditModule(clock: Fixture['clock'], root: ReturnType<typeof daily.rootLogger>) {
  const spy = vi.spyOn(LedgerCreditPostcheckModule, 'forWorker');
  try {
    await daily.capturedWorkerOptions(clock, root.logger);
    expect(spy).toHaveBeenCalledTimes(1);
    return spy.mock.calls[0]![0];
  } finally {
    spy.mockRestore();
  }
}

export async function creditPostcheck(db: Kysely<DB>) {
  const { h, side, credit, skew } = await r5Side(db);
  const order = await h.order();
  skew(creditKey(order, 'self'), -1n);
  await credit(order);
  expect(side.sends).toHaveLength(1);
  const sent = side.sends[0]!;
  const root = daily.rootLogger();
  const options = await creditModule(h.clock, root);
  const queue = daily.fakeQueue();
  const context = await daily.workerContext(LedgerCreditPostcheckModule.forWorker(options), {
    db,
    clock: h.clock,
    logger: root.logger,
    queue,
  });
  try {
    const handlers = queue.registered.filter((entry) => entry.queue === QUEUE);
    expect(handlers).toHaveLength(1);
    await handlers[0]!.handler({
      id: randomUUID(),
      queue: sent.queue,
      name: sent.name,
      payload: JSON.parse(JSON.stringify(sent.payload)) as JobPayload,
      attempt: 1,
    });
    return { appId: h.appId, clock: h.clock, lines: root.lines() };
  } finally {
    await context.close();
  }
}

interface ReconWorker {
  holds: recon.PayoutReconJobOptions['holds'];
  handler: JobHandler;
  lines: ReturnType<typeof daily.rootLogger>['lines'];
}

/** The test channel has no bills by default. Supply an empty bill, keeping all worker ports. */
export async function withReconWorker<T>(f: Fixture, run: (worker: ReconWorker) => Promise<T>) {
  const { db, clock } = f;
  const root = daily.rootLogger();
  const options = await payout.capturedWorkerOptions(clock, root.logger);
  const queue = payout.fakeQueue();
  const original = recon.createPayoutReconJob;
  const bills = { alipay: { billDetails: async () => [] } };
  const spy = vi
    .spyOn(recon, 'createPayoutReconJob')
    .mockImplementation((deps) => original({ ...deps, bills }));
  let context: payout.NestContext | undefined;
  try {
    context = await payout.workerContext(PayoutModule.forWorker(options), {
      db,
      clock,
      logger: root.logger,
      queue,
      eventBus: payout.eventBus(clock).bus,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const handlers = queue.registered.filter((entry) => entry.queue === 'payout-recon');
    expect(handlers).toHaveLength(1);
    return await run({
      holds: spy.mock.calls[0]![0].holds,
      handler: handlers[0]!.handler,
      lines: root.lines,
    });
  } finally {
    spy.mockRestore();
    await context?.close();
  }
}

export async function payoutRecon(f: Fixture) {
  // The existing seed sets paid_at to CREATED_AT, well away from the day boundary.
  await payout.seed(f.db, f.appId, { status: 'PAID_API' });
  return withReconWorker(f, async ({ handler, lines }) => {
    await handler({
      id: randomUUID(),
      queue: 'payout-recon',
      name: 'recon',
      attempt: 1,
      payload: {
        app_id: f.appId,
        channel: 'alipay',
        bill_date: accountingDate(payout.CREATED_AT),
      },
    });
    return lines;
  });
}

/** Match both Kysely inserts and the system audit writer's parameterised raw SQL. */
export function auditFault() {
  const compiler = new PostgresQueryCompiler();
  let hits = 0;
  const plugin: KyselyPlugin = {
    transformQuery({ node, queryId }) {
      if (hits === 0 && (node.kind === 'RawNode' || node.kind === 'InsertQueryNode')) {
        const query = compiler.compileQuery(node, queryId);
        const insert = /insert\s+into\s+(?:"?app"?\.)?"?audit_logs\b/i;
        if (insert.test(query.sql) && query.parameters.includes(ADD)) {
          hits++;
          throw new Error('synthetic withdraw_hold.add audit failure');
        }
      }
      return node;
    },
    async transformResult({ result }) {
      return result;
    },
  };
  return { plugin, hits: () => hits };
}
