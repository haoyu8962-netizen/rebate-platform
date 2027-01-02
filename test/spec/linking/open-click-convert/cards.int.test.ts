import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createContentReader } from '../../../../apps/api/src/modules/content/index.ts';
import { createParsing, parseToken } from '../../../../apps/api/src/modules/parsing/index.ts';
import { CONNECTED, LEGACY_ROWS } from '../../content/no-core-switch/legacy.ts';
import * as parsing from '../../parsing/core/kit.ts';
import {
  COUPON_CLICK_URL,
  SHORT_URL,
  TPWD,
  cardOf,
  detailCard,
  promoHarness,
} from '../promo-url/kit.ts';
import { bodyOf, expectShared } from '../shares/kit.ts';

const h = promoHarness({ createTestDatabase, acquireTestRedis });

it('[AC-F1-10kg#17] [BR-PROD-10] 三个平台的旧搜索开关都已关闭时仍能搜到商品，首张卡也不预转链', async () => {
  const tenant = await h.tenant(LEGACY_ROWS);
  const user = await tenant.user();
  for (const platform of CONNECTED) {
    const cards = await user.search(platform);
    expect(cards[0]).toMatchObject({ platform, link_id: expect.any(String) });
    expect(await h.link(cards[0]!.link_id)).toMatchObject({
      platform,
      promo_url: null,
      convert_result: null,
    });
  }
  expect(h.conversions()).toEqual([]);
}, 120_000);

it('[AC-F1-10kg#18] [BR-PROD-10] 旧分享开关关闭后仍能用分享者的推广位生成淘宝链接和口令', async () => {
  const tenant = await h.tenant({ ...LEGACY_ROWS, 'search.enabled.taobao': true });
  const user = await tenant.user();
  const card = cardOf(await user.search('taobao'));
  expect(h.conversions()).toEqual([]);
  const data = await expectShared(await user.share(bodyOf(card)));
  expect(data).toMatchObject({ share_url: SHORT_URL, tpwd: TPWD });
  const link = await h.link(data.link_id);
  expect(link).toMatchObject({
    user_id: user.uid,
    pid_scene: 'share',
    promo_url: COUPON_CLICK_URL,
  });
  expect(h.conversions().map((call) => call.parameters)).toEqual([
    { goodsId: link.raw_item_id, pid: tenant.pid('taobao', 'share'), channelId: user.relationId },
  ]);
}, 120_000);

it('[AC-F1-10kg#19] [BR-PROD-10] 旧口令开关关闭后仍能解析淘口令，出卡时不转链', async () => {
  const tenant = await h.tenant(LEGACY_ROWS);
  const f = parsing.fixture();
  f.viewer.appId = tenant.appId;
  const config = createContentReader({ db: h.db(), clock: h.clock });
  const read = vi.spyOn(config, 'configValue');
  const options = { ...f.options, config };
  const context = { ...parsing.CTX, appId: tenant.appId };
  const results = await createParsing(options).parseInput(parsing.TPWD, context);
  expect(parsing.cards(results)).toMatchObject([
    { platform: 'taobao', product_key: 'tb:a', link_id: expect.any(String) },
  ]);
  await expect(parseToken(options, parsing.TPWD, context)).resolves.toMatchObject({
    ref: { platform: 'taobao', productKey: 'tb:a', canonicalUrl: null },
  });
  expect(read).not.toHaveBeenCalledWith(tenant.appId, 'parse.tpwd.enabled');
  expect(f.register).toHaveBeenCalledTimes(1);
  expect(f.convert).not.toHaveBeenCalled();
});

it('[AC-F1-10kg#26] [BR-PRICE-12] 浏览淘宝详情只登记报价，点购买时才为这张卡转链', async () => {
  const tenant = await h.tenant({
    'search.enabled.taobao': true,
    'convert.taobao_prefetch.enabled': true,
    'convert.taobao_prefetch.rate_per_min': 1,
  });
  const user = await tenant.user();
  const first = cardOf(await user.search('taobao'));
  const detail = detailCard(await user.detail(first));
  const row = await h.link(detail.link_id);
  expect(row.quoted_final_price_fen?.toString()).toBe(String(detail.final_price_fen));
  expect(row.promo_url).toBeNull();
  expect(h.conversions()).toEqual([]);

  const opened = await user.open(detail.link_id);
  expect(opened.statusCode, opened.payload).toBe(200);
  expect(opened.json()).toMatchObject({
    code: 0,
    data: { jump: { primary: { sdk: { open_by: 'url', url: COUPON_CLICK_URL } } } },
  });
  expect(h.conversions().map((call) => call.parameters)).toEqual([
    { goodsId: row.raw_item_id, pid: tenant.pid('taobao', 'self_buy'), channelId: user.relationId },
  ]);
}, 120_000);
