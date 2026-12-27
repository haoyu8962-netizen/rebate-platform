import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createCampaignCollector } from '../../../../apps/api/src/modules/catalog/campaigns/collect.ts';
import type { UnionActivity } from '../../../../apps/api/src/modules/union/index.ts';
import { useDb, fixture, start, end, venue } from '../catalog/kit.ts';

const db = useDb(createTestDatabase);
for (const [title, fails] of [
  ['[AC-B1-38#301] 接手者成功后旧采集返回旧数据不改活动与调度', false],
  ['[AC-B1-38#302] 接手者成功后旧采集失败不改活动与调度', true],
] as const) {
  it(title, async () => {
    const f = fixture(db());
    f.switches.set('campaign.collect.enabled.jd', true);
    const item: UnionActivity = {
      activityId: '123',
      title: '新场次',
      summary: null,
      rules: null,
      coverUrl: null,
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      targetRef: venue,
    };
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const listActivities = vi
      .fn(async () => [item])
      .mockImplementationOnce(async () => {
        const stale = [{ ...item, title: '旧场次' }];
        entered.resolve();
        await release.promise;
        if (fails) throw new Error('旧请求失败');
        return stale;
      });
    const run = () =>
      createCampaignCollector({
        ...f,
        adapter: () => ({ listActivities }),
        logger: { warn: vi.fn() },
      }).runDue([f.appId]);
    const state = () =>
      db()
        .selectFrom('campaign_collect_states')
        .selectAll()
        .where('app_id', '=', f.appId)
        .where('platform', '=', 'jd')
        .executeTakeFirstOrThrow();
    const old = run();
    try {
      await Promise.race([
        entered.promise,
        old.then(() => {
          throw new Error('旧任务未停在采集接口');
        }),
      ]);
      expect(await state()).toMatchObject({ last_started_at: start, last_success_at: null });
      f.advance(30 * 60000);
      await run();
      expect(listActivities).toHaveBeenCalledTimes(2);
      const saved = await state();
      const rows = await f.rows();
      expect(saved).toMatchObject({
        last_started_at: f.clock.now(),
        last_success_at: f.clock.now(),
        last_error_code: null,
        last_item_count: 1,
      });
      expect(rows).toMatchObject([{ title: item.title }]);
      f.advance(60000);
      release.resolve();
      await old;
      expect(await state()).toEqual(saved);
      expect(await f.rows()).toEqual(rows);
    } finally {
      release.resolve();
      await old;
    }
  });
}
