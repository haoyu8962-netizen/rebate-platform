import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { afterEach, expect, it } from 'vitest';
import {
  findTrial,
  findVersion,
  lockAppVersions,
  readSampleAmounts,
  readSampleSplits,
  shareAppVersions,
} from './rule-publication-store.ts';

const APP = 'unit-app';

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => db.destroy()));
});

async function fakeDb(respond: (query: CompiledQuery) => unknown[], log: CompiledQuery[]) {
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <R>(query: CompiledQuery) => {
    log.push(query);
    return { rows: respond(query) as R[] };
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
  return db;
}

it('[AC-B2-03l-UNIT#22] 编号不是 UUID 时不发语句、按不存在；是 UUID（大小写不限）时按 App 查', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb(() => [{ found: true }], log);
  await db.transaction().execute(async (trx) => {
    for (const id of ['unknown', '', '00000000-0000-4000-8000-0000000000c', "1' or '1'='1"]) {
      expect(await findVersion(trx, APP, id)).toBeUndefined();
      expect(await findTrial(trx, APP, id)).toBeUndefined();
    }
    expect(log).toEqual([]);
    const id = '0199A3B4-5c6d-7e8f-9a0b-1c2d3e4f6a03';
    expect(await findVersion(trx, APP, id)).toEqual({ found: true });
    expect(await findTrial(trx, APP, id)).toEqual({ found: true });
    expect(log.map((query) => query.parameters)).toEqual([
      [APP, id],
      [APP, id],
    ]);
  });
});

it('[AC-B2-03l-UNIT#23] 独占与共享咨询锁都是事务级、单独一条且先于行锁；同一 App 同一把键，不同 App 不同键', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb(() => [], log);
  await db.transaction().execute(async (trx) => {
    await lockAppVersions(trx, 'app-a');
    await shareAppVersions(trx, 'app-a');
    await lockAppVersions(trx, 'app-b');
    await shareAppVersions(trx, 'app-b');
  });
  const rows =
    'select "rule_version_id" from "app"."commission_rule_versions" ' +
    'where "app_id" = $1 order by "rule_version_id"';
  const statements = [
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    `${rows} for update`,
    'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))',
    `${rows} for share`,
  ];
  expect(log.map((query) => query.sql)).toEqual([...statements, ...statements]);
  expect(log.map((query) => query.parameters)).toEqual([
    ['commission.rule_versions:app-a'],
    ['app-a'],
    ['commission.rule_versions:app-a'],
    ['app-a'],
    ['commission.rule_versions:app-b'],
    ['app-b'],
    ['commission.rule_versions:app-b'],
    ['app-b'],
  ]);
});

it('[AC-B2-03l-UNIT#25] 读样本给了截止时刻：选单、金额版本的子查询与行自己都加 created_at <= 它；没给则只按付款窗口', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb(() => [], log);
  const from = new Date('2030-06-05T12:00:00+08:00');
  const to = new Date('2030-06-12T12:00:00+08:00');
  const by = new Date('2030-06-12T12:00:01+08:00');
  await db.transaction().execute(async (trx) => {
    await readSampleSplits(trx, APP, from, to, by);
    await readSampleAmounts(trx, APP, from, to, by);
    await readSampleSplits(trx, APP, from, to);
    await readSampleAmounts(trx, APP, from, to);
  });
  const [splits, amounts, allSplits, allAmounts] = log;
  expect(splits?.sql).toContain('"s"."paid_at" < $3 and "s"."created_at" <= $4 order by');
  expect(splits?.parameters).toEqual([APP, from, to, by]);
  expect(amounts?.sql).toContain(
    '"paid_at" < $4 and "created_at" <= $5) and "created_at" <= $6 order by',
  );
  expect(amounts?.parameters).toEqual([APP, APP, from, to, by, by]);
  expect(allSplits?.sql).toContain('"s"."paid_at" < $3 order by');
  expect(allSplits?.parameters).toEqual([APP, from, to]);
  expect(allAmounts?.sql).toContain('"paid_at" < $4) order by');
  expect(allAmounts?.parameters).toEqual([APP, APP, from, to]);
});
