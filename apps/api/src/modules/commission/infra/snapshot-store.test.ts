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
import { readPublishedVersionsForShare } from './snapshot-store.ts';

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

const V1 = {
  rule_version_id: 'v1',
  effective_from: new Date('2030-06-01T00:00:00+08:00'),
  indirect_enabled: false,
};
const V2 = {
  rule_version_id: 'v2',
  effective_from: new Date('2030-06-13T00:00:00+08:00'),
  indirect_enabled: true,
};

const ratio = (rule_version_id: string, r_own_bp: number) => ({
  rule_version_id,
  platform: 'taobao',
  level: 'L1',
  order_type: 'self',
  r_own_bp,
  r_direct_bp: 0,
  r_indirect_bp: 0,
});

it('[AC-B2-03l-UNIT#20] 快照先取本 App 的共享咨询锁，再锁全部版本行（不带状态条件），再用新语句读已发布版，返回值取自最后这条', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb((query) => {
    if (query.sql.includes('"commission_rules"')) return [ratio('v1', 5000), ratio('v2', 6000)];
    if (query.sql.includes('"commission_rule_reserves"')) {
      return [{ rule_version_id: 'v2', platform: 'taobao', reserve_bp: 100 }];
    }
    // 等锁期间 V2 发布并提交：锁语句只给出行号，其后的新语句才看得到 V2 已发布。
    return query.sql.includes('"status"')
      ? [V1, V2]
      : [{ rule_version_id: 'v1' }, { rule_version_id: 'v2' }, { rule_version_id: 'v3-draft' }];
  }, log);
  const versions = await db.transaction().execute((trx) => readPublishedVersionsForShare(trx, APP));

  const [advisory, lock, published] = log;
  expect(advisory?.sql).toBe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))');
  expect(advisory?.parameters).toEqual([`commission.rule_versions:${APP}`]);
  expect(lock?.sql).toBe(
    'select "rule_version_id" from "app"."commission_rule_versions" ' +
      'where "app_id" = $1 order by "rule_version_id" for share',
  );
  expect(lock?.parameters).toEqual([APP]);
  expect(published?.sql).toContain('"status" = $2 and "revoked_at" is null');
  expect(published?.sql).toMatch(/order by "rule_version_id" for share$/);
  expect(published?.parameters).toEqual([APP, 'published']);
  // 比例与预留在三条加锁语句之后读，只读最后一条加锁语句给出的版本。
  expect(log).toHaveLength(5);
  for (const query of log.slice(3)) expect(query.parameters).toEqual([APP, 'v1', 'v2']);

  expect(versions.map((v) => [v.rule_version_id, v.rules[0]?.r_own_bp, v.reserves])).toEqual([
    ['v1', 5000, []],
    ['v2', 6000, [{ platform: 'taobao', reserve_bp: 100 }]],
  ]);
  expect(versions[1]).toMatchObject(V2);
});

it('[AC-B2-03l-UNIT#21] 没有已发布版本（只有草稿）时返回空，锁照取，不再读比例', async () => {
  const log: CompiledQuery[] = [];
  const db = await fakeDb(
    (query) => (query.sql.includes('"status"') ? [] : [{ rule_version_id: 'v1-draft' }]),
    log,
  );
  const versions = await db.transaction().execute((trx) => readPublishedVersionsForShare(trx, APP));
  expect(versions).toEqual([]);
  expect(log).toHaveLength(3);
  expect(log[0]?.sql).toBe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))');
  expect(log.slice(1).every((query) => query.sql.endsWith('for share'))).toBe(true);
});
