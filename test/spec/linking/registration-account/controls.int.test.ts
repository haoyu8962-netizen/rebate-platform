import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter, UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { storeConfig } from '../convert-off-reason/kit.ts';
import { COUPON_CLICK_URL, promotion, SHARE_SWITCH } from '../promo-url/kit.ts';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { bodyOf, expectRefused, expectShared } from '../shares/kit.ts';
import { register, setup, snapshot, source } from './accounts.ts';
import {
  boundPlatforms,
  changedPrice,
  platforms,
  registration,
  routes,
  run,
  sentPid,
  shareSource,
  success,
} from './requests.ts';
import { rotation } from './rotation.ts';

const env = environment({ createTestDatabase, acquireTestRedis });

it.each(platforms.flatMap((platform) => routes.map((route) => ({ platform, route }))))(
  '[AC-B1-06zt#16] 对照 $platform 单账号搜索卡与 $route 的登记位一致',
  async ({ platform, route }) => {
    const f = await setup(env, platform, 'active', true);
    snapshot((await source(f)).link, f.uid, f.a.pid);
    await registration(f, route);
  },
  60_000,
);

it('[AC-B1-06zt#17] 对照 淘宝单账号打开自己的分享链接重新登记自购位', async () => {
  await registration(await setup(env, 'taobao', 'active', true), 'open', true);
}, 60_000);

it.each(boundPlatforms)(
  '[AC-B1-06zt#18] 对照 %s 游客卡登记最早的 A 位，绑定 B 的用户认领时保留 A 位',
  async (platform) => {
    const f = await setup(env, platform);
    const link = await register(f, 'search', true);
    snapshot(link, null, f.a.pid);
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(sentPid(f, data)).toBe(f.b.pid);
      snapshot(await stored(f.db, link.link_id), f.uid, f.a.pid);
    });
  },
  60_000,
);

it.each(platforms)(
  '[AC-B1-06zt#19] 对照 %s 已有本人链接换位后仍可打开，保留历史快照',
  async (platform) => {
    const f = await setup(env, platform, 'active', true);
    const { link } = await source(f);
    snapshot(link, f.uid, f.a.pid);
    const next = await f.replace();
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(sentPid(f, data)).toBe(next);
      expect(await stored(f.db, link.link_id)).toEqual(link);
    });
  },
  60_000,
);

it.each(['taobao', 'jd'] as const)(
  '[AC-B1-06zt#20] 对照 %s 他人打开分享链接变价，续期沿用分享者原快照',
  async (platform) => {
    const f = await setup(env, platform, 'active', true);
    const link = await changedPrice(f, await shareSource(f, true));
    expect(link.user_id).not.toBe(f.uid);
    const next = await f.replace(link.pid!);
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(sentPid(f, data)).toBe(next);
      expect(data.price_changed).toBe(true);
      expect(data.new_link_id).toEqual(expect.any(String));
      expect(data.new_link_id).not.toBe(link.link_id);
      const row = await stored(f.db, data.new_link_id!);
      snapshot(row, link.user_id, link.pid, 'share');
      expect(row.identity_snapshot).toEqual(link.identity_snapshot);
    });
  },
  60_000,
);

it('[AC-B1-06zt#21] 对照 京东优先用启用最早的自购位，即使所属账号登记较晚', async () => {
  const f = await setup(env, 'jd');
  await f.replace();
  expect((await f.active('self_buy'))[0]).toEqual(f.b);
  snapshot((await source(f)).link, f.uid, f.b.pid);
  await registration(f, 'convert');
}, 60_000);

it.each([
  { platform: 'taobao', single: true },
  { platform: 'taobao', single: false },
  { platform: 'jd', single: true },
  { platform: 'jd', single: false },
] as const)(
  '[AC-B1-06zt#22] 对照 $platform 单账号 $single 生成分享按实际转链的分享位登记',
  async ({ platform, single }) => {
    const f = await setup(env, platform, 'active', single);
    const a = (await f.active('share'))[0]!;
    const b = single ? a : await f.addSlot(f.b.union_account_id, 'share');
    if (!single) {
      expect(a.pid).not.toBe(b.pid);
      expect(await f.active('share')).toEqual([a, b]);
    }
    if (platform === 'taobao') await storeConfig(f.db, f.appId, SHARE_SWITCH, false);
    const { card } = await source(f);
    const convert = vi.mocked(DemoUnionAdapter.prototype.convert).mockClear();
    if (platform === 'taobao') convert.mockResolvedValueOnce(promotion());
    const data = await expectShared(await f.user.share(bodyOf(card)));
    const pid = platform === 'taobao' ? b.pid : a.pid;
    expect(convert.mock.calls.map(([, identity]) => identity.claims.promotionSlot)).toEqual([pid]);
    snapshot(await stored(f.db, data.link_id), f.uid, pid, 'share');
  },
  60_000,
);

it.each(routes)(
  '[AC-B1-06zt#23] 对照 京东 %s 途中换位，登记位与发出的位一致',
  async (route) => {
    await rotation(env, 'jd', route);
  },
  60_000,
);

it.each([50303, 30111])(
  '[AC-B1-06zt#24] 对照 拼多多换位后打开返回 %i，失败日志记原快照位',
  async (code) => {
    const f = await setup(env, 'pdd', 'active', true);
    const { link } = await source(f);
    snapshot(link, f.uid, f.a.pid);
    const next = await f.replace();
    if (code === 30111) env.h.refusePddFiling();
    else env.h.failConvert(new UnionError('upstream_rejected', 'synthetic failure', 'pdd'));
    await run(f, 'open', link, async (send) => {
      await expectRefused(await send(), code === 30111 ? 422 : 503, code);
      if (code === 50303) expect(env.h.converts()[0]?.identity.claims.promotionSlot).toBe(next);
      expect(await f.logs('open')).toMatchObject([
        { link_id: link.link_id, result_code: code, pid: f.a.pid },
      ]);
    });
  },
  60_000,
);

it('[AC-B1-06zt#25] 对照 淘宝换位后仍走已存推广链接，日志记原快照位', async () => {
  const f = await setup(env, 'taobao', 'active', true);
  const { link } = await source(f);
  snapshot(link, f.uid, f.a.pid);
  await f.db
    .updateTable('links')
    .set({ promo_url: COUPON_CLICK_URL, promo_url_fetched_at: f.clock.now() })
    .where('link_id', '=', link.link_id)
    .execute();
  await f.replace();
  await run(f, 'open', link, async (send) => {
    const data = await success('open', await send());
    expect(data.jump.primary.sdk).toMatchObject({ open_by: 'url', url: COUPON_CLICK_URL });
    expect(await f.logs('open')).toMatchObject([{ result_code: 0, pid: f.a.pid }]);
  });
}, 60_000);

it('[AC-B1-06zt#27] 对照 淘宝单账号 Agent 卡用同一 Agent 位登记并打开', async () => {
  const f = await setup(env, 'taobao', 'active', true);
  const agent = await f.addSlot(f.a.union_account_id, 'agent');
  const link = await register(f, 'agent');
  snapshot(link, f.uid, agent.pid, 'agent');
  await run(f, 'open', link, async (send) => {
    expect(sentPid(f, await success('open', await send()))).toBe(agent.pid);
  });
}, 60_000);

it.each(['登记前', '登记后'])(
  '[AC-B1-06zt#28] 对照 京东 convert %s失败，未登记记空、已登记回滚记快照位',
  async (stage) => {
    const f = await setup(env, 'jd', 'active', true);
    const { link } = await source(f);
    const before = await f.links();
    const early = stage === '登记前';
    const error = new UnionError('upstream_rejected', 'synthetic rejection', 'jd');
    if (early) vi.mocked(DemoUnionAdapter.prototype.getItem).mockRejectedValueOnce(error);
    else env.h.failConvert(error);
    await run(f, 'convert', link, async (send) => {
      const code = early ? 30143 : 50303;
      await expectRefused(await send(), early ? 422 : 503, code);
      expect(await f.links()).toEqual(before);
      expect(env.h.converts()).toHaveLength(early ? 0 : 1);
      expect(await f.logs('convert')).toMatchObject([
        { result_code: code, link_id: null, pid: early ? null : f.a.pid },
      ]);
    });
  },
  60_000,
);
