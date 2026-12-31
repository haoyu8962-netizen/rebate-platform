// @vitest-environment jsdom
// F1-18b 商品列表：续取与停止、空列表、单块失败重试、点商品的跳转。
import { fireEvent, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  banner,
  bannerItem,
  batch,
  card,
  grid,
  ok,
  refused,
  serverError,
  TEXT,
  unknownCard,
  type BridgeOptions,
  type ProductCard,
} from './fixtures.ts';
import {
  countOf,
  hasCard,
  lacks,
  open,
  pageText,
  quiet,
  retryButtons,
  sees,
  seesBanner,
  seesCard,
} from './helpers.ts';

const MAIN = '冬日主会场';
const TITLE = '今日好物';
const main = banner('top', [bannerItem(MAIN)]);
const goods = grid('goods', TITLE);

it('[AC-F1-18b#30] 第一批有商品：即使返回了游标也不请求第二批', async () => {
  const { http } = await open({
    sections: [goods],
    items: {
      goods: ({ cursor }) =>
        cursor === null ? batch([card('保温杯')], 'c1') : batch([card('帆布鞋')]),
    },
  });
  await seesCard('保温杯');
  await sees(TITLE);
  await quiet();
  expect(http.itemRequests('goods').map(({ cursor }) => cursor)).toEqual([null]);
  expect(http.itemRequests('goods')[0]?.path).toBe(
    '/v1/pages/custom:double-12_2026/sections/goods/items',
  );
  expect(hasCard('帆布鞋')).toBe(false);
});

it('[AC-F1-18b#31] 第一批空（没有条目，或只有不出卡的商品）但有新游标：带游标继续取，显示第二批', async () => {
  const empties: ProductCard[][] = [[], [unknownCard('电饭煲')]];
  for (const first of empties) {
    const { http } = await open({
      sections: [goods],
      items: {
        goods: ({ cursor }) =>
          cursor === null ? batch(first, 'c1') : batch([card('保温杯')], 'c2'),
      },
    });
    await seesCard('保温杯');
    await sees(TITLE);
    await quiet();
    expect(http.itemRequests('goods').map(({ cursor }) => cursor)).toEqual([null, 'c1']);
    lacks('电饭煲');
  }
});

it('[AC-F1-18b#32] 一直没有商品：游标为空或与上次相同就停，标题不出现，页面其余部分照常', async () => {
  const cases = [
    { next: [null], sent: [null] },
    { next: ['c1', 'c1'], sent: [null, 'c1'] },
    { next: ['c1', null], sent: [null, 'c1'] },
  ];
  for (const { next, sent } of cases) {
    const { http } = await open({
      sections: [goods, main, grid('other', '家居专场')],
      items: { goods: ({ nth }) => batch([], next[nth - 1] ?? null), other: [card('台灯')] },
    });
    await seesBanner(MAIN);
    await seesCard('台灯');
    await sees('家居专场');
    await waitFor(() => expect(http.itemRequests('goods')).toHaveLength(sent.length));
    await quiet();
    expect(http.itemRequests('goods').map(({ cursor }) => cursor)).toEqual(sent);
    lacks(TITLE, TEXT.ended);
    expect(retryButtons()).toHaveLength(0);
  }
});

it('[AC-F1-18b#33] 一直空且一直给新游标：总请求不超过 4 次（首批加续取 3 次），第 4 批有商品时能显示', async () => {
  const endless = await open({
    sections: [goods, main],
    items: { goods: ({ nth }) => batch([], `c${nth}`) },
  });
  await seesBanner(MAIN);
  await waitFor(() => expect(endless.http.itemRequests('goods')).toHaveLength(4));
  await quiet();
  expect(endless.http.itemRequests('goods').map(({ cursor }) => cursor)).toEqual([
    null,
    'c1',
    'c2',
    'c3',
  ]);
  lacks(TITLE);

  const last = await open({
    sections: [goods, main],
    items: { goods: ({ nth }) => batch(nth === 4 ? [card('保温杯')] : [], `c${nth}`) },
  });
  await seesCard('保温杯');
  await quiet();
  expect(last.http.itemRequests('goods')).toHaveLength(4);
});

it('[AC-F1-18b#34] 一个商品区块失败：只有这一块出现重试，另一块照常；重试成功后显示', async () => {
  const { http } = await open({
    sections: [goods, grid('other', '家居专场')],
    items: {
      goods: ({ nth }) => (nth === 1 ? serverError() : batch([card('保温杯')])),
      other: [card('台灯')],
    },
  });
  await seesCard('台灯');
  await waitFor(() => expect(retryButtons()).toHaveLength(1));
  expect(hasCard('保温杯')).toBe(false);
  lacks(TEXT.ended);

  fireEvent.click(retryButtons()[0] as HTMLElement);
  await seesCard('保温杯');
  await sees(TITLE);
  await seesCard('台灯');
  expect(retryButtons()).toHaveLength(0);
  expect(http.itemRequests('goods')).toHaveLength(2);
});

it('[AC-F1-18b#35] 点商品：nav.open 到 ProductDetail，params 恰为 platform、product_key 加非空的 item_ref；不调用任何购买、授权、登录方法', async () => {
  const withoutRef: Partial<ProductCard> = card('台灯', { platform: 'pdd' });
  delete withoutRef.item_ref;
  const { bridge } = await open({
    sections: [goods],
    items: {
      goods: [
        card('保温杯', { product_key: 'tb:7Kq9LmN3pQ', item_ref: 'v1.fixture.c2ln' }),
        card('帆布鞋', { platform: 'jd', product_key: 'jd:100012', item_ref: null }),
        { ...withoutRef, product_key: 'pdd:200034' },
      ],
    },
    bridge: {
      answers: {
        'trade.openProduct': (request) => ok(request, { opened: true }),
        'trade.convertAndOpen': (request) => ok(request, { jumped: true, step: null }),
        'trade.authorize': (request) => ok(request, { status: 'authorized' }),
        'auth.login': (request) => ok(request, { logged_in: true }),
      },
    },
  });
  for (const title of ['保温杯', '帆布鞋', '台灯']) {
    fireEvent.click((await seesCard(title)).element);
    await quiet();
  }
  expect(bridge.calls('nav.open')).toStrictEqual([
    {
      route: 'ProductDetail',
      params: { platform: 'taobao', product_key: 'tb:7Kq9LmN3pQ', item_ref: 'v1.fixture.c2ln' },
    },
    { route: 'ProductDetail', params: { platform: 'jd', product_key: 'jd:100012' } },
    { route: 'ProductDetail', params: { platform: 'pdd', product_key: 'pdd:200034' } },
  ]);
  for (const method of [
    'trade.openProduct',
    'trade.convertAndOpen',
    'trade.authorize',
    'auth.login',
  ]) {
    expect(bridge.calls(method), method).toEqual([]);
  }
  lacks(TEXT.notOpened);
});

it('[AC-F1-18b#36] nav.open 抛错或返回 opened: false：页面还在并出现「没有打开，请重试」；正常打开时没有这句', async () => {
  const click = async (bridge: BridgeOptions): Promise<void> => {
    await open({ sections: [goods, main], items: { goods: [card('保温杯')] }, bridge });
    await seesBanner(MAIN);
    fireEvent.click((await seesCard('保温杯')).element);
  };
  const failures: BridgeOptions[] = [
    { answers: { 'nav.open': refused } },
    { answers: { 'nav.open': (request) => ok(request, { opened: false }) } },
  ];
  for (const bridge of failures) {
    await click(bridge);
    await sees(TEXT.notOpened);
    await seesCard('保温杯');
    await seesBanner(MAIN);
    expect(countOf(pageText(), TITLE)).toBeGreaterThanOrEqual(1);
  }

  await click({});
  await quiet();
  lacks(TEXT.notOpened);
});
