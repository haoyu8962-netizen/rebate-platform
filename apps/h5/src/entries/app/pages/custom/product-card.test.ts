import { expect, it } from 'vitest';
import {
  disclaimerText,
  footerKeys,
  mapProductCard,
  type DisclaimerKey,
  type ProductCard,
  type ProductCardView,
} from './product-card.ts';

function card(extra: Partial<ProductCard> = {}): ProductCard {
  return {
    product_key: 'tb:abc',
    item_ref: null,
    platform: 'taobao',
    title: '耳机',
    image: null,
    price_fen: 3990,
    coupon_fen: 1000,
    final_price_fen: 2990,
    est_net_price_fen: 2721,
    rebate_min_fen: 269,
    rebate_max_fen: 269,
    rebate_basis: 'normal',
    benefit_tags: ['有券'],
    is_presale: false,
    link_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a70',
    cta: { text_key: 'btn.buy.rebate' },
    quoted_at: null,
    stale: false,
    age_sec: 12,
    source: 'taobao_union',
    disclaimer_keys: ['price_basis', 'rebate_estimate'],
    ad_label: '推广',
    availability: 'ok',
    ...extra,
  };
}

function view(extra: Partial<ProductCard> = {}, notLaunched = false): ProductCardView {
  const mapped = mapProductCard(card(extra), notLaunched);
  if (mapped === null) throw new Error('this card is not shown');
  return mapped;
}

it.each([
  ['coupon', {}, '券后', '¥29.9', '券前 ¥39.9 · 券 ¥10'],
  ['no coupon', { coupon_fen: 0, final_price_fen: 3990 }, '售价', '¥39.9', '无券'],
  ['pdd coupon', { platform: 'pdd' }, '拼单券后', '¥29.9', '拼单券前 ¥39.9 · 券 ¥10'],
  [
    'pdd no coupon',
    { platform: 'pdd', coupon_fen: 0, final_price_fen: 3990 },
    '拼单价',
    '¥39.9',
    '无券',
  ],
  ['price from', { price_spec_hint: 'price_from' }, '券后', '¥29.9 起', '券前 ¥39.9 · 券 ¥10'],
] as [string, Partial<ProductCard>, string, string, string][])(
  '[AC-F1-18b-UNIT#10] price: %s',
  (_name, extra, label, amount, detail) => {
    expect(view(extra)).toMatchObject({ price: { label, amount, detail }, notes: [] });
  },
);

it('[AC-F1-18b-UNIT#11] an uncertain spec adds a note and no 「起」', () => {
  const result = view({ price_spec_hint: 'spec_uncertain' });
  expect(result.price.amount).toBe('¥29.9');
  expect(result.notes).toEqual(['规格以下单页为准']);
});

it.each([
  ['no product key', { product_key: null }],
  ['an empty product key', { product_key: '' }],
  ['amount_unknown', { rebate_basis: 'amount_unknown' }],
  ['price_unavailable', { availability: 'price_unavailable' }],
  ['no price', { price_fen: null }],
  ['no coupon amount', { coupon_fen: null }],
  ['no final price', { final_price_fen: null }],
  ['neither title nor image', { title: null, image: null }],
  ['no_rebate', { rebate_basis: 'no_rebate' }],
  ['a normal rebate of 0', { rebate_min_fen: 0, rebate_max_fen: 0 }],
] as [string, Partial<ProductCard>][])('[AC-F1-18b-UNIT#12] not shown: %s', (_name, extra) => {
  expect(mapProductCard(card(extra), false)).toBeNull();
  expect(mapProductCard(card(extra), true)).toBeNull();
});

it('[AC-F1-18b-UNIT#13] a card without only its title or only its image is shown', () => {
  expect(view({ title: null, image: 'https://img.example.test/a.png' }).title).toBe('');
  expect(view({ image: null }).image).toBeNull();
});

it.each([
  ['single amount', {}, '预估返 ¥2.69'],
  ['legacy basis', { rebate_basis: 'price_compare_risk' }, '预估返 ¥2.69'],
  ['range', { rebate_min_fen: 135 }, '预估返 ¥1.35–¥2.69'],
  ['missing end', { rebate_min_fen: null }, null],
  ['negative', { rebate_min_fen: -1 }, null],
  [
    'legacy basis of 0',
    { rebate_basis: 'price_compare_risk', rebate_min_fen: 0, rebate_max_fen: 0 },
    null,
  ],
  ['login required', { rebate_basis: 'login_required' }, '登录查看返利'],
  ['unknown basis', { rebate_basis: 'later' as ProductCard['rebate_basis'] }, null],
] as [string, Partial<ProductCard>, string | null][])(
  '[AC-F1-18b-UNIT#14] rebate: %s',
  (_name, extra, text) => {
    expect(view(extra).rebate?.text ?? null).toBe(text);
  },
);

it('[AC-F1-18b-UNIT#15] a platform not launched keeps the price and shows no rebate amount', () => {
  const result = view({ shop_type: 'tmall' }, true);
  expect(result.price.amount).toBe('¥29.9');
  expect(result.rebate).toEqual({ text: '淘宝返利即将开放', isAmount: false });
  expect(result.disclaimerKeys).toEqual(['price_basis']);
  expect(result.platform).toBe('tmall');
});

it('[AC-F1-18b-UNIT#16] presale shows its label once and its note', () => {
  const result = view({ is_presale: true, benefit_tags: ['有券', '预售', '包邮'] });
  expect(result.tags).toEqual(['预售', '有券', '包邮']);
  expect(result.notes).toEqual(['定金与尾款以下单页为准']);
});

it('[AC-F1-18b-UNIT#17] unknown disclaimer keys are left out', () => {
  const keys = view({
    disclaimer_keys: ['later.key', 'price_basis', 'price_basis'],
  }).disclaimerKeys;
  expect(keys).toEqual(['price_basis']);
  expect(keys.map(disclaimerText)).toEqual([
    '券后价按单件计算，不含运费及会员价等优惠，以下单页为准',
  ]);
});

it.each([
  ['nothing', [], []],
  [
    'mixed coupons: only the general price sentence, first',
    [
      view({ disclaimer_keys: ['rebate_estimate', 'price_basis'] }),
      view({ disclaimer_keys: ['price_basis.general'] }),
    ],
    ['price_basis.general', 'rebate_estimate'],
  ],
  [
    'a normal amount always brings rebate_estimate',
    [view({ disclaimer_keys: [] })],
    ['rebate_estimate'],
  ],
  [
    'the legacy basis does not',
    [view({ rebate_basis: 'price_compare_risk', disclaimer_keys: ['rebate_compare'] })],
    ['rebate_compare'],
  ],
  [
    'no amount shown, no rebate_estimate',
    [view({ rebate_basis: 'login_required' })],
    ['price_basis'],
  ],
  ['platform not launched', [view({}, true)], ['price_basis']],
] as [string, ReturnType<typeof view>[], DisclaimerKey[]][])(
  '[AC-F1-18b-UNIT#18] page disclaimers: %s',
  (_name, views, keys) => {
    expect(footerKeys(views)).toEqual(keys);
  },
);
