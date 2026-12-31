// @vitest-environment jsdom
// F1-18b 商品卡的价格与返利口径（BR-PRICE-01 / 03 / 05 / 08 / 22、BR-PROD-04、BR-TEXT-10）。
// 断言范围是以商品标题为名字的那个可点元素：它的文字加读屏名称，不断言结构与样式。
import { expect, it } from 'vitest';
import { card, grid, plainCard, TEXT, type ProductCard } from './fixtures.ts';
import {
  countOf,
  expectAmounts,
  expectCard,
  expectJoined,
  hasCard,
  lacks,
  open,
  pageText,
  quiet,
  seesCard,
  settledCard,
  type CardView,
} from './helpers.ts';

/** 同一列表里渲染这些商品，按标题取各自的卡。 */
async function show(...goods: ProductCard[]): Promise<(title: string) => Promise<CardView>> {
  await open({ sections: [grid('goods', '今日好物')], items: { goods } });
  return seesCard;
}

it('[AC-F1-18b#42] 有券卡写券后价、券前价和券额，不写售价；无券卡写售价和「无券」，不写券后', async () => {
  const view = await show(card('保温杯'), plainCard('帆布鞋'));
  expectCard(await view('保温杯'), {
    has: ['券后', '¥77.9', '券前', '¥89.9', /¥12|12元/],
    lacks: ['售价'],
  });
  expectCard(await view('帆布鞋'), { has: ['售价', '¥59.9', '无券'], lacks: ['券后'] });
});

it('[AC-F1-18b#43] 拼多多卡写拼单口径：有券是「拼单券后」「拼单券前」，无券是「拼单价」而没有「售价」', async () => {
  const view = await show(
    card('保温杯', { platform: 'pdd' }),
    plainCard('帆布鞋', { platform: 'pdd' }),
    plainCard('台灯'),
  );
  expectCard(await view('保温杯'), { has: ['拼单券后', '¥77.9', '拼单券前', '¥89.9'] });
  expectCard(await view('帆布鞋'), { has: ['拼单价', '¥59.9'], lacks: ['售价'] });
  expectCard(await view('台灯'), { has: ['售价'], lacks: ['拼单'] });
});

/** BR-PRICE-04 / 05 不许用的价格叫法。 */
const BANNED_LABELS = ['原价', '划线价', '日常价', '到手价'];

it('[AC-F1-18b#64] 普通卡的标签各自紧接自己的金额：有券是券后、券前、券，无券只有售价；没有多余金额、「拼单」和禁用叫法', async () => {
  await show(card('保温杯'), plainCard('帆布鞋'));
  const coupon = await settledCard('保温杯');
  expectJoined(coupon, '券后¥77.9', '券前¥89.9', '券¥12');
  expectAmounts(coupon, ['¥77.9', '¥89.9', '¥12', '¥2.69']);
  expectCard(coupon, { lacks: ['拼单', ...BANNED_LABELS] });

  const noCoupon = await settledCard('帆布鞋');
  expectJoined(noCoupon, '售价¥59.9', '无券');
  expectAmounts(noCoupon, ['¥59.9', '¥2.69']);
  expectCard(noCoupon, { lacks: ['券前', '券后', '拼单', ...BANNED_LABELS] });
});

it('[AC-F1-18b#65] 拼多多卡的标签各自紧接自己的金额：有券是拼单券后、拼单券前、券，无券只有拼单价；没有「售价」、多余金额和禁用叫法', async () => {
  await show(card('保温杯', { platform: 'pdd' }), plainCard('帆布鞋', { platform: 'pdd' }));
  const coupon = await settledCard('保温杯');
  expectJoined(coupon, '拼单券后¥77.9', '拼单券前¥89.9', '券¥12');
  expectAmounts(coupon, ['¥77.9', '¥89.9', '¥12', '¥2.69']);
  expectCard(coupon, { lacks: ['售价', ...BANNED_LABELS] });

  const noCoupon = await settledCard('帆布鞋');
  expectJoined(noCoupon, '拼单价¥59.9');
  expectAmounts(noCoupon, ['¥59.9', '¥2.69']);
  expectCard(noCoupon, { lacks: ['券前', '券后', '售价', ...BANNED_LABELS] });
});

it('[AC-F1-18b#44]price_spec_hint：price_from 在价格后写「起」，spec_uncertain 写规格说明，null 两样都没有', async () => {
  const view = await show(
    card('保温杯', { price_spec_hint: 'price_from' }),
    card('帆布鞋', { price_spec_hint: 'spec_uncertain' }),
    card('台灯', { price_spec_hint: null }),
  );
  expectCard(await view('保温杯'), { has: [/¥77\.9起/], lacks: [TEXT.specNote] });
  expectCard(await view('帆布鞋'), { has: ['¥77.9', TEXT.specNote], lacks: ['起'] });
  expectCard(await view('台灯'), { has: ['¥77.9'], lacks: ['起', TEXT.specNote] });
});

it('[AC-F1-18b#45] 预售卡：benefit_tags 也含「预售」时标签只出现一次，并写定金尾款说明；非预售卡两样都没有', async () => {
  const view = await show(
    card('保温杯', { is_presale: true, benefit_tags: ['有券', '预售'] }),
    card('帆布鞋'),
  );
  const presale = await view('保温杯');
  expect(countOf(presale.text, '预售')).toBe(1);
  expectCard(presale, { has: [TEXT.presaleNote] });
  expectCard(await view('帆布鞋'), { lacks: ['预售', TEXT.presaleNote] });
});

it('[AC-F1-18b#69] 只有 is_presale、benefit_tags 不含「预售」：标签照样出现一次并写定金尾款说明，券后、券前、券与预估返照常；非预售卡两样都没有', async () => {
  await show(
    card('保温杯', {
      is_presale: true,
      benefit_tags: ['有券'],
      price_fen: 29900,
      coupon_fen: 2000,
      final_price_fen: 27900,
      est_net_price_fen: 27631,
    }),
    card('帆布鞋'),
  );
  const presale = await settledCard('保温杯');
  expect(countOf(presale.text, '预售')).toBe(1);
  expectCard(presale, { has: [TEXT.presaleNote] });
  expectJoined(presale, '券后¥279', '券前¥299', '券¥20', '预估返¥2.69');
  expectAmounts(presale, ['¥279', '¥299', '¥20', '¥2.69']);
  expectCard(await settledCard('帆布鞋'), { lacks: ['预售', TEXT.presaleNote] });
});

it('[AC-F1-18b#46]normal 卡：上下限相等写「预估返」与一个金额，不等写两个金额、中间是 en dash', async () => {
  const view = await show(
    card('保温杯'),
    card('帆布鞋', { rebate_min_fen: 320, rebate_max_fen: 450 }),
  );
  const single = await view('保温杯');
  expectCard(single, { has: [TEXT.estimate, '¥2.69'], lacks: ['–'] });
  const range = await view('帆布鞋');
  expectCard(range, { has: [TEXT.estimate, /¥3\.2–¥?4\.5/] });
});

it('[AC-F1-18b#67] 一位小数的金额去掉末尾零，「预估返」紧接金额；上下限不等时两端都带 ¥，en dash 前后没有空格', async () => {
  await show(
    card('保温杯', {
      price_fen: 8990,
      coupon_fen: 1250,
      final_price_fen: 7740,
      est_net_price_fen: 7420,
      rebate_min_fen: 320,
      rebate_max_fen: 320,
    }),
    card('帆布鞋', { rebate_min_fen: 320, rebate_max_fen: 450 }),
  );
  const single = await settledCard('保温杯');
  expectJoined(single, '预估返¥3.2');
  expectAmounts(single, ['¥77.4', '¥89.9', '¥12.5', '¥3.2']);

  const range = await settledCard('帆布鞋');
  expectJoined(range, '预估返¥3.2–¥4.5');
  expectAmounts(range, ['¥77.9', '¥89.9', '¥12', '¥3.2', '¥4.5']);
  // view.text 已去空白，连接号两侧有没有空格要看原文。
  expect(range.element.textContent).toContain('¥3.2–¥4.5');
});

it('[AC-F1-18b#68] 上下限相等的 normal 卡：「预估返」恰一次、只有一个返利金额，没有「保守」「比价」，整页没有「以结算为准」', async () => {
  await show(card('保温杯'));
  const view = await settledCard('保温杯');
  expectJoined(view, '预估返¥2.69');
  expect(countOf(view.text, TEXT.estimate)).toBe(1);
  expectAmounts(view, ['¥77.9', '¥89.9', '¥12', '¥2.69']);
  expectCard(view, { lacks: ['保守', '比价'] });
  expect(pageText()).toContain(TEXT.rebateEstimate);
  lacks(TEXT.rebateCompare);
});

it('[AC-F1-18b#47]login_required 卡写「登录查看返利」而没有「预估返」；同列表的 normal 卡照常写预估返', async () => {
  const view = await show(
    card('保温杯', {
      rebate_basis: 'login_required',
      rebate_min_fen: null,
      rebate_max_fen: null,
      est_net_price_fen: null,
      cta: { text_key: 'rebate_login_to_view' },
      disclaimer_keys: ['price_basis'],
    }),
    card('帆布鞋'),
  );
  expectCard(await view('保温杯'), { has: ['¥77.9', TEXT.loginToView], lacks: [TEXT.estimate] });
  expectCard(await view('帆布鞋'), { has: [TEXT.estimate, '¥2.69'], lacks: [TEXT.loginToView] });
});

it('[AC-F1-18b#48] 返后价（est_net_price_fen）不出现在页面上，价格与返利照常', async () => {
  const view = await show(card('保温杯'), plainCard('帆布鞋'));
  expectCard(await view('保温杯'), { has: ['¥77.9', '¥2.69'], lacks: ['75.21', '返后'] });
  expectCard(await view('帆布鞋'), { has: ['¥59.9', '¥2.69'], lacks: ['57.21', '返后'] });
  await quiet();
  lacks('75.21', '57.21');
});

it('[AC-F1-18b#49] 契约以外的返利口径：不显示这件商品的预估返与返利金额，页面不报错，同列表的正常卡照常', async () => {
  const future = {
    ...card('帆布鞋', { rebate_min_fen: 836, rebate_max_fen: 836 }),
    rebate_basis: 'future_basis',
  };
  await open({
    sections: [grid('goods', '今日好物')],
    items: { goods: [future, card('保温杯')] },
  });
  expectCard(await seesCard('保温杯'), { has: ['¥77.9', TEXT.estimate, '¥2.69'] });
  await quiet();
  expect(pageText()).not.toContain('8.36');
  if (hasCard('帆布鞋')) expectCard(await seesCard('帆布鞋'), { lacks: [TEXT.estimate, '8.36'] });
});

it('[AC-F1-18b#50] 金额按 BR-TEXT-10：整元不带小数、不加千分位、一分写 0.01', async () => {
  const view = await show(
    card('保温杯', {
      price_fen: 124456,
      coupon_fen: 1000,
      final_price_fen: 123456,
      rebate_min_fen: 1,
      rebate_max_fen: 1,
    }),
    plainCard('帆布鞋', { price_fen: 3000, final_price_fen: 3000 }),
  );
  expectCard(await view('保温杯'), { has: ['¥1234.56', '¥1244.56', '¥0.01'], lacks: ['1,234'] });
  expectCard(await view('帆布鞋'), { has: ['¥30'], lacks: ['30.0'] });
});
