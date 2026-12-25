// Unit tests of the two never-sent ports' parameters and answers (B2-09zr) on a scripted driver; what
// their SQL selects is covered by the rule tests on a real PostgreSQL
// (test/spec/platform/metrics/payout-unsent).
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
import { expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { readPayoutTransferResent, readPayoutUnsentOver24h } from './unsent-read.ts';

const NOW = '2026-12-25T02:00:00.000Z';

function scripted(rows: unknown[]) {
  const queries: CompiledQuery[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(compiled);
      return { rows: rows as R[] };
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
  return { db, queries };
}

it('[AC-B2-09zr#u1] 截止时刻取注入时钟减 24 小时，张数转成数字', async () => {
  const { db, queries } = scripted([{ app_id: 'alpha', unsent: '2' }]);
  expect(await readPayoutUnsentOver24h(db, new FixedClock(NOW))).toEqual({ over24h: { alpha: 2 } });
  expect(queries).toHaveLength(1);
  expect(queries[0]!.parameters).toContainEqual(new Date('2026-12-24T02:00:00.000Z'));
});

it('[AC-B2-09zr#u2] 秒数保留小数；任何一行载荷没有 app_id 时整次拒绝，不返回其余行', async () => {
  const good = { id: 'job-1', app_id: 'alpha', created_seconds: '1800000000.123456' };
  const clock = new FixedClock(NOW);
  expect(await readPayoutTransferResent(scripted([good]).db, clock)).toEqual({
    jobs: { 'job-1': { appId: 'alpha', createdAtSeconds: 1_800_000_000.123456 } },
  });
  for (const appId of [null, '']) {
    const { db } = scripted([good, { ...good, id: 'job-2', app_id: appId }]);
    await expect(readPayoutTransferResent(db, clock)).rejects.toThrow('job-2');
  }
});
