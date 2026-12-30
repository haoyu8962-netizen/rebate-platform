// F1-10q list rule tests (claude-independent): what GET /admin/v1/notify-logs returns — the ten
// fields and nothing else, only the caller's app, created_at in [from, to), the optional filters
// combined with AND, created_at then id descending, page / page_size / total, and `unconfirmed` as
// the server derives it. Rows are written directly into app.notify_logs (kit.ts).
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  ITEM_KEYS,
  OPERATION_ID,
  WINDOW,
  expectList,
  newestFirst,
  normalize,
  operation,
  page,
  seedLogs,
  seedMember,
  setup,
  view,
  type LogRow,
  type LogSeed,
  type Query,
} from './kit.ts';

const h = useHarness();

const FROM = '2026-10-05T10:00:00+08:00';
const TO = '2026-10-05T20:00:00+08:00';
/** The same instants written in UTC. */
const FROM_Z = '2026-10-05T02:00:00Z';
const TO_Z = '2026-10-05T12:00:00.000Z';
const FROM_MS = Date.parse(FROM);
const TO_MS = Date.parse(TO);
const HOUR = 3_600_000;

it('[AC-F1-10q#1] 字段：每条恰为 10 个字段、值与库里一致；没有用户的记录 user_id 为 null；整份响应查不到去重键、短信回执号、应用号、手机号与昵称；响应头 no-store', async () => {
  const s = await setup(h);
  const member = await seedMember(s);
  const rows = await seedLogs(s, [
    { userId: member.id, code: 'WD_SUCCESS', createdAt: new Date('2026-10-08T01:00:00.123Z') },
    {
      code: 'UNION_AUTH_EXPIRING',
      channel: 'sms',
      rowVersion: 2,
      smsBizId: 'nlog-biz-900000001',
      createdAt: new Date('2026-10-08T02:00:00.456Z'),
    },
    {
      userId: member.id,
      code: 'WATCH_DIGEST',
      channel: 'push',
      status: 'suppressed',
      createdAt: new Date('2026-10-08T03:00:00.789Z'),
    },
  ]);
  const response = await s.list();
  const got = await page(response);
  expect((await operation()).operationId).toBe(OPERATION_ID);
  for (const item of got.items) expect(Object.keys(item).sort()).toEqual([...ITEM_KEYS]);
  expect(got.items.map(normalize)).toEqual(newestFirst(rows).map((row) => view(row)));
  expect(got.items.map((item) => item['user_id'])).toEqual([member.id, null, member.id]);
  expect(got.items.map((item) => item['suppress_reason'])).toEqual(['push_disabled', null, null]);
  expect(String(response.headers['cache-control'])).toContain('no-store');
  const text = JSON.stringify(response.json());
  const hidden = [
    ...rows.map((row) => row.dedupe_key),
    'nlog-biz-900000001',
    s.appId,
    member.phone,
    member.phoneHmac,
    member.nickname,
  ];
  for (const value of hidden) expect(text, value).not.toContain(value);
});

it('[AC-F1-10q#2] 应用隔离：别的应用的记录（同模板、同渠道、时间更新）不出现、不计入 total，按它的用户筛选也是空页；别的应用的后台只看到它自己的', async () => {
  const s = await setup(h);
  const other = await setup(h);
  const foreigner = await seedMember(other);
  const own = await seedLogs(s, [
    { createdAt: new Date('2026-10-07T01:00:00Z') },
    { channel: 'push', createdAt: new Date('2026-10-07T02:00:00Z') },
  ]);
  const foreign = await seedLogs(other, [
    { createdAt: new Date('2026-10-07T01:30:00Z') },
    { channel: 'push', userId: foreigner.id, createdAt: new Date('2026-10-07T03:00:00Z') },
    { channel: 'sms', createdAt: new Date('2026-10-07T04:00:00Z') },
  ]);
  await expectList(s, WINDOW, own);
  await expectList(s, { ...WINDOW, channel: 'push' }, [own[1]!]);
  await expectList(s, { ...WINDOW, channel: 'sms' }, []);
  await expectList(s, { ...WINDOW, user_id: foreigner.id }, []);
  await expectList(other, WINDOW, foreign);
});

it('[AC-F1-10q#3] 时间范围按 created_at、含起不含止：恰在 from 的在、早 1 毫秒的不在；恰在 to 的不在、早 1 毫秒的在；+08:00 与 UTC 写法的同一时刻结果相同', async () => {
  const s = await setup(h);
  const rows = await seedLogs(s, [
    { createdAt: new Date(FROM_MS - 1) },
    { createdAt: new Date(FROM_MS) },
    { createdAt: new Date(TO_MS - 1) },
    // Sent inside the window, created at its end: created_at decides.
    { createdAt: new Date(TO_MS), sentAt: new Date(TO_MS - HOUR) },
  ]);
  const inside = [rows[1]!, rows[2]!];
  await expectList(s, { from: FROM, to: TO }, inside);
  await expectList(s, { from: FROM_Z, to: TO_Z }, inside);
  await expectList(s, { from: TO, to: WINDOW.to }, [rows[3]!]);
  await expectList(s, { from: WINDOW.from, to: FROM }, [rows[0]!]);
});

it('[AC-F1-10q#4] 筛选 user_id、code、channel、status 各自生效，同时给取交集；没有命中是空页、total 为 0', async () => {
  const s = await setup(h);
  const a = await seedMember(s);
  const b = await seedMember(s);
  const at = (hours: number) => new Date(FROM_MS + hours * HOUR);
  const rows = await seedLogs(s, [
    { userId: a.id, code: 'WD_SUCCESS', channel: 'inbox', createdAt: at(1) },
    { userId: a.id, code: 'WD_SUCCESS', channel: 'push', createdAt: at(2) },
    { userId: a.id, code: 'WD_FAILED', channel: 'push', status: 'queued', createdAt: at(3) },
    { userId: b.id, code: 'WD_SUCCESS', channel: 'push', createdAt: at(4) },
    { userId: b.id, code: 'WD_FAILED', channel: 'sms', status: 'failed', createdAt: at(5) },
    { code: 'UNION_AUTH_EXPIRING', channel: 'sms', createdAt: at(6) },
    { userId: a.id, channel: 'push', status: 'suppressed', createdAt: at(7) },
    // Outside the window of the last case only.
    { userId: a.id, code: 'WD_SUCCESS', channel: 'push', createdAt: at(30) },
  ]);
  const pick = (...indexes: number[]): LogRow[] => indexes.map((index) => rows[index]!);
  const cases: [Query, LogRow[]][] = [
    [{ user_id: a.id }, pick(0, 1, 2, 6, 7)],
    [{ user_id: b.id }, pick(3, 4)],
    [{ code: 'WD_FAILED' }, pick(2, 4)],
    [{ code: 'UNION_AUTH_EXPIRING' }, pick(5)],
    [{ code: 'WATCH_DIGEST' }, []],
    [{ channel: 'inbox' }, pick(0)],
    [{ channel: 'push' }, pick(1, 2, 3, 6, 7)],
    [{ channel: 'sms' }, pick(4, 5)],
    [{ status: 'queued' }, pick(2)],
    [{ status: 'success' }, pick(0, 1, 3, 5, 7)],
    [{ status: 'failed' }, pick(4)],
    [{ status: 'suppressed' }, pick(6)],
    [{ user_id: a.id, channel: 'push' }, pick(1, 2, 6, 7)],
    [{ user_id: a.id, channel: 'sms' }, []],
    [{ user_id: a.id, code: 'WD_SUCCESS', channel: 'push', status: 'success' }, pick(1, 7)],
  ];
  for (const [filters, expected] of cases) await expectList(s, { ...WINDOW, ...filters }, expected);
  const every = { user_id: a.id, code: 'WD_SUCCESS', channel: 'push', status: 'success' };
  await expectList(s, { from: FROM, to: TO, ...every }, pick(1));
});

it('[AC-F1-10q#5] 排序与翻页：created_at 倒序、同一时刻按 id 倒序；12 条同一时刻的记录按每页 3 条、5 条翻完恰好是全集，不重不漏；每页 page / page_size / total 照实，最后一页之后是空页', async () => {
  const s = await setup(h);
  const tie = new Date('2026-10-06T04:00:00Z');
  const rows = await seedLogs(s, [
    { createdAt: new Date(tie.getTime() - 1) },
    ...Array.from({ length: 12 }, (): LogSeed => ({ createdAt: tie })),
    { createdAt: new Date(tie.getTime() + 1) },
  ]);
  const order = newestFirst(rows).map((row) => row.id);
  for (const size of [3, 5]) {
    const pages = Math.ceil(order.length / size);
    const seen: unknown[] = [];
    for (let number = 1; number <= pages; number += 1) {
      const query = { ...WINDOW, page: String(number), page_size: String(size) };
      const { items, ...rest } = await page(await s.list(query));
      expect(rest).toEqual({ page: number, page_size: size, total: order.length });
      seen.push(...items.map((item) => item['id']));
    }
    expect(seen, `page_size ${size}`).toEqual(order);
    const past = { ...WINDOW, page: String(pages + 1), page_size: String(size) };
    expect(await page(await s.list(past))).toEqual({
      items: [],
      page: pages + 1,
      page_size: size,
      total: order.length,
    });
  }
});

it('[AC-F1-10q#6] 页长：不带 page / page_size 时是第 1 页、每页 20 条；page_size 200 一页取 200 条，第 2 页取剩下的 1 条；total 按筛选后的全集计', async () => {
  const s = await setup(h);
  const base = Date.parse('2026-10-06T04:00:00Z');
  const rows = await seedLogs(
    s,
    Array.from({ length: 201 }, (_, index): LogSeed => ({
      createdAt: new Date(base - index * 1000),
      channel: index < 30 ? 'push' : 'inbox',
    })),
  );
  const order = newestFirst(rows).map((row) => row.id);
  const idsOf = (items: readonly Record<string, unknown>[]) => items.map((item) => item['id']);
  const first = await page(await s.list());
  expect([first.page, first.page_size, first.total]).toEqual([1, 20, 201]);
  expect(idsOf(first.items)).toEqual(order.slice(0, 20));
  const largest = await page(await s.list({ ...WINDOW, page_size: '200' }));
  expect([largest.page_size, largest.total]).toEqual([200, 201]);
  expect(idsOf(largest.items)).toEqual(order.slice(0, 200));
  const rest = await page(await s.list({ ...WINDOW, page: '2', page_size: '200' }));
  expect(idsOf(rest.items)).toEqual(order.slice(200));
  const filtered = await page(await s.list({ ...WINDOW, channel: 'push', page: '2' }));
  expect(filtered.total).toBe(30);
  expect(idsOf(filtered.items)).toEqual(order.slice(20, 30));
});

const SENT = new Date('2026-10-09T01:00:05Z');
const UNCONFIRMED: readonly (readonly [LogSeed, boolean])[] = [
  // Handed to the push channel, no result yet.
  [{ channel: 'push', status: 'queued', rowVersion: 1 }, true],
  [{ channel: 'push', status: 'queued', rowVersion: 2 }, true],
  [{ channel: 'push', status: 'queued', rowVersion: 0 }, false],
  [{ channel: 'push', status: 'success', rowVersion: 1 }, false],
  [{ channel: 'push', status: 'failed', rowVersion: 1 }, false],
  [{ channel: 'push', status: 'suppressed', rowVersion: 1 }, false],
  // An SMS claimed for sending without a result.
  [{ channel: 'sms', status: 'failed', rowVersion: 1, sentAt: null }, true],
  [{ channel: 'sms', status: 'failed', rowVersion: 1, sentAt: SENT }, false],
  [{ channel: 'sms', status: 'failed', rowVersion: 0, sentAt: null }, false],
  [{ channel: 'sms', status: 'failed', rowVersion: 2, sentAt: null }, false],
  [{ channel: 'sms', status: 'queued', rowVersion: 1 }, false],
  [{ channel: 'sms', status: 'success', rowVersion: 1 }, false],
  // Never for the inbox.
  [{ channel: 'inbox', status: 'queued', rowVersion: 1 }, false],
  [{ channel: 'inbox', status: 'failed', rowVersion: 1, sentAt: null }, false],
];

it('[AC-F1-10q#7] unconfirmed 由服务端推导：推送 queued 且 row_version ≥ 1、短信 failed 且 sent_at 为空且 row_version = 1 为 true；各自相邻的取值与站内信都为 false；status 原样返回', async () => {
  const s = await setup(h);
  const rows = await seedLogs(
    s,
    UNCONFIRMED.map(([seed]) => seed),
  );
  const got = await page(await s.list());
  expect(got.total).toBe(rows.length);
  const byId = new Map(got.items.map((item) => [item['id'], normalize(item)]));
  rows.forEach((row, index) => {
    const [seed, unconfirmed] = UNCONFIRMED[index]!;
    expect(byId.get(row.id), JSON.stringify(seed)).toEqual(view(row, unconfirmed));
  });
});
