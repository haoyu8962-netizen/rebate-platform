// @vitest-environment jsdom
// F1-18b 口径说明（BR-PRICE-17）：页面底部合并去重，每张卡另有自己的「价格说明」。
import { fireEvent, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { card, grid, plainCard, TEXT, type ProductCard } from './fixtures.ts';
import {
  cardNow,
  countOf,
  explainButton,
  lacks,
  open,
  pageText,
  plain,
  quiet,
  sees,
  seesCard,
} from './helpers.ts';

const sections = [grid('goods', '今日好物'), grid('more', '家居专场')];

async function show(goods: ProductCard[], more: ProductCard[], platformStatus = { jd: 'on' }) {
  const opened = await open({ sections, items: { goods, more }, bridge: { platformStatus } });
  for (const { title } of [...goods, ...more]) await seesCard(title ?? '');
  await quiet();
  return opened;
}

it('[AC-F1-18b#56] 页面底部：全是有券卡时写券后价说明，混入一张无券卡后只写通用价格说明；每句只出现一次', async () => {
  await show([card('保温杯'), card('帆布鞋')], [card('台灯')]);
  await sees(TEXT.priceBasis);
  await sees(TEXT.rebateEstimate);
  expect(countOf(pageText(), TEXT.priceBasis)).toBe(1);
  expect(countOf(pageText(), TEXT.rebateEstimate)).toBe(1);
  lacks(TEXT.priceBasisGeneral);

  await show([card('保温杯'), card('帆布鞋')], [plainCard('台灯')]);
  await sees(TEXT.priceBasisGeneral);
  await sees(TEXT.rebateEstimate);
  expect(countOf(pageText(), TEXT.priceBasisGeneral)).toBe(1);
  expect(countOf(pageText(), TEXT.rebateEstimate)).toBe(1);
  lacks(TEXT.priceBasis);
});

it('[AC-F1-18b#57] 全部卡都是未开放平台：底部没有预估返利说明、价格说明照常；有一张已开放平台的返利卡就有', async () => {
  const closed = [card('保温杯', { platform: 'jd' }), card('帆布鞋', { platform: 'jd' })];
  await show(closed, [], { jd: 'not_launched' });
  await sees('京东返利即将开放');
  await sees(TEXT.priceBasis);
  await quiet();
  lacks(TEXT.rebateEstimate);

  await show(closed, [card('台灯')], { jd: 'not_launched' });
  await sees(TEXT.rebateEstimate);
  expect(countOf(pageText(), TEXT.rebateEstimate)).toBe(1);
});

it('[AC-F1-18b#58] 不认识的说明键：底部和这张卡的说明里都不显示，键名不出现在页面上，认识的照常', async () => {
  const unknownKey = 'future.disclaimer_key';
  await show([card('保温杯', { disclaimer_keys: ['price_basis', unknownKey] })], []);
  await sees(TEXT.priceBasis);
  lacks(unknownKey);

  fireEvent.click(explainButton('保温杯', ['保温杯']));
  const dialog = await screen.findByRole('dialog');
  expect(plain(dialog.textContent)).toContain(plain(TEXT.priceBasis));
  lacks(unknownKey);
});

it('[AC-F1-18b#59] 每张卡有自己的「价格说明」按钮：不在商品的可点元素里面，点开看到这张卡的说明，不触发 nav.open', async () => {
  const titles = ['保温杯', '帆布鞋'];
  const expected = [
    { title: '保温杯', own: TEXT.priceBasis, other: TEXT.priceBasisGeneral },
    { title: '帆布鞋', own: TEXT.priceBasisGeneral, other: TEXT.priceBasis },
  ];
  for (const { title, own, other } of expected) {
    const { bridge } = await show([card('保温杯'), plainCard('帆布鞋')], []);
    const button = explainButton(title, titles);
    for (const shown of titles) expect(cardNow(shown).element.contains(button)).toBe(false);

    fireEvent.click(button);
    const text = plain((await screen.findByRole('dialog')).textContent);
    expect(text).toContain(plain(own));
    expect(text).toContain(plain(TEXT.rebateEstimate));
    expect(text).not.toContain(plain(other));
    await quiet();
    expect(bridge.calls('nav.open')).toEqual([]);
  }
});

/** 价格句与返利句都在，且价格句在前。先断言都在：找不到时的 -1 会让比较恒真。 */
function expectPriceFirst(text: string, price: string): void {
  expect(text).toContain(plain(price));
  expect(text).toContain(plain(TEXT.rebateEstimate));
  expect(text.indexOf(plain(price)), '价格句在返利句之前').toBeLessThan(
    text.indexOf(plain(TEXT.rebateEstimate)),
  );
}

it('[AC-F1-18b#70] 说明的先后：单卡说明与页面底部都是价格句在前、返利句在后，有券、无券、混排都一样', async () => {
  const coupon = card('保温杯');
  const noCoupon = plainCard('帆布鞋');
  const titles = ['保温杯', '帆布鞋'];

  await show([coupon, card('台灯')], []);
  expectPriceFirst(pageText(), TEXT.priceBasis);
  await show([coupon, noCoupon], []);
  expectPriceFirst(pageText(), TEXT.priceBasisGeneral);

  const own = [
    { title: '保温杯', price: TEXT.priceBasis },
    { title: '帆布鞋', price: TEXT.priceBasisGeneral },
  ];
  for (const { title, price } of own) {
    await show([coupon, noCoupon], []);
    fireEvent.click(explainButton(title, titles));
    expectPriceFirst(plain((await screen.findByRole('dialog')).textContent), price);
  }
});
