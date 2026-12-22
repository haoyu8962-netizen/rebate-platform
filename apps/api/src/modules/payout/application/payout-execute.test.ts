// Unit tests of which withdrawal rows EXECUTE locks (BR-WDR-12). Kysely runs on a scripted driver;
// the real PostgreSQL locks are covered by the rule tests in test/spec/payout/recovery-and-review.
import type { DB } from '@couli/db';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import type { NewPayoutBatchItem } from '../infra/payout-batches-store.ts';
import { createPayoutExecute, type PayoutExecuteOptions } from './payout-execute.ts';

const APP = 'unit-app';
const NOW = new Date('2026-11-02T02:00:00.000Z');

/** `statuses`: the status of each withdrawal; `later`: what the unlocked read after the locks sees. */
function setup(statuses: Record<string, string>, later: Record<string, string> = {}) {
  const steps: string[] = [];
  const updated: string[] = [];
  let locked = false;
  const rowOf = (id: string, status: string) => ({
    id,
    user_id: `user-${id}`,
    status,
    net_fen: 100n,
    payout_channel: 'alipay',
    batch_id: 'old-batch',
    blocked_reason: null,
  });
  const answer = (text: string, params: readonly unknown[]): QueryResult<unknown> => {
    const ids = Object.keys(statuses).filter((id) => params.includes(id));
    if (text.startsWith('update "app"."withdrawals"')) {
      updated.push(...ids);
      return { rows: [{ execute_seq: 1 }], numAffectedRows: 1n };
    }
    if (text.includes('from "app"."withdrawals"')) {
      if (text.includes('for update')) {
        locked = true;
        const wanted = ids.filter(
          (id) => !text.includes('"status" = ') || params.includes(statuses[id]),
        );
        steps.push(`lock:${wanted.join(',')}`);
        return { rows: wanted.map((id) => rowOf(id, statuses[id]!)) };
      }
      steps.push(`read:${ids.join(',')}`);
      return {
        rows: ids.map((id) => rowOf(id, (locked ? later[id] : undefined) ?? statuses[id]!)),
      };
    }
    if (text.includes('from "app"."withdraw_holds"')) return { rows: [] };
    if (text.includes('pg_advisory_xact_lock')) return { rows: [] };
    throw new Error(`unscripted statement: ${text}`);
  };
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      return answer(compiled.sql, compiled.parameters) as QueryResult<R>;
    },
    async *streamQuery() {
      throw new Error('not used');
    },
  };
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => undefined,
    commitTransaction: async () => undefined,
    rollbackTransaction: async () => undefined,
    releaseConnection: async () => undefined,
    destroy: async () => undefined,
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const items: NewPayoutBatchItem[] = [];
  const send = vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'job');
  const service = createPayoutExecute({
    config: { configValue: async () => null },
    risk: { read: async () => new Map() },
    appeal: { read: async () => null },
    ledger: {
      lockBalances: async () => {
        steps.push('balances');
        return [];
      },
    },
    queue: { send },
    eventBus: { publish: async () => undefined },
    logger: { warn: () => undefined },
    batches: {
      insertBatch: async () => undefined,
      insertItems: async (_trx: unknown, rows: readonly NewPayoutBatchItem[]) => {
        items.push(...rows);
      },
    },
    attempts: { hasTransfer: async () => false },
    watermark: {
      latest: async () => ({ availableFen: 1_000_000n, measuredAt: NOW }),
      forecast: async () => 0n,
      committed: async () => ({ payingNetFen: 0n, paidSinceNetFen: 0n }),
    },
  } as unknown as PayoutExecuteOptions);
  return {
    steps,
    updated,
    items,
    send,
    run: (members: string[]) =>
      db
        .transaction()
        .execute((trx) =>
          service.executeBatch(trx, { appId: APP, members, executorId: 'admin-1', now: NOW }),
        ),
  };
}

it('[AC-B2-06k-U#16] 只锁仍为已审核的行，其余不加锁读出后答 not_approved，已审核的照常进入打款中', async () => {
  const f = setup({ ready: 'APPROVED', paying: 'PAYING', paid: 'PAID_API' });
  const answer = await f.run(['paying', 'ready', 'paid', 'gone']);
  expect(answer).toEqual({
    kind: 'executed',
    batchId: expect.any(String),
    paying: ['ready'],
    left: ['paying', 'paid', 'gone'].map((id) => ({ id, reason: 'not_approved' })),
  });
  expect(f.steps).toEqual(['read:ready,paying,paid', 'balances', 'lock:ready', 'read:paying,paid']);
  expect(f.updated).toEqual(['ready']);
  expect(f.send).toHaveBeenCalledTimes(1);
  // An item of each known withdrawal; none of one that does not exist.
  expect(
    f.items
      .filter((item) => item.result !== 'moved_out')
      .map((item) => [item.withdrawalId, item.result, item.reason]),
  ).toEqual([
    ['paying', 'skipped', 'not_approved'],
    ['paid', 'skipped', 'not_approved'],
    ['ready', 'paying', null],
  ]);
});

it('[AC-B2-06k-U#17] 取锁时不是已审核、随后读到已退回已审核的单：仍答 not_approved，不改单、不投任务', async () => {
  const f = setup({ back: 'PAYING' }, { back: 'APPROVED' });
  const answer = await f.run(['back']);
  expect(answer).toMatchObject({
    kind: 'executed',
    paying: [],
    left: [{ id: 'back', reason: 'not_approved' }],
  });
  expect(f.updated).toEqual([]);
  expect(f.send).not.toHaveBeenCalled();
  expect(f.items.map((item) => [item.withdrawalId, item.result])).toEqual([['back', 'skipped']]);
});
