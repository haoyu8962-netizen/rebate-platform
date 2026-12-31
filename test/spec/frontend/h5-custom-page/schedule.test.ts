// @vitest-environment jsdom
// F1-18b 起止时刻 [start_at, end_at)：区块级、条目级的进页边界，以及页面开着走到 end_at。
import { expect, it } from 'vitest';
import { banner, bannerItem, card, END, grid, START, type Obj } from './fixtures.ts';
import {
  advance,
  hasBanner,
  hasCard,
  lacks,
  lacksBanner,
  open,
  pageText,
  quiet,
  seesBanner,
  seesCard,
  settleInPlace,
  until,
} from './helpers.ts';

const ALWAYS = '常驻会场';
const TIMED = '限时会场';

/** 区块级：一张常驻 banner，加上带起止时刻的 banner 与商品列表各一块。 */
function timedSections(range: Obj): Obj[] {
  return [
    banner('always', [bannerItem(ALWAYS)]),
    banner('timed', [bannerItem(TIMED)], range),
    grid('timed_goods', '限时好物', range),
  ];
}

async function expectSections(range: Obj, at: number, shown: boolean): Promise<void> {
  await open({ sections: timedSections(range), items: { timed_goods: [card('保温杯')] }, at });
  await seesBanner(ALWAYS);
  if (shown) {
    await seesBanner(TIMED);
    await seesCard('保温杯');
    expect(pageText()).toContain('限时好物');
    return;
  }
  await quiet();
  lacksBanner(TIMED);
  expect(hasCard('保温杯')).toBe(false);
  lacks('限时好物');
}

async function expectItem(range: Obj, at: number, shown: boolean): Promise<void> {
  await open({ sections: [banner('top', [bannerItem(TIMED, range), bannerItem(ALWAYS)])], at });
  await seesBanner(ALWAYS);
  if (shown) {
    await seesBanner(TIMED);
    return;
  }
  await quiet();
  lacksBanner(TIMED);
}

it('[AC-F1-18b#19] 区块 start_at：进页时钟早 1 毫秒不显示，等于 start_at 显示', async () => {
  await expectSections({ start_at: START }, Date.parse(START) - 1, false);
  await expectSections({ start_at: START }, Date.parse(START), true);
});

it('[AC-F1-18b#20] 区块 end_at：进页时钟早 1 毫秒显示，等于 end_at 不显示', async () => {
  await expectSections({ end_at: END }, Date.parse(END) - 1, true);
  await expectSections({ end_at: END }, Date.parse(END), false);
});

it('[AC-F1-18b#21] 条目 start_at：进页时钟早 1 毫秒不显示，等于 start_at 显示，同区块不限时的条目一直显示', async () => {
  await expectItem({ start_at: START, end_at: END }, Date.parse(START) - 1, false);
  await expectItem({ start_at: START, end_at: END }, Date.parse(START), true);
});

it('[AC-F1-18b#22] 条目 end_at：进页时钟早 1 毫秒显示，等于 end_at 不显示，同区块不限时的条目一直显示', async () => {
  await expectItem({ start_at: START, end_at: END }, Date.parse(END) - 1, true);
  await expectItem({ start_at: START, end_at: END }, Date.parse(END), false);
});

it('[AC-F1-18b#23] 页面开着走到 end_at：到期条目消失、条目都没了的区块整块不显示，没有新的取页请求，不限时的照常', async () => {
  const end = Date.parse(END);
  const { http } = await open({
    sections: [
      banner('mixed', [bannerItem(TIMED, { end_at: END }), bannerItem(ALWAYS)]),
      banner('expiring', [bannerItem('夜场', { end_at: END })], { ad_label: '合作' }),
    ],
    at: end - 60_000,
    clock: 'running',
  });
  await until(() => [ALWAYS, TIMED, '夜场'].every(hasBanner), '到期前三张 banner 都在');
  expect(pageText()).toContain('合作');

  await advance(end - 1 - Date.now());
  expect([ALWAYS, TIMED, '夜场'].map(hasBanner), 'end_at 前 1 毫秒').toEqual([true, true, true]);

  await advance(1);
  await settleInPlace();
  expect(Date.now(), '时钟正好停在 end_at').toBe(end);
  expect([TIMED, '夜场'].map(hasBanner), '到 end_at 时条目消失').toEqual([false, false]);
  expect(hasBanner(ALWAYS)).toBe(true);
  lacks('合作');
  expect(http.pageRequests()).toHaveLength(1);
});

it('[AC-F1-18b#61] 页面开着走到区块自己的 end_at：限时的 banner 区块与商品列表连标题整块消失，前 1 毫秒都还在，没有新的取页请求，不限时的 banner 照常', async () => {
  const end = Date.parse(END);
  const { http } = await open({
    sections: timedSections({ end_at: END }),
    items: { timed_goods: [card('保温杯')] },
    at: end - 60_000,
    clock: 'running',
  });
  const timedParts = (): boolean[] => [
    hasBanner(TIMED),
    hasCard('保温杯'),
    pageText().includes('限时好物'),
  ];
  await until(
    () => hasBanner(ALWAYS) && timedParts().every(Boolean),
    '到期前两张 banner、商品卡和列表标题都在',
  );

  await advance(end - 1 - Date.now());
  expect(timedParts(), 'end_at 前 1 毫秒').toEqual([true, true, true]);
  expect(hasBanner(ALWAYS)).toBe(true);

  await advance(1);
  await settleInPlace();
  expect(Date.now(), '时钟正好停在 end_at').toBe(end);
  expect(timedParts(), '到 end_at 时两个限时区块整块消失').toEqual([false, false, false]);
  lacksBanner(TIMED);
  expect(hasBanner(ALWAYS)).toBe(true);
  expect(http.pageRequests()).toHaveLength(1);
});
