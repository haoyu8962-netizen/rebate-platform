import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import { JOB_QUEUE, type JobQueue } from '../../../../apps/api/src/modules/platform/index.ts';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  DAY,
  MIN,
  NOW_MS,
  fields,
  iso,
  ok,
  received,
  setup,
  windows,
  type Created,
  type Limits,
  type Scenario,
} from '../manual-sync/kit.ts';
import { capture } from '../attribution/kit.ts';
import { account } from '../wiring/db-kit.ts';
import { worker } from './worker-kit.ts';

const h = useHarness();
const timeout = 60_000;
const fullRangeTimeout = 180_000;
const earliest = NOW_MS - 90 * DAY;

function progress(s: Scenario) {
  return h.db
    .selectFrom('order_sync_request_windows')
    .selectAll()
    .where('app_id', '=', s.appId)
    .orderBy('window_start')
    .execute();
}

async function queued(s: Scenario) {
  const result = await sql<{
    payload: { sync_id: string; sync_seq: number; window_start: string; window_end: string };
  }>`select data->'payload' as payload from pgboss.job
      where name = 'order-sync' and data->'payload'->>'app_id' = ${s.appId}
      order by data->'payload'->>'window_start'`.execute(h.db);
  return result.rows.map((row) => row.payload);
}

it(
  '[AC-B1-08zzm#7] 淘宝从最早可查时刻到现在应完整受理，每窗一个任务，投递中断应全部回滚、可原样重提',
  async () => {
    const s = await setup(h);
    const acc = await account(h.db, { app_id: s.appId, platform: 'taobao' });
    const limits = await ok<Limits>(await s.limits(), 'limits');
    const from = limits.items.find((item) => item.platform === 'taobao')!.earliest_from;
    const body = { platform: 'taobao', from, to: iso(NOW_MS) };
    const queue = s.f.app.get<JobQueue>(JOB_QUEUE);
    vi.mocked(queue.send).mockRestore();
    const send = queue.send.bind(queue);
    let dispatched = 0;
    const interrupted = vi.spyOn(queue, 'send').mockImplementation(async (...args) => {
      if (args[0] === 'order-sync' && ++dispatched === 4) {
        throw new Error('synthetic interruption');
      }
      return send(...args);
    });
    const failed = await s.post(body);
    interrupted.mockRestore();
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect(dispatched).toBeGreaterThanOrEqual(4);
    expect(await s.rows()).toEqual([]);
    expect(await progress(s)).toEqual([]);
    expect(await queued(s)).toEqual([]);

    const created = await ok<Created>(await s.post(body), 'create');
    expect(created).toMatchObject({ status: 'queued', reused: false });
    expect(await s.rows()).toMatchObject([{ id: created.sync_id, status: 'queued' }]);
    const rows = await progress(s);
    const jobs = await queued(s);
    const cap = 20 * MIN;
    expect(rows).toHaveLength(Math.ceil((NOW_MS - Date.parse(from)) / cap));
    expect(jobs).toHaveLength(rows.length);
    const expected = rows.map((row, i) => ({
      sync_id: created.sync_id,
      sync_seq: row.seq,
      union_account_id: acc.id,
      window_start: iso(Date.parse(from) + i * cap),
      window_end: iso(Math.min(Date.parse(from) + (i + 1) * cap, NOW_MS)),
    }));
    expect(jobs).toMatchObject(expected);
    expect(rows).toMatchObject(
      expected.map((job) => ({
        sync_id: job.sync_id,
        union_account_id: job.union_account_id,
        status: 'queued',
        window_start: new Date(job.window_start),
        window_end: new Date(job.window_end),
      })),
    );
  },
  fullRangeTimeout,
);

it.each(['taobao', 'pdd'] as const)(
  '[AC-B1-08zzm#8] %s 结束时间在未来应受理，最后一窗止于受理时刻',
  async (platform) => {
    const s = await setup(h);
    await account(h.db, { app_id: s.appId, platform });
    const from = NOW_MS - 34 * MIN;
    const body = { platform, from: iso(from), to: iso(NOW_MS + 8 * MIN) };
    await ok<Created>(await s.post(body), 'create');
    const split = from + (platform === 'taobao' ? 20 : 30) * MIN;
    const expected = [
      [from, split],
      [split, NOW_MS],
    ];
    expect(windows(s.jobs()).map(({ start, end }) => [start, end])).toEqual(expected);
    const spans = (await progress(s)).map((r) => [
      r.window_start?.getTime(),
      r.window_end?.getTime(),
    ]);
    expect(spans).toEqual(expected);
  },
  timeout,
);

it.each([0, 1])(
  '[AC-B1-08zzm#9] 起点在受理时刻后 %i 分钟，无可查区间应返回 20001 且只标 to，不建请求和任务',
  async (offset) => {
    const s = await setup(h);
    await account(h.db, { app_id: s.appId, platform: 'taobao' });
    const body = {
      platform: 'taobao',
      from: iso(NOW_MS + offset * MIN),
      to: iso(NOW_MS + 5 * MIN),
    };
    await fields(await s.post(body), 'create', ['to']);
    expect(await s.rows()).toEqual([]);
    expect(await progress(s)).toEqual([]);
    expect(s.jobs()).toEqual([]);
  },
  timeout,
);

it.each(['taobao', 'pdd'] as const)(
  '[AC-B1-08zzm#10] %s 执行时首窗部分超出 90 天，应只收进起点，保留终点和余窗，完成后可核对调整',
  async (platform) => {
    const s = await setup(h);
    const acc = await account(h.db, { app_id: s.appId, platform });
    const cap = (platform === 'taobao' ? 20 : 30) * MIN;
    const end = earliest + cap + 8 * MIN;
    await ok<Created>(await s.post({ platform, from: iso(earliest), to: iso(end) }), 'create');
    const w = await worker(h.db, acc, s.f.clock);
    w.clock.advanceMs(5 * MIN);
    const earliestAtRun = w.clock.now().getTime() - 90 * DAY;
    w.reply(
      platform === 'taobao'
        ? { code: 0, data: { has_next: false, results: { publisher_order_dto: [] } } }
        : { order_list_get_response: { order_list: [] } },
    );
    for (const { sent } of windows(s.jobs())) {
      expect(await capture(() => w.handle(received(sent)))).toMatchObject({ ok: true });
    }
    const spans = w.network.mock.calls.map(([url, init]) => {
      if (platform === 'pdd') {
        const body = JSON.parse(String(init?.body)) as {
          start_update_time: number;
          end_update_time: number;
        };
        return [body.start_update_time * 1000, body.end_update_time * 1000];
      }
      const params = new URL(String(url)).searchParams;
      const time = (key: string) => {
        const raw = params.get(key);
        expect(raw).toBeTypeOf('string');
        return Date.parse(String(raw).replace(' ', 'T') + '+08:00');
      };
      return [time('startTime'), time('endTime'), params.get('orderScene')] as const;
    });
    expect(spans).toHaveLength(platform === 'taobao' ? 4 : 2);
    const start = spans[0]![0]!;
    expect(start).toBeGreaterThan(earliest);
    expect(start).toBeGreaterThanOrEqual(earliestAtRun);
    expect(start).toBeLessThan(earliest + cap);
    expect(spans[0]![1]).toBe(earliest + cap);
    if (platform === 'taobao') {
      expect(spans).toEqual([
        [start, earliest + cap, '2'],
        [start, earliest + cap, '1'],
        [earliest + cap, end, '2'],
        [earliest + cap, end, '1'],
      ]);
    } else {
      expect(spans.slice(1)).toEqual([[earliest + cap, end]]);
    }
    const rows = await s.rows();
    expect(rows).toMatchObject([{ status: 'done', finished_at: w.clock.now() }]);
    const evidence = [rows[0]!.error, rows[0]!.from?.toISOString(), ...w.lines].join(' ');
    const adjusted = /收进|收起点|调整|截断|缩短|后移|clamp|adjust|trim|clip|trunc|shift/i;
    expect(adjusted.test(evidence) || evidence.includes(iso(start))).toBe(true);
  },
  timeout,
);

it(
  '[AC-B1-08zzm#11] 淘宝执行时整窗超出 90 天应将请求记为失败',
  async () => {
    const s = await setup(h);
    const acc = await account(h.db, { app_id: s.appId, platform: 'taobao' });
    const body = { platform: 'taobao', from: iso(earliest), to: iso(earliest + 5 * MIN) };
    await ok<Created>(await s.post(body), 'create');
    const w = await worker(h.db, acc, s.f.clock);
    w.clock.advanceMs(6 * MIN);
    w.reply({ code: 0, data: { has_next: false } });
    await expect(w.handle(received(s.jobs()[0]!))).resolves.toBeUndefined();
    expect(await s.rows()).toMatchObject([{ status: 'failed', finished_at: w.clock.now() }]);
  },
  timeout,
);
