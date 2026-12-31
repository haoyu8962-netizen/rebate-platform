// @vitest-environment jsdom
// F1-18b 不出卡的商品（BR-PRICE-08「残缺卡不出」「无返利不出卡」）：columns 1 与 2 都一样，也没有降级文案。
import { expect, it } from 'vitest';
import {
  banner,
  bannerItem,
  card,
  grid,
  plainCard,
  TEXT,
  unknownCard,
  type ProductCard,
} from './fixtures.ts';
import { hasCard, lacks, open, pageText, quiet, sees, seesBanner, seesCard } from './helpers.ts';

const HIDDEN = '电饭煲';
const SHOWN = '保温杯';
const DEGRADED = [TEXT.rebateUnknown, TEXT.priceUnavailable];

/** 每种不出卡的商品都与一张正常卡同列表：正常卡照常，没有被隐藏商品的标题或特征，也没有降级文案。 */
async function expectHidden(hidden: readonly ProductCard[], traces: string[]): Promise<void> {
  for (const columns of [1, 2] as const) {
    for (const item of hidden) {
      await open({
        sections: [grid('goods', '今日好物', {}, columns)],
        items: { goods: [item, card(SHOWN)] },
      });
      await seesCard(SHOWN);
      await sees('今日好物');
      await quiet();
      expect(hasCard(HIDDEN), JSON.stringify(item)).toBe(false);
      lacks(...traces, ...DEGRADED);
    }
  }
}

it('[AC-F1-18b#37] product_key 为 null 或返利口径为 amount_unknown 的商品不出卡，同列表的正常卡照常', async () => {
  await expectHidden(
    [
      unknownCard(HIDDEN),
      card(HIDDEN, { product_key: null }),
      card(HIDDEN, { rebate_basis: 'amount_unknown', rebate_min_fen: null, rebate_max_fen: null }),
    ],
    [HIDDEN],
  );
});

it('[AC-F1-18b#38] availability 为 price_unavailable，或原价、券额、券后价任何一个为 null 的商品不出卡，同列表的正常卡照常', async () => {
  await expectHidden(
    [
      card(HIDDEN, { availability: 'price_unavailable' }),
      card(HIDDEN, { price_fen: null }),
      card(HIDDEN, { coupon_fen: null }),
      card(HIDDEN, { final_price_fen: null }),
    ],
    [HIDDEN],
  );
});

it('[AC-F1-18b#39] 标题和图片同时为 null 的商品不出卡（它的价格不出现）；只缺其中一个的照常出', async () => {
  const priced = { price_fen: 45678, final_price_fen: 45678 };
  const nameless = plainCard(HIDDEN, { ...priced, title: null, image: null });
  await expectHidden([nameless], ['456.78']);

  await open({
    sections: [grid('goods', '今日好物')],
    items: {
      goods: [
        plainCard('帆布鞋', { image: null }),
        plainCard(HIDDEN, { ...priced, title: null }),
        card(SHOWN),
      ],
    },
  });
  await seesCard(SHOWN);
  await seesCard('帆布鞋');
  expect(pageText()).toContain('¥456.78');
});

it('[AC-F1-18b#40] no_rebate，或 normal 而返利上限为 0 的商品不出卡；上限为 1 分的照常出', async () => {
  await expectHidden(
    [
      card(HIDDEN, { rebate_basis: 'no_rebate', rebate_min_fen: 0, rebate_max_fen: 0 }),
      card(HIDDEN, { rebate_min_fen: 0, rebate_max_fen: 0 }),
    ],
    [HIDDEN],
  );

  await open({
    sections: [grid('goods', '今日好物')],
    items: { goods: [card(HIDDEN, { rebate_min_fen: 1, rebate_max_fen: 1 })] },
  });
  expect((await seesCard(HIDDEN)).scope).toContain('¥0.01');
});

it('[AC-F1-18b#41] 列表里只有不出卡的商品且游标为空：按取到空结果处理，标题不出现，同页 banner 照常；多一张正常卡标题就出现', async () => {
  const hidden = [
    unknownCard(HIDDEN),
    card('加湿器', { availability: 'price_unavailable' }),
    card('暖风机', { rebate_basis: 'no_rebate', rebate_min_fen: 0, rebate_max_fen: 0 }),
  ];
  const sections = [banner('top', [bannerItem('冬日主会场')]), grid('goods', '今日好物')];
  const { http } = await open({ sections, items: { goods: hidden } });
  await seesBanner('冬日主会场');
  await quiet();
  expect(http.itemRequests('goods')).toHaveLength(1);
  lacks('今日好物', HIDDEN, '加湿器', '暖风机', TEXT.ended, ...DEGRADED);

  await open({ sections, items: { goods: [...hidden, card(SHOWN)] } });
  await seesCard(SHOWN);
  await sees('今日好物');
});
