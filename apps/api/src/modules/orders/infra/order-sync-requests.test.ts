// B1-08zzm：手动同步重试时，作业行上的拉取数与入库数怎样累计（只看生成的语句，不连库）。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { expect, it } from 'vitest';
import { createOrderSyncRequestProgress } from './order-sync-requests.ts';

it('[AC-B1-08zzm-UNIT#28] 重试各次的入库数相加，不被单次的拉取数截断；拉取数取原有、本次、累计入库数里最大的', async () => {
  const queries: { sql: string; parameters: readonly unknown[] }[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log(event) {
      queries.push(event.query);
    },
  });
  try {
    const progress = createOrderSyncRequestProgress(db, { now: () => new Date(0) });
    await progress.record!('unit', '00000000-0000-4000-8000-000000000001', 0, {
      fetched: 3,
      stored: 2,
    });
  } finally {
    await db.destroy();
  }
  expect(queries).toHaveLength(1);
  expect(queries[0]!.sql).toContain(
    '"fetched_count" = greatest(fetched_count, $1::int, stored_count + $2::int), "stored_count" = stored_count + $3::int',
  );
  expect(queries[0]!.parameters.slice(0, 3)).toEqual([3, 2, 2]);
});
