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
import { findTrial, findVersion, lockAppDrafting } from './rule-publication-store.ts';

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

it('[AC-B2-03l-UNIT#23] 起草咨询锁是事务级的，键带模块前缀与 app_id，不同 App 不互锁', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb(() => [], log);
  await db.transaction().execute(async (trx) => {
    await lockAppDrafting(trx, 'app-a');
    await lockAppDrafting(trx, 'app-b');
  });
  expect(log.map((query) => query.sql)).toEqual([
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
  ]);
  expect(log.map((query) => query.parameters)).toEqual([
    ['commission.rule_drafts:app-a'],
    ['commission.rule_drafts:app-b'],
  ]);
});
