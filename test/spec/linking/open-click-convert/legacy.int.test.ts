import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createContentReader } from '../../../../apps/api/src/modules/content/index.ts';
import { createLinkRegistration } from '../../../../apps/api/src/modules/linking/index.ts';
import { seedConfig } from '../../content/config/kit.ts';
import { CONNECTED, LEGACY_ITEMS, LEGACY_ROWS } from '../../content/no-core-switch/legacy.ts';
import { databaseFixture } from '../open-requote/kit.ts';
import { compose, setup, success } from '../open-taobao/kit.ts';
import { COUPON_CLICK_URL, promotion } from '../promo-url/kit.ts';
import { fixture, input, stored } from '../register/kit.ts';
import * as shop from '../shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);

it('[AC-F1-10kg#14] [BR-PROD-10] 库里写着关闭转链和维护中，淘宝、京东、拼多多仍能购买', async () => {
  for (const platform of CONNECTED) {
    const f = await setup(database(), 'detail', platform);
    await seedConfig(f.db, f.appId, LEGACY_ROWS);
    if (platform === 'taobao') {
      await f.bind('active');
      f.convert.mockResolvedValue(promotion());
    }
    const data = success(await compose(f)(f.request({ client: 'h5' })));
    expect(f.convert, platform).toHaveBeenCalledTimes(1);
    if (platform === 'taobao') expect(data.jump.primary.value).toBe(COUPON_CLICK_URL);
    for (const key of Object.keys(LEGACY_ROWS)) {
      expect(f.options.config.configValue).not.toHaveBeenCalledWith(f.appId, key);
    }
  }
});

it('[AC-F1-10kg#15] [BR-PRICE-21] 淘宝进店没开启时返回 30146，开启后旧转链开关不能阻止进店', async () => {
  const f = await shop.setup(database());
  await f.bind('active');
  await seedConfig(f.db, f.appId, { ...LEGACY_ROWS, 'shop.entry.source.taobao': 'dataoke' });
  const enter = () => shop.compose(f, { config: createContentReader(f) })();
  await shop.refusal(await enter(), f, 30146);
  expect(f.convertShop).not.toHaveBeenCalled();

  await seedConfig(f.db, f.appId, { 'shop.entry.enabled.taobao': true });
  shop.shopJump(await enter(), shop.shopLink(shop.SHOP.shopRef, 'rel-A'));
  expect(f.convertShop).toHaveBeenCalledTimes(1);
  expect(f.convertShop.mock.calls[0]?.[1].claims).toMatchObject({
    promotionSlot: shop.ACTIVE_PID.self_buy,
    relationId: 'rel-A',
  });
});

it('[AC-F1-10kg#16] [BR-PRICE-12] 旧预取开关仍开着时，登记淘宝详情卡也只记报价，不发后台任务', async () => {
  const db = database();
  const card = input({ entrySource: 'detail' });
  await seedConfig(db, card.ref.appId, LEGACY_ITEMS);
  // 模拟仍接着旧预取端口的调用方，明确允许预取，观察是否真的触发。
  const promoPrefetch = {
    relationOf: vi.fn(async () => 'rel-A'),
    enqueue: vi.fn(),
  };
  const f = fixture(db, { context: { scene: 'detail' } });
  const config = createContentReader({ db, clock: f.clock });
  const options = { ...f.options, config, promoPrefetch };
  const service = createLinkRegistration(options);
  const { linkId } = await service.register({ ...card, ref: { ...card.ref, source: 'detail' } });
  expect(await stored(db, linkId)).toMatchObject({
    quoted_final_price_fen: card.item.final_price_fen,
    quoted_coupon_fen: card.item.coupon_fen,
    promo_url: null,
    promo_url_fetched_at: null,
    convert_result: null,
  });
  expect(promoPrefetch.enqueue).not.toHaveBeenCalled();
  expect(promoPrefetch.relationOf).not.toHaveBeenCalled();
});
