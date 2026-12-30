// Unit tests of the send log query over a scripted driver (no PG connection): the refusals, the
// scope and conditions of both statements, the derived `unconfirmed`, the fields returned.
import type { DB } from '@couli/db';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import { expect, it } from 'vitest';
import { isUnconfirmed, listAdminNotifyLogs } from './admin-send-logs.ts';

const APP = 'couli';
const USER = '0199a3b4-5c6d-7e8f-9a0b-000000000022';
const WINDOW = { from: '2026-12-22T16:00:00Z', to: '2026-12-29T16:00:00Z' };
const AT = new Date('2026-12-28T02:00:00Z');
const ROW = {
  id: '0199a3b4-5c6d-7e8f-9a0b-000000000001',
  user_id: USER,
  code: 'WD_FAILED',
  channel: 'push',
  status: 'queued',
  row_version: 1,
  suppress_reason: null,
  planned_at: AT,
  sent_at: null,
  created_at: AT,
};

function scripted(refused = false, listed: readonly unknown[] = [ROW]) {
  const queries: { text: string; values: unknown[]; connection: number }[] = [];
  let connections = 0;
  const connect = (connection: number) => ({
    release: () => undefined,
    async query(text: string, values: unknown[] = []) {
      queries.push({ text, values, connection });
      const rows = /AS refused/.test(text)
        ? [{ refused }]
        : /count\(\*\)/.test(text)
          ? [{ total: '21' }]
          : listed;
      return { command: 'SELECT', rows, rowCount: rows.length };
    },
  });
  const pool = {
    connect: async () => connect(++connections),
    end: async () => undefined,
    options: {},
  };
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool: pool as unknown as PostgresPool }),
  });
  return { db, queries };
}

it('[AC-F1-10q-UNIT#5] 时间窗口被拒回 from / to，UID 不完整回 user_id，都不读记录', async () => {
  const refused = scripted(true);
  await expect(listAdminNotifyLogs(refused.db, APP, WINDOW)).rejects.toMatchObject({
    fields: ['from', 'to'],
  });
  expect(refused.queries).toHaveLength(1);
  expect(refused.queries[0]?.text).toContain("interval '31 days'");
  const malformed = scripted();
  await expect(
    listAdminNotifyLogs(malformed.db, APP, { ...WINDOW, user_id: 'abc' }),
  ).rejects.toMatchObject({ fields: ['user_id'] });
  expect(malformed.queries).toEqual([]);
});

it('[AC-F1-10q-UNIT#6] 列表与计数用同一组条件并限定本应用；只返回约定字段，不带去重键与回执号', async () => {
  const { db, queries } = scripted();
  const page = await listAdminNotifyLogs(db, APP, {
    ...WINDOW,
    page: 2,
    user_id: USER,
    code: 'WD_FAILED',
    channel: 'push',
    status: 'queued',
  });
  const conditions = [APP, WINDOW.from, WINDOW.to, USER, 'WD_FAILED', 'push', 'queued'];
  const [list, count] = queries.filter(({ text }) => text.includes('"app"."notify_logs"'));
  expect(list?.values).toEqual([...conditions, 20, 20]);
  expect(count?.values).toEqual(conditions);
  expect(list?.text).toMatch(/order by "created_at" desc, "id" desc/);
  expect(list?.text).not.toMatch(/dedupe_key|sms_biz_id/);
  expect(page).toEqual({
    items: [
      {
        id: ROW.id,
        user_id: USER,
        code: 'WD_FAILED',
        channel: 'push',
        status: 'queued',
        unconfirmed: true,
        suppress_reason: null,
        planned_at: AT.toISOString(),
        sent_at: null,
        created_at: AT.toISOString(),
      },
    ],
    page: 2,
    page_size: 20,
    total: 21,
  });
});

it('[AC-F1-10q-UNIT#7] 只有已认领而没有结果的推送与短信算结果未确认', () => {
  const of = (channel: string, status: string, row_version: number, sent_at: Date | null = null) =>
    isUnconfirmed({ channel, status, row_version, sent_at });
  expect(of('push', 'queued', 1)).toBe(true);
  expect(of('push', 'queued', 0)).toBe(false);
  expect(of('push', 'failed', 1)).toBe(false);
  expect(of('sms', 'failed', 1)).toBe(true);
  expect(of('sms', 'failed', 2)).toBe(false);
  expect(of('sms', 'queued', 0)).toBe(false);
  expect(of('sms', 'success', 2, AT)).toBe(false);
  expect(of('inbox', 'success', 0, AT)).toBe(false);
});

it('[AC-F1-10q-UNIT#9] 列表与总数在同一个 repeatable read 只读事务里先后读完；页码越过末页时 items 为空、total 仍是真实总数', async () => {
  const { db, queries } = scripted(false, []);
  await expect(listAdminNotifyLogs(db, APP, { ...WINDOW, page: 9 })).resolves.toEqual({
    items: [],
    page: 9,
    page_size: 20,
    total: 21,
  });
  const [window, begin, list, count, commit, ...rest] = queries;
  expect(window?.text).toContain('AS refused');
  expect(begin?.text).toBe('start transaction isolation level repeatable read read only');
  expect(list?.text).toMatch(/^select "id", .* limit \$4 offset \$5$/);
  expect(count?.text).toMatch(/^select count\(\*\) as "total" from "app"."notify_logs"/);
  expect(commit?.text).toBe('commit');
  expect(rest).toEqual([]);
  // One connection from the first statement of the transaction to the last.
  expect(new Set([begin, list, count, commit].map((query) => query?.connection)).size).toBe(1);
});
