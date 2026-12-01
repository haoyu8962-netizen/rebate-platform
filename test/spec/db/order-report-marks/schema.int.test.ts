import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sqlState } from '../partitions/kit.ts';

const TIMEOUT = 120_000;
const TABLE = 'app.order_report_marks';
const SEQUENCE = 'app.union_raw_payloads_id_seq';

let database: TestDatabase;
let app: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  app = createDb({ connectionString: database.urlFor('couli_app') });
}, TIMEOUT);

afterAll(async () => {
  if (app) await destroyDb(app);
  if (database) await database.drop();
}, TIMEOUT);

async function requireTable() {
  const { rows } = await sql<{ present: boolean }>`
    SELECT to_regclass(${TABLE}) IS NOT NULL AS present
  `.execute(app);
  expect(rows).toEqual([{ present: true }]);
}

it('[AC-B2-19c#7] 标记表是普通表，保存每个 app、平台、子订单的接收号和逻辑归档引用', async () => {
  // 错实现：缺表、按月分区、列类型或可空性错误、主键缺一列、给归档号加外键。
  await requireTable();
  const relation = await sql<{ kind: string; is_partition: boolean }>`
    SELECT relkind::text AS kind, relispartition AS is_partition
    FROM pg_class WHERE oid = to_regclass(${TABLE})
  `.execute(app);
  expect(relation.rows).toEqual([{ kind: 'r', is_partition: false }]);

  const columns = await sql<{ name: string; type: string; required: boolean }>`
    SELECT attname::text AS name, format_type(atttypid, atttypmod) AS type, attnotnull AS required
    FROM pg_attribute
    WHERE attrelid = to_regclass(${TABLE}) AND attnum > 0 AND NOT attisdropped
  `.execute(app);
  expect(Object.fromEntries(columns.rows.map(({ name, ...column }) => [name, column]))).toEqual({
    app_id: { type: 'text', required: true },
    platform: { type: 'text', required: true },
    sub_order_id: { type: 'text', required: true },
    last_seq: { type: 'bigint', required: true },
    accepted_seq: { type: 'bigint', required: false },
    accepted_payload_id: { type: 'bigint', required: false },
    updated_at: { type: 'timestamp with time zone', required: true },
  });

  const primary = await sql<{ names: string[] }>`
    SELECT ARRAY(
      SELECT a.attname::text
      FROM unnest(c.conkey) WITH ORDINALITY AS k(num, ord)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num
      ORDER BY k.ord
    ) AS names
    FROM pg_constraint c WHERE c.conrelid = to_regclass(${TABLE}) AND c.contype = 'p'
  `.execute(app);
  expect(primary.rows).toEqual([{ names: ['app_id', 'platform', 'sub_order_id'] }]);
  const foreignKeys = await sql`
    SELECT conname FROM pg_constraint WHERE conrelid = to_regclass(${TABLE}) AND contype = 'f'
  `.execute(app);
  expect(foreignKeys.rows).toEqual([]);
});

it('[AC-B2-19c#8] 标记表拒绝重键、超过末次号、归档号不等及归档号无对应接收号', async () => {
  // 错实现：CHECK 只有 accepted_payload_id = accepted_seq，NULL 比较结果为 UNKNOWN 时照样放行。
  await requireTable();
  const insert = (order: string, accepted: bigint | null, payload: bigint | null) =>
    sql`
      INSERT INTO app.order_report_marks
        (app_id, platform, sub_order_id, last_seq, accepted_seq, accepted_payload_id, updated_at)
      VALUES ('marks-app', 'jd', ${order}, 10, ${accepted}, ${payload}, '2026-11-02T02:00:00Z')
    `.execute(app);

  expect(await sqlState(insert('never-accepted', null, null))).toBe('ok');
  expect(await sqlState(insert('accepted-without-archive', 10n, null))).toBe('ok');
  expect(await sqlState(insert('accepted-with-archive', 9n, 9n))).toBe('ok');
  expect(await sqlState(insert('equal-to-latest', 10n, 10n))).toBe('ok');
  expect(await sqlState(insert('never-accepted', 10n, null))).toBe('23505');

  expect(await sqlState(insert('beyond-latest', 11n, null))).toBe('23514');
  expect(await sqlState(insert('different-archive-id', 9n, 8n))).toBe('23514');
  expect(await sqlState(insert('archive-without-accepted-seq', null, 9n))).toBe('23514');
});

it('[AC-B2-19c#9] 应用角色只可查增改标记且可取归档号，只读角色只可查标记', async () => {
  // 错实现：给角色 DELETE / TRUNCATE，漏给只读角色 SELECT 或漏给应用角色序列 USAGE。
  // 给打款角色表权限或给应用角色序列 UPDATE 也不符合授权范围。
  await requireTable();
  const privileges = [
    'SELECT',
    'INSERT',
    'UPDATE',
    'DELETE',
    'TRUNCATE',
    'REFERENCES',
    'TRIGGER',
    'MAINTAIN',
  ];
  for (const privilege of privileges) {
    const { rows } = await sql<{
      app_allowed: boolean;
      readonly_allowed: boolean;
      payout_allowed: boolean;
    }>`
      SELECT has_table_privilege('couli_app', ${TABLE}, ${privilege}) AS app_allowed,
        has_table_privilege('couli_readonly', ${TABLE}, ${privilege}) AS readonly_allowed,
        has_table_privilege('couli_payout', ${TABLE}, ${privilege}) AS payout_allowed
    `.execute(app);
    expect(rows, privilege).toEqual([
      {
        app_allowed: ['SELECT', 'INSERT', 'UPDATE'].includes(privilege),
        readonly_allowed: privilege === 'SELECT',
        payout_allowed: false,
      },
    ]);
  }

  const usage = await sql<{ app_allowed: boolean; readonly_allowed: boolean }>`
    SELECT has_sequence_privilege('couli_app', ${SEQUENCE}, 'USAGE') AS app_allowed,
      has_sequence_privilege('couli_readonly', ${SEQUENCE}, 'USAGE') AS readonly_allowed
  `.execute(app);
  expect(usage.rows).toEqual([{ app_allowed: true, readonly_allowed: false }]);
  const update = await sql<{ app_allowed: boolean }>`
    SELECT has_sequence_privilege('couli_app', ${SEQUENCE}, 'UPDATE') AS app_allowed
  `.execute(app);
  expect(update.rows).toEqual([{ app_allowed: false }]);
  expect(await sqlState(sql`SELECT nextval(${SEQUENCE}::regclass)`.execute(app))).toBe('ok');
});
