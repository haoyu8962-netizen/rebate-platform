// Unit tests of what the application and its withdrawal answer for a closed account (BR-ID-06,
// BR-ID-27), without a database: a scripted Kysely driver answers the reads by their SQL. The flows
// themselves run against PostgreSQL in the rule tests.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import { afterEach, expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { createDeletionRequestService } from './deletion-request.ts';

const NOW = '2026-11-09T00:00:00.000Z';
const APPLIED = new Date('2026-11-08T00:00:00.000Z');
const UNTIL = new Date('2026-11-15T00:00:00.000Z');
const SUBJECT = { appId: 'couli', userId: '019a0000-0000-7000-8000-0000000000a1' };

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

interface Account {
  readonly status: 'normal' | 'deleting' | 'deleted';
  readonly reason?: 'merged' | 'account_deleted';
  /** The latest deletion request's status; absent: never applied. */
  readonly request?: 'cooling' | 'processing' | 'done';
}

async function service(account: Account) {
  const queries: CompiledQuery[] = [];
  const answer = (text: string): unknown[] => {
    if (text.includes('for no key update')) return [{ id: SUBJECT.userId }];
    if (text.includes('"app"."users"')) {
      return [{ status: account.status, deleted_reason: account.reason ?? null }];
    }
    if (text.startsWith('select') && text.includes('"deletion_requests"')) {
      if (account.request === undefined) return [];
      return [
        {
          id: '019a0000-0000-7000-8000-0000000000d1',
          status: account.request,
          apply_at: APPLIED,
          cooling_until: UNTIL,
          cancelled_at: null,
          cancel_reason: null,
          processed_at: null,
          row_version: 0,
        },
      ];
    }
    throw new Error(`unexpected query: ${text}`);
  };
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <R>(query: CompiledQuery): Promise<QueryResult<R>> => {
    queries.push(query);
    return { rows: answer(query.sql) } as QueryResult<R>;
  };
  driver.acquireConnection = async () => connection;
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  handles.push(db);
  const refuse = () => Promise.reject(new Error('not reached'));
  const deletion = createDeletionRequestService({
    db,
    clock: new FixedClock(NOW),
    withdrawalInFlight: { hasInFlight: refuse },
    balance: { availableFen: refuse },
  });
  return {
    queries,
    request: () => db.transaction().execute((trx) => deletion.request(trx, SUBJECT)),
    cancel: () => deletion.cancel(SUBJECT),
  };
}

const MERGED: Account = { status: 'deleted', reason: 'merged' };
const FINISHED: Account = { status: 'deleted', reason: 'account_deleted', request: 'done' };
const PROCESSING = { code: 10007, data: { stage: 'processing' } } as const;

it('[BR-ID-06][BR-ID-27] 已并入另一账号的原账号：申请与撤回注销都回 10002，只读不写', async () => {
  for (const call of ['request', 'cancel'] as const) {
    const s = await service(MERGED);
    expect(await s[call]()).toEqual({ code: 10002 });
    expect(s.queries[0]?.sql).toContain('for no key update');
    for (const query of s.queries) expect(query.sql).toMatch(/^select /);
  }
});

it('[BR-ID-27] 已注销完成且不是并号：申请与撤回都回 10007 stage=processing，只读不写', async () => {
  for (const call of ['request', 'cancel'] as const) {
    const s = await service(FINISHED);
    expect(await s[call]()).toEqual(PROCESSING);
    for (const query of s.queries) expect(query.sql).toMatch(/^select /);
  }
});

it('[BR-ID-27] 重复申请注销返回原单（不回 10007）：冷静期内与处理中都一样', async () => {
  for (const [status, request] of [
    ['normal', 'cooling'],
    ['deleting', 'processing'],
  ] as const) {
    const s = await service({ status, request });
    expect(await s.request()).toMatchObject({
      code: 0,
      data: { status: request, cooling_until: UNTIL.toISOString() },
    });
    for (const query of s.queries) expect(query.sql).toMatch(/^select /);
  }
});

it('[BR-ID-27] 对照：从未申请过的正常账号撤回 → data null；处理中撤回 → 10007 processing', async () => {
  expect(await (await service({ status: 'normal' })).cancel()).toEqual({ code: 0, data: null });
  expect(await (await service({ status: 'deleting', request: 'processing' })).cancel()).toEqual(
    PROCESSING,
  );
});
