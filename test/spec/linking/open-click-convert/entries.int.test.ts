import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createContentReader } from '../../../../apps/api/src/modules/content/index.ts';
import { seedConfig } from '../../content/config/kit.ts';
import { bodyOf, cardWith, expectShared, sharesHarness } from '../shares/kit.ts';
import * as shop from '../shop-open/kit.ts';

const h = sharesHarness({ createTestDatabase, acquireTestRedis });

it('[AC-F1-10kg#34] [BR-ATTR-27] 淘宝进店已开启时，生产环境没有验证路径就不发授权也不转链，测试环境能进店', async () => {
  for (const client of ['ios', 'h5'] as const) {
    const f = await shop.setup(h.db());
    await seedConfig(f.db, f.appId, {
      'shop.entry.enabled.taobao': true,
      'shop.entry.source.taobao': 'dataoke',
      'convert.enabled.taobao': false,
    });
    const config = createContentReader(f);
    const prod = shop.compose(f, { config, appEnv: 'prod' });
    const blocked = async (request: ReturnType<typeof f.request>) => {
      const result = await prod(request);
      await shop.refusal(result, f, 50301, 503);
      await shop.noAuthState(result, f);
      shop.untouched(f);
    };

    await f.bind('unbound');
    await blocked(f.request({ client }));
    await f.setBinding('active');
    const request = f.request({ client });
    await blocked(request);
    const result = await shop.compose(f, { config })(request);
    expect(result).toMatchObject({
      status: 200,
      envelope: {
        code: 0,
        data: { jump: { primary: { value: shop.shopLink(shop.SHOP.shopRef, 'rel-A') } } },
      },
    });
    expect(f.convertShop).toHaveBeenCalledTimes(1);
    // 同一店铺已有缓存时，生产环境仍要先检查跳转路径。
    f.shopOf.mockClear();
    f.convertShop.mockClear();
    await blocked(f.request({ client }));
  }
});

it('[AC-F1-10kg#35] [BR-PROD-10] 旧配置关闭了京东和拼多多转链，两个平台仍能生成本人的分享链接', async () => {
  const tenant = await h.tenant();
  const rows = await h
    .db()
    .updateTable('config_items')
    .set({ value: JSON.stringify(false) })
    .where('app_id', '=', tenant.appId)
    .where('key', 'in', ['convert.enabled.jd', 'convert.enabled.pdd'])
    .returning('value')
    .execute();
  expect(rows).toEqual([{ value: false }, { value: false }]);

  const user = await tenant.user();
  for (const platform of ['jd', 'pdd'] as const) {
    const card = cardWith(await user.search(platform), true);
    h.clearObservations();
    const data = await expectShared(await user.share(bodyOf(card)));
    expect(h.converts().map(({ identity }) => identity.claims.promotionSlot)).toEqual([
      tenant.pid(platform, 'share'),
    ]);
    const { links } = await h.persisted(tenant.appId);
    expect(links.find((row) => row.link_id === data.link_id)).toMatchObject({
      platform,
      user_id: user.uid,
      pid_scene: 'share',
    });
  }
}, 120_000);
