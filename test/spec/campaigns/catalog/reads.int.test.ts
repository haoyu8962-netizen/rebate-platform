import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import {
  createCampaignOf,
  createCampaignReads,
} from '../../../../apps/api/src/modules/catalog/campaigns/calendar.ts';
import { day, fixture, invalid, start, useDb, venue } from './kit.ts';

const db = useDb(createTestDatabase);
function setup() {
  const f = fixture(db());
  const reads = createCampaignReads(f);
  return { ...f, reads };
}
it('[AC-B1-38#110] 跨北京午夜计入两日，结束恰逢零点不计新日，保留零场日', async () => {
  const f = setup();
  const midnight = new Date('2026-03-02T00:00:00+08:00');
  const cross = await f.seed({ end_at: new Date(midnight.getTime() + 1) });
  await f.seed({ platform: 'pdd', end_at: midnight, target_ref: null });
  const { days } = await f.reads.calendar(f.appId, day, '2026-03-03');
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
  expect(ordered.map(({ date, total }) => [date, total])).toEqual([
    [day, 2],
    ['2026-03-02', 1],
    ['2026-03-03', 0],
  ]);
  expect(ordered[0]?.platforms).toEqual(
    expect.arrayContaining([
      { platform: 'jd', count: 1 },
      { platform: 'pdd', count: 1 },
    ]),
  );
  expect(
    (await f.reads.list(f.appId, { date: '2026-03-02' })).items.map((r) => r.campaign_id),
  ).toEqual([cross]);
});
it('[AC-B1-38#111] 起止日均计入四十二天上限，超长或倒序指出两个日期字段', async () => {
  const { reads, appId } = setup();
  expect((await reads.calendar(appId, day, '2026-04-11')).days).toHaveLength(42);
  for (const to of ['2026-04-12', '2026-02-28'])
    await expect(reads.calendar(appId, day, to)).rejects.toMatchObject(
      invalid('date_from', 'date_to'),
    );
});
it('[AC-B1-38#112] 以北京今日为准，前后六十天可查，越界按各接口指出日期字段', async () => {
  const { reads, appId } = setup();
  for (const date of ['2025-12-31', '2026-04-30']) {
    expect((await reads.calendar(appId, date, date)).days).toHaveLength(1);
    expect((await reads.list(appId, { date })).items).toEqual([]);
  }
  for (const date of ['2025-12-30', '2026-05-01']) {
    await expect(reads.calendar(appId, date, date)).rejects.toMatchObject(
      invalid('date_from', 'date_to'),
    );
    await expect(reads.list(appId, { date })).rejects.toMatchObject(invalid('date'));
  }
});
it('[AC-B1-38#113] 日历和列表排除他应用和两类隐藏活动，列表按平台筛选', async () => {
  const f = setup();
  const key = await f.seed();
  await f.seed({ platform: 'pdd', target_ref: null });
  await f.seed({ hidden_reason: 'admin' });
  await f.seed({ hidden_reason: 'text_blocked' });
  await fixture(db()).seed();
  expect((await f.reads.calendar(f.appId, day, day)).days).toMatchObject([{ total: 2 }]);
  expect((await f.reads.list(f.appId, { date: day, platform: 'jd' })).items).toMatchObject([
    { campaign_id: key },
  ]);
});
it('[AC-B1-38#114] 相同开始时间跨页按编号续读，前方插入活动不造成重复或遗漏', async () => {
  const f = setup();
  const later = await f.seed({ start_at: new Date(start.getTime() + 1) });
  const ties = [await f.seed(), await f.seed(), await f.seed()].sort();
  const query = { date: day, limit: 2 };
  const first = await f.reads.list(f.appId, query);
  expect(first.items).toHaveLength(2);
  if (!first.next_cursor) throw new Error('缺少续页游标');
  await f.seed({ start_at: new Date(start.getTime() - 1) });
  const second = await f.reads.list(f.appId, { ...query, cursor: first.next_cursor });
  expect([...first.items, ...second.items].map((r) => r.campaign_id)).toEqual([...ties, later]);
  expect(second.next_cursor).toBeNull();
});
it('[AC-B1-38#115] 更换日期、平台或使用不可解析的游标均指出游标字段', async () => {
  const f = setup();
  await f.seed();
  await f.seed();
  const query = { date: day, platform: 'jd', limit: 1 } as const;
  const { next_cursor: cursor } = await f.reads.list(f.appId, query);
  if (!cursor) throw new Error('缺少续页游标');
  for (const change of [
    { date: '2026-03-02', cursor },
    { platform: 'pdd' as const, cursor },
    { cursor: '!!' },
  ]) {
    await expect(f.reads.list(f.appId, { ...query, ...change })).rejects.toMatchObject(
      invalid('cursor'),
    );
  }
});
it('[AC-B1-38#116] 缓存期内跨过开始与结束瞬间，阶段和会场入口随时钟变化', async () => {
  const f = setup();
  f.switches.set('campaign.open.enabled.jd', true);
  await f.seed();
  const read = async () => (await f.reads.list(f.appId, { date: day })).items;
  f.advance(-1);
  expect(await read()).toMatchObject([{ phase: 'upcoming', openable: false }]);
  f.advance(1);
  expect(await read()).toMatchObject([{ phase: 'ongoing', openable: true }]);
  f.advance(30000);
  expect(await read()).toMatchObject([{ phase: 'ended', openable: false }]);
});
it('[AC-B1-38#117] 进行中无会场或开关非布尔真时不可进入，响应不泄露会场地址和内部字段', async () => {
  const f = setup();
  f.switches.set('campaign.open.enabled.jd', 'true');
  f.switches.set('campaign.open.enabled.pdd', true);
  await f.seed({ source_ref: 'https://origin.invalid/raw' });
  await f.seed({ platform: 'pdd', target_ref: null });
  const page = await f.reads.list(f.appId, { date: day });
  expect(page.items).toMatchObject([{ openable: false }, { openable: false }]);
  expect(JSON.stringify(page)).not.toContain(venue);
  expect(JSON.stringify(page)).not.toContain('origin.invalid');
  for (const row of page.items)
    expect(Object.keys(row).sort()).toEqual([
      'campaign_id',
      'cover_url',
      'end_at',
      'openable',
      'phase',
      'platform',
      'rules',
      'start_at',
      'summary',
      'title',
    ]);
});
it('[AC-B1-38#118] 会场查询只返回本应用可见活动，非 UUID 直接返回空且不查库', async () => {
  const f = fixture(db());
  const of = createCampaignOf(f.db);
  const key = await f.seed();
  expect(await of(f.appId, key)).toMatchObject({ campaignId: key, targetRef: venue });
  expect(await of(fixture(db()).appId, key)).toBeNull();
  expect(await of(f.appId, await f.seed({ hidden_reason: 'admin' }))).toBeNull();
  const query = vi.fn();
  const observed = f.db.withPlugin({
    transformQuery(args) {
      query();
      return args.node;
    },
    transformResult: (args) => Promise.resolve(args.result),
  });
  expect(await createCampaignOf(observed)(f.appId, 'bad-id')).toBeNull();
  expect(query).not.toHaveBeenCalled();
});
