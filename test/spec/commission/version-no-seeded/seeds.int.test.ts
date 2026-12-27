// B2-03zc (claude-independent) · BR-CALC-22, BR-CALC-11: after the migrations and then the seed files
// have run on a fresh database, no commission rule version is left without a number. Runs as
// couli_app, which may only SELECT and INSERT here (it holds no UPDATE on version_no).
import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  addVersion,
  APP,
  content,
  expectNumbered,
  numbers,
  PLACEHOLDER,
  PLACEHOLDER_SINCE,
  runSeeds,
  type NumberedRow,
} from './kit.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;

beforeEach(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 2 });
});

afterEach(async () => {
  if (db !== undefined) await destroyDb(db);
  await database?.drop();
  database = undefined;
});

const placeholder = (rows: readonly NumberedRow[]) =>
  rows.find((row) => row.rule_version_id === PLACEHOLDER);

/**
 * The placeholder is whole: published, 3 platforms × 3 levels × 2 order types, 3 reserves, and both
 * instants as the seed has always written them (effective_from is never before published_at).
 */
async function expectPlaceholderWhole(): Promise<void> {
  const { rows } = await sql`
    SELECT v.app_id, v.status, v.indirect_enabled,
      to_char(v.effective_from AT TIME ZONE 'Asia/Shanghai',
        'YYYY-MM-DD"T"HH24:MI:SS.US"+08:00"') AS effective_from,
      to_char(v.published_at AT TIME ZONE 'Asia/Shanghai',
        'YYYY-MM-DD"T"HH24:MI:SS.US"+08:00"') AS published_at,
      (SELECT count(*)::int FROM app.commission_rules r
        WHERE r.rule_version_id = v.rule_version_id) AS rules,
      (SELECT count(*)::int FROM app.commission_rule_reserves r
        WHERE r.rule_version_id = v.rule_version_id) AS reserves
    FROM app.commission_rule_versions v WHERE v.rule_version_id = ${PLACEHOLDER}`.execute(db);
  expect(rows, '占位版本与它的比例、预留').toEqual([
    {
      app_id: APP,
      status: 'published',
      indirect_enabled: false,
      effective_from: PLACEHOLDER_SINCE,
      published_at: PLACEHOLDER_SINCE,
      rules: 18,
      reserves: 3,
    },
  ]);
}

it('[AC-B2-03zc#1] 全新库先迁移后种子：每个版本都有版本号，占位版本是 1', async () => {
  expect(await numbers(db), '迁移本身不插入版本').toEqual([]);
  await runSeeds(db);

  await expectPlaceholderWhole();
  const rows = await numbers(db);
  expect(placeholder(rows)).toEqual({ app_id: APP, rule_version_id: PLACEHOLDER, version_no: 1 });
  expectNumbered(rows);
});

it('[AC-B2-03zc#1] 种子重复执行，中间又有了新草稿，版本号与全部内容不变', async () => {
  await runSeeds(db);
  const first = await content(db, true);
  await runSeeds(db);
  expect(await content(db, true)).toEqual(first);

  await addVersion(db, {
    id: randomUUID(),
    appId: APP,
    no: 2,
    status: 'draft',
    createdAt: '2026-12-01T00:00:00Z',
  });
  const withDraft = await content(db, true);
  await runSeeds(db);
  expect(await content(db, true)).toEqual(withDraft);

  const rows = await numbers(db);
  expect(rows).toHaveLength(2);
  expect(placeholder(rows)?.version_no).toBe(1);
  expectNumbered(rows);
});

it('[AC-B2-03zc#2] couli 已有占用 1 的版本而没有占位版本：种子不报错、不丢占位版本、号不重复', async () => {
  const taken = randomUUID();
  await addVersion(db, { id: taken, appId: APP, no: 1, createdAt: '2026-11-01T00:00:00Z' });
  const before = await content(db, true);

  await runSeeds(db);
  await expectPlaceholderWhole();
  const rows = await numbers(db);
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.rule_version_id === taken)?.version_no).toBe(1);
  expectNumbered(rows);

  const after = await content(db, true);
  expect(after.versions).toEqual(expect.arrayContaining(before.versions));
  expect(after.rules).toEqual(expect.arrayContaining(before.rules));
  expect(after.reserves).toEqual(expect.arrayContaining(before.reserves));
  await runSeeds(db);
  expect(await content(db, true), '再跑一次种子不变').toEqual(after);
});

it('[AC-B2-03zc#2] couli 的号有空档且最大号属于已删草稿：占位版本接在最大号之后，不受别的 App 影响', async () => {
  // A number is the app's greatest so far plus one, deleted drafts included, and is never reused.
  await addVersion(db, { id: randomUUID(), appId: APP, no: 1, createdAt: '2026-11-01T00:00:00Z' });
  await addVersion(db, {
    id: randomUUID(),
    appId: APP,
    no: 4,
    status: 'draft',
    createdAt: '2026-11-02T00:00:00Z',
    deletedAt: '2026-11-03T00:00:00Z',
  });
  await addVersion(db, {
    id: randomUUID(),
    appId: 'other_app',
    no: 9,
    createdAt: '2026-11-04T00:00:00Z',
  });

  await runSeeds(db);
  await expectPlaceholderWhole();
  const rows = await numbers(db);
  expect(rows).toHaveLength(4);
  expect(placeholder(rows)?.version_no).toBe(5);
  expectNumbered(rows);
});
