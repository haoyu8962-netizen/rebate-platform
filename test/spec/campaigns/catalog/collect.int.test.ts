import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createCampaignCollector } from '../../../../apps/api/src/modules/catalog/campaigns/collect.ts';
import type { UnionActivity } from '../../../../apps/api/src/modules/union/index.ts';
import { useDb, fixture, start, end, venue } from './kit.ts';

const db = useDb(createTestDatabase);
const interval = 6 * 3600000;
const lease = 30 * 60000;
const enabled = 'campaign.collect.enabled.jd';
const item: UnionActivity = {
  activityId: '123',
  title: '春季场',
  summary: '合成简介',
  rules: '合成规则',
  coverUrl: 'https://cover.invalid/1',
  startAt: start.toISOString(),
  endAt: end.toISOString(),
  targetRef: venue,
};
function setup() {
  const f = fixture(db());
  f.switches.set(enabled, true);
  const jd = vi.fn<() => Promise<readonly UnionActivity[]>>().mockResolvedValue([item]);
  const pdd = vi
    .fn<() => Promise<readonly UnionActivity[]>>()
    .mockResolvedValue([{ ...item, targetRef: 'tmc:123' }]);
  const warn = vi.fn();
  const worker = () =>
    createCampaignCollector({
      ...f,
      adapter: (platform) =>
        platform === 'jd'
          ? { listActivities: jd }
          : platform === 'pdd'
            ? { listActivities: pdd }
            : {},
      logger: { warn },
    });
  const collector = worker();
  const run = () => collector.runDue([f.appId]);
  const state = () =>
    db()
      .selectFrom('campaign_collect_states')
      .selectAll()
      .where('app_id', '=', f.appId)
      .where('platform', '=', 'jd')
      .executeTakeFirstOrThrow();
  return { ...f, jd, pdd, warn, worker, run, state };
}

it('[AC-B1-38#101] 缺失、读取失败和非布尔真值均不调用采集接口', async () => {
  for (const value of [undefined, false, null, 'true', 1, new Error('配置不可用')]) {
    const f = setup();
    if (value === undefined) f.switches.delete(enabled);
    else f.switches.set(enabled, value);
    await f.run();
    expect(f.jd).not.toHaveBeenCalled();
  }
});
it('[AC-B1-38#102] 两个独立采集器同时认领同一应用平台仅调用一次', async () => {
  const f = setup();
  await Promise.all([f.run(), f.worker().runDue([f.appId])]);
  expect(f.jd).toHaveBeenCalledTimes(1);
  expect(await f.rows()).toHaveLength(1);
});
it('[AC-B1-38#103] 成功满六小时才再次采集，同来源更新原行且内容未变不改更新时间', async () => {
  const f = setup();
  await f.run();
  const [first] = await f.rows();
  expect(first).toMatchObject({ source: 'api', source_ref: item.activityId });
  f.advance(interval - 1);
  await f.run();
  expect(f.jd).toHaveBeenCalledTimes(1);
  f.advance(1);
  await f.run();
  expect(f.jd).toHaveBeenCalledTimes(2);
  expect(await f.rows()).toMatchObject([
    { id: first?.id, updated_at: first?.updated_at, last_seen_at: f.clock.now() },
  ]);
});
it('[AC-B1-38#104] 采集失败记错误并保留半小时租约，重试成功清除错误', async () => {
  const f = setup();
  f.jd.mockRejectedValueOnce(new Error('模拟服务失败'));
  await f.run();
  expect((await f.state()).last_error_code).toEqual(expect.stringMatching(/.+/u));
  expect(f.warn).toHaveBeenCalled();
  f.advance(lease - 1);
  await f.run();
  expect(f.jd).toHaveBeenCalledTimes(1);
  f.advance(1);
  await f.run();
  expect(f.jd).toHaveBeenCalledTimes(2);
  expect(await f.state()).toMatchObject({
    last_error_code: null,
    last_success_at: f.clock.now(),
    last_item_count: 1,
  });
});
it('[AC-B1-38#105] 京东失败不妨碍拼多多入库', async () => {
  const f = setup();
  f.switches.set('campaign.collect.enabled.pdd', true);
  f.jd.mockRejectedValue(new Error('模拟失败'));
  await f.run();
  expect(f.jd).toHaveBeenCalledOnce();
  expect(await f.rows()).toMatchObject([{ platform: 'pdd', source_ref: '123' }]);
});
it('[AC-B1-38#106] 人工维护的文字和隐藏状态保留，时间、封面与会场随采集更新', async () => {
  const f = setup();
  const kept = {
    title: '人工标题',
    summary: '人工简介',
    rules: '人工规则',
    hidden_reason: 'admin',
    curated: true,
  };
  const key = await f.seed({
    ...kept,
    source_ref: item.activityId,
    start_at: new Date(start.getTime() - 60000),
    end_at: start,
    target_ref: null,
    cover_url: null,
  });
  await f.run();
  expect(await f.rows()).toMatchObject([
    { ...kept, id: key, start_at: start, end_at: end, cover_url: item.coverUrl, target_ref: venue },
  ]);
});
it('[AC-B1-38#107] 标题、简介或规则命中禁售词自动隐藏，后续文字合规则恢复', async () => {
  const f = setup();
  const fields = ['title', 'summary', 'rules'] as const;
  const clean = fields.map((_, i) => ({
    ...item,
    activityId: String(i + 1),
  }));
  f.jd
    .mockResolvedValueOnce(
      fields.map((field, i) => ({ ...item, activityId: String(i + 1), [field]: '合成电 子烟' })),
    )
    .mockResolvedValue(clean);
  await f.run();
  expect((await f.rows()).map((r) => r.hidden_reason)).toEqual([
    'text_blocked',
    'text_blocked',
    'text_blocked',
  ]);
  f.advance(interval);
  await f.run();
  expect((await f.rows()).map((r) => r.hidden_reason)).toEqual([null, null, null]);
});
it('[AC-B1-38#108] 下个窗口未返回的活动继续保留且可见', async () => {
  const f = setup();
  await f.run();
  f.jd.mockResolvedValue([]);
  f.advance(interval);
  await f.run();
  expect(f.jd).toHaveBeenCalledTimes(2);
  expect(await f.rows()).toMatchObject([{ source_ref: '123', hidden_reason: null }]);
});
it('[AC-B1-38#109] 同平台同来源在各应用独立认领和写入', async () => {
  const a = setup(),
    b = setup();
  b.jd.mockResolvedValue([{ ...item, title: '另一应用' }]);
  await a.worker().runDue([a.appId, b.appId]);
  expect(await b.rows()).toEqual([]);
  await b.run();
  expect(await a.rows()).toMatchObject([{ title: item.title }]);
  expect(await b.rows()).toMatchObject([{ title: '另一应用' }]);
});
