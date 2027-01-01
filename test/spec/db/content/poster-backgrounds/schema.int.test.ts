// B1-15zg: app.poster_backgrounds. Constraint and index names are the implementation's choice, so
// a refusal is checked by its SQLSTATE class (23: integrity constraint violation) only.
import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AT, columns, fresh, newAdmin, sqlState } from '../../admin/kit.ts';

const TABLE = 'poster_backgrounds';
const REQUIRED = {
  id: 'uuid',
  app_id: 'text',
  version: 'int4',
  sha256: 'text',
  format: 'text',
  bytes: 'int4',
  width: 'int4',
  height: 'int4',
  uploaded_by: 'text',
  uploaded_by_admin_id: 'uuid',
  created_at: 'timestamptz',
  updated_at: 'timestamptz',
};
const OPTIONAL = {
  review_result: 'text',
  reviewed_by: 'text',
  reviewed_by_admin_id: 'uuid',
  reviewed_at: 'timestamptz',
  review_note: 'text',
  disabled_by: 'text',
  disabled_by_admin_id: 'uuid',
  disabled_at: 'timestamptz',
};
const SHA = '0123456789abcdef'.repeat(4);
const OK = 'no error';
const REFUSED = /^23/;
type Row = Record<string, unknown>;

let database: TestDatabase;
let app: Kysely<DB>;
let readonly: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  app = createDb({ connectionString: database.urlFor('couli_app'), max: 2 });
  readonly = createDb({ connectionString: database.urlFor('couli_readonly'), max: 1 });
}, 120_000);

afterAll(async () => {
  if (app) await destroyDb(app);
  if (readonly) await destroyDb(readonly);
  if (database) await database.drop();
}, 120_000);

/** Asserts the table and its columns before any row is written, then builds rows of one admin. */
async function ready() {
  const names = (await columns(app, TABLE)).map(({ name }) => name);
  const expected = [...Object.keys(REQUIRED), ...Object.keys(OPTIONAL)];
  expect(names).toEqual(expect.arrayContaining(expected));
  const admin = await newAdmin(app);
  const by = admin['login_name'];
  /** A pending row; every row gets an app of its own unless the patch names one. */
  const pending = (patch: Row = {}): Row => ({
    id: randomUUID(),
    app_id: fresh(),
    version: 1,
    sha256: SHA,
    format: 'png',
    bytes: 1000,
    width: 1080,
    height: 1920,
    uploaded_by: by,
    uploaded_by_admin_id: admin['id'],
    created_at: AT,
    updated_at: AT,
    ...patch,
  });
  const reviewed: Row = {
    review_result: 'approved',
    reviewed_by: by,
    reviewed_by_admin_id: admin['id'],
    reviewed_at: AT,
  };
  const stopped: Row = {
    disabled_by: by,
    disabled_by_admin_id: admin['id'],
    disabled_at: AT,
  };
  const active = (patch: Row = {}) => pending({ ...reviewed, ...patch });
  return { pending, active, reviewed, stopped };
}

function insert(row: Row, db = app): Promise<string> {
  const names = Object.keys(row);
  const statement = sql`
    INSERT INTO app.poster_backgrounds (${sql.join(names.map((name) => sql.ref(name)))})
    VALUES (${sql.join(names.map((name) => row[name]))})
  `.execute(db);
  return sqlState(statement);
}
const without = (row: Row, name: string): Row =>
  Object.fromEntries(Object.entries(row).filter(([key]) => key !== name));

it('[AC-B1-15zg#39] 必填列与可空列都在，类型与可空性符合约定', async () => {
  const actual = await columns(app, TABLE);
  for (const [shape, nullable] of [
    [REQUIRED, false],
    [OPTIONAL, true],
  ] as const) {
    for (const [name, type] of Object.entries(shape)) {
      const found = actual.find((column) => column.name === name);
      expect(found, name).toMatchObject({ name, type, nullable });
    }
  }
});

it('[AC-B1-15zg#40] 同一 App 的版本号不重复；别的版本号、别的 App 可以', async () => {
  const { pending } = await ready();
  const app_id = fresh();
  expect(await insert(pending({ app_id }))).toBe(OK);
  expect(await insert(pending({ app_id }))).toMatch(REFUSED);
  expect(await insert(pending({ app_id, version: 2 }))).toBe(OK);
  expect(await insert(pending())).toBe(OK);
});

it('[AC-B1-15zg#41] 同一 App 最多一行启用中；已停用的不占位，不同 App 各一行可以', async () => {
  const { active, stopped } = await ready();
  const app_id = fresh();
  expect(await insert(active({ app_id, version: 1, ...stopped }))).toBe(OK);
  expect(await insert(active({ app_id, version: 2 }))).toBe(OK);
  expect(await insert(active({ app_id, version: 3 }))).toMatch(REFUSED);
  expect(await insert(active({ app_id, version: 3, ...stopped }))).toBe(OK);
  expect(await insert(active())).toBe(OK);
});

it('[AC-B1-15zg#42] 审核四列只能全空或全填', async () => {
  const { pending, active, reviewed } = await ready();
  expect(await insert(pending())).toBe(OK);
  expect(await insert(active())).toBe(OK);
  for (const [name, value] of Object.entries(reviewed)) {
    expect(await insert(without(active(), name)), `缺 ${name}`).toMatch(REFUSED);
    expect(await insert(pending({ [name]: value })), `只有 ${name}`).toMatch(REFUSED);
  }
  const fields = Object.entries(reviewed);
  const pairs = fields.flatMap((one, index) => fields.slice(index + 1).map((two) => [one, two]));
  expect(pairs).toHaveLength(6);
  for (const pair of pairs) {
    const label = `只有 ${pair.map(([name]) => name).join(' + ')}`;
    expect(await insert(pending(Object.fromEntries(pair))), label).toMatch(REFUSED);
  }
});

it('[AC-B1-15zg#43] 停用三列只能全空或全填，而且只有通过审核的才能有', async () => {
  const { pending, active, stopped } = await ready();
  expect(await insert(active(stopped))).toBe(OK);
  for (const [name, value] of Object.entries(stopped)) {
    expect(await insert(without(active(stopped), name)), `缺 ${name}`).toMatch(REFUSED);
    expect(await insert(active({ [name]: value })), `只有 ${name}`).toMatch(REFUSED);
  }
  const refused = { review_result: 'rejected', review_note: '画面文字太小' };
  expect(await insert(active(refused))).toBe(OK);
  expect(await insert(active({ ...refused, ...stopped })), '已驳回').toMatch(REFUSED);
  expect(await insert(pending(stopped)), '待审核').toMatch(REFUSED);
});

it('[AC-B1-15zg#44] 审核结论只有通过与驳回；驳回必须有原因，通过可以没有', async () => {
  const { active } = await ready();
  const review_note = '画面文字太小';
  expect(await insert(active())).toBe(OK);
  expect(await insert(active({ review_note }))).toBe(OK);
  expect(await insert(active({ review_result: 'rejected', review_note }))).toBe(OK);
  expect(await insert(active({ review_result: 'rejected' }))).toMatch(REFUSED);
  expect(await insert(active({ review_result: 'active', review_note }))).toMatch(REFUSED);
});

it('[AC-B1-15zg#45] 文件信息：摘要、格式、字节数、版本号、宽高不合格的写不进去', async () => {
  const { pending } = await ready();
  expect(await insert(pending({ format: 'png', bytes: 1, version: 1 }))).toBe(OK);
  expect(await insert(pending({ format: 'jpg' }))).toBe(OK);
  for (const patch of [
    { sha256: SHA.slice(1) },
    { sha256: `${SHA}0` },
    { sha256: SHA.toUpperCase() },
    { sha256: 'g'.repeat(64) },
    { format: 'svg' },
    { bytes: 0 },
    { version: 0 },
    { width: 1079 },
    { width: 1081 },
    { height: 1919 },
    { height: 1921 },
  ]) {
    expect(await insert(pending(patch)), JSON.stringify(patch)).toMatch(REFUSED);
  }
});

it('[AC-B1-15zg#46] 上传人必须是 app.admin_users 里的账号', async () => {
  const { pending } = await ready();
  expect(await insert(pending())).toBe(OK);
  expect(await insert(pending({ uploaded_by_admin_id: randomUUID() }))).toMatch(REFUSED);
});

it('[AC-B1-15zg#47] couli_app 能查、插、改，不能删；couli_readonly 只能查', async () => {
  const { pending, reviewed } = await ready();
  const row = pending();
  expect(await insert(row)).toBe(OK);
  const updated = await sql`
    UPDATE app.poster_backgrounds
    SET review_result = 'approved', reviewed_by = ${reviewed['reviewed_by']},
        reviewed_by_admin_id = ${reviewed['reviewed_by_admin_id']}, reviewed_at = ${AT},
        updated_at = ${AT}
    WHERE id = ${row['id']} RETURNING id
  `.execute(app);
  expect(updated.rows).toEqual([{ id: row['id'] }]);
  for (const db of [app, readonly]) {
    const found = await sql`
      SELECT id, review_result FROM app.poster_backgrounds WHERE id = ${row['id']}
    `.execute(db);
    expect(found.rows).toEqual([{ id: row['id'], review_result: 'approved' }]);
    const removed = sql`DELETE FROM app.poster_backgrounds WHERE id = ${row['id']}`.execute(db);
    expect(await sqlState(removed)).toBe('42501');
  }
  expect(await insert(pending(), readonly)).toBe('42501');
  const changed = sql`
    UPDATE app.poster_backgrounds SET updated_at = ${AT} WHERE id = ${row['id']}
  `.execute(readonly);
  expect(await sqlState(changed)).toBe('42501');
});
