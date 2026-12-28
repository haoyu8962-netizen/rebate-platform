import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sqlState } from '../partitions/kit.ts';

const campaigns = 'app.campaigns';
const states = 'app.campaign_collect_states';
const reminders = 'app.campaign_reminders';
const tables = [campaigns, states, reminders] as const;
let database: TestDatabase;
let app: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  app = createDb({ connectionString: database.urlFor('couli_app') });
}, 120_000);

afterAll(async () => {
  if (app) await destroyDb(app);
  if (database) await database.drop();
}, 120_000);

async function requireTable(table: string) {
  const { rows } = await sql<{ present: boolean }>`
    SELECT to_regclass(${table}) IS NOT NULL AS present
  `.execute(app);
  expect(rows, table).toEqual([{ present: true }]);
}

const timestamp = 'timestamp with time zone';
const columns = {
  [campaigns]: {
    id: 'uuid',
    app_id: 'text',
    platform: 'text',
    source: 'text',
    source_ref: 'text',
    title: 'text',
    start_at: timestamp,
    end_at: timestamp,
    curated: 'boolean',
    created_at: timestamp,
    updated_at: timestamp,
    summary: 'text?',
    rules: 'text?',
    cover_url: 'text?',
    target_ref: 'text?',
    hidden_reason: 'text?',
    last_seen_at: timestamp + '?',
  },
  [states]: {
    app_id: 'text',
    platform: 'text',
    next_run_at: timestamp,
    updated_at: timestamp,
    last_started_at: timestamp + '?',
    last_success_at: timestamp + '?',
    last_error_code: 'text?',
    last_item_count: 'integer?',
  },
  [reminders]: {
    id: 'uuid',
    app_id: 'text',
    user_id: 'uuid',
    campaign_id: 'uuid',
    created_at: timestamp,
  },
};

// 错实现：建成分区表、时间列无时区、可空性颠倒或给提醒增加状态列。
it('[AC-B1-38a#13] 三张普通表的列、类型与可空性符合约定', async () => {
  for (const table of tables) {
    await requireTable(table);
    const relation = await sql`
      SELECT relkind, relispartition FROM pg_class WHERE oid = to_regclass(${table})
    `.execute(app);
    expect(relation.rows, table).toEqual([{ relkind: 'r', relispartition: false }]);
    const { rows } = await sql<{ name: string; type: string }>`
      SELECT attname AS name, format_type(atttypid, atttypmod)
        || CASE WHEN attnotnull THEN '' ELSE '?' END AS type
      FROM pg_attribute
      WHERE attrelid = to_regclass(${table}) AND attnum > 0 AND NOT attisdropped
    `.execute(app);
    expect(Object.fromEntries(rows.map(({ name, type }) => [name, type])), table).toEqual(
      columns[table],
    );
  }
});

// 错实现：采集进度仅以平台为主键、唯一键漏来源或漏用户、使用部分唯一索引。
it('[AC-B1-38a#14] 三表主键和两组业务唯一键覆盖完整维度', async () => {
  for (const [table, primary, unique] of [
    [campaigns, ['id'], ['app_id', 'platform', 'source', 'source_ref']],
    [states, ['app_id', 'platform'], null],
    [reminders, ['id'], ['app_id', 'user_id', 'campaign_id']],
  ] as const) {
    await requireTable(table);
    const { rows } = await sql`
      SELECT i.indisprimary AS pk, ARRAY(
        SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(num, ord)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num
        WHERE k.ord <= i.indnkeyatts ORDER BY k.ord
      ) AS names
      FROM pg_index i WHERE i.indrelid = to_regclass(${table})
        AND i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
    `.execute(app);
    expect(rows, table).toContainEqual({ pk: true, names: primary });
    if (unique) expect(rows, table).toContainEqual({ pk: false, names: unique });
  }
});

interface Campaign {
  id?: string;
  appId?: string;
  ref?: string;
  source?: string;
  target?: string | null;
  hidden?: string | null;
  title?: string;
  end?: string;
}

function insert(row: Campaign = {}) {
  const statement = sql`
    INSERT INTO app.campaigns
      (id, app_id, platform, source, source_ref, title, start_at, end_at, curated,
       target_ref, hidden_reason, created_at, updated_at)
    VALUES (
      ${row.id ?? randomUUID()}, ${row.appId ?? 'campaign-app'}, 'jd',
      ${row.source ?? 'api'}, ${row.ref ?? randomUUID()}, ${row.title ?? '活动'},
      '2026-11-01T00:00:00Z', ${row.end ?? '2026-11-02T00:00:00Z'}, false,
      ${row.target ?? null}, ${row.hidden ?? null}, now(), now()
    )
  `.execute(app);
  return sqlState(statement);
}

// 错实现：跨应用误去重、同应用重复采集入库、同一用户可重复设置提醒。
it('[AC-B1-38a#15] 采集按应用去重，提醒按用户和活动去重', async () => {
  await requireTable(campaigns);
  await requireTable(reminders);
  const id = randomUUID();
  const ref = randomUUID();
  expect(await insert({ id, ref })).toBe('ok');
  expect(await insert({ ref })).toBe('23505');
  expect(await insert({ ref, appId: 'second-app' })).toBe('ok');
  const remind = (user: string) => {
    const statement = sql`
      INSERT INTO app.campaign_reminders (id, app_id, user_id, campaign_id, created_at)
      VALUES (gen_random_uuid(), 'campaign-app', ${user}, ${id}, now())
    `.execute(app);
    return sqlState(statement);
  };
  const user = randomUUID();
  expect(await remind(user)).toBe('ok');
  expect(await remind(user)).toBe('23505');
  expect(await remind(randomUUID())).toBe('ok');
});

// 错实现：允许零时长或倒序活动、按字节限长、放过空标题或一百零一字。
it('[AC-B1-38a#16] 结束严格晚于开始，标题允许一至一百字', async () => {
  await requireTable(campaigns);
  expect(await insert({ title: '节' })).toBe('ok');
  expect(await insert({ title: '节'.repeat(100) })).toBe('ok');
  expect(await insert({ title: '' })).toBe('23514');
  expect(await insert({ title: '节'.repeat(101) })).toBe('23514');
  expect(await insert({ end: '2026-11-01T00:00:00Z' })).toBe('23514');
  expect(await insert({ end: '2026-10-31T23:59:59Z' })).toBe('23514');
});

// 错实现：手工活动可带会场标识、非法来源或隐藏原因可入库、合法空值被拒。
it('[AC-B1-38a#17] 来源与隐藏原因受限且手工活动没有会场标识', async () => {
  await requireTable(campaigns);
  expect(await insert({ source: 'manual' })).toBe('ok');
  expect(await insert({ target: 'venue', hidden: 'admin' })).toBe('ok');
  expect(await insert({ hidden: 'text_blocked' })).toBe('ok');
  expect(await insert({ source: 'manual', target: 'venue' })).toBe('23514');
  expect(await insert({ source: 'other' })).toBe('23514');
  expect(await insert({ hidden: 'other' })).toBe('23514');
});

// 错实现：外键绑错列、接受孤儿提醒或依赖用户表级联清理。
it('[AC-B1-38a#18] 提醒引用活动主键且不设用户外键', async () => {
  await requireTable(campaigns);
  await requireTable(reminders);
  const { rows } = await sql`
    SELECT c.confrelid = to_regclass('app.users') AS users,
      c.confrelid = to_regclass(${campaigns}) AS campaign,
      a.attname AS origin, b.attname AS target
    FROM pg_constraint c
    JOIN unnest(c.conkey, c.confkey) AS k(src, dst) ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.src
    JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.dst
    WHERE c.conrelid = to_regclass(${reminders}) AND c.contype = 'f'
  `.execute(app);
  expect(rows).toContainEqual(
    expect.objectContaining({ campaign: true, origin: 'campaign_id', target: 'id' }),
  );
  expect(rows).not.toContainEqual(expect.objectContaining({ users: true }));
  const orphan = sql`
    INSERT INTO app.campaign_reminders (id, app_id, user_id, campaign_id, created_at)
    VALUES (gen_random_uuid(), 'campaign-app', gen_random_uuid(), gen_random_uuid(), now())
  `.execute(app);
  expect(await sqlState(orphan)).toBe('23503');
});

// 错实现：应用能删活动或改提醒、只读角色能写、打款角色继承任一表权限。
it('[AC-B1-38a#19] 应用、只读和打款角色的三表权限严格分离', async () => {
  for (const table of tables) {
    await requireTable(table);
    const write = table === reminders ? 'DELETE' : 'UPDATE';
    const { rows } = await sql<{ p: string }>`
      SELECT p, has_table_privilege('couli_app', ${table}, p) AS app,
        has_table_privilege('couli_readonly', ${table}, p) AS reader,
        has_table_privilege('couli_payout', ${table}, p) AS payout
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE',
                        'REFERENCES','TRIGGER','MAINTAIN']) AS privileges(p)
    `.execute(app);
    for (const row of rows) {
      expect(row, table).toEqual({
        p: row.p,
        app: ['SELECT', 'INSERT', write].includes(String(row.p)),
        reader: row.p === 'SELECT',
        payout: false,
      });
    }
  }
});
