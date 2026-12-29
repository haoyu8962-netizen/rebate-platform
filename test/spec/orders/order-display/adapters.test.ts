import { expect, it } from 'vitest';
import { orderContentHash } from '../../../../apps/api/src/modules/orders/index.ts';
import * as pdd from '../../union/pdd-orders/kit.ts';
import * as tb from '../../union/taobao-orders/kit.ts';
import * as jd from '../../union/jd-orders/kit.ts';
import { order } from '../attribution/kit.ts';

const image_url = 'https://img.example.test/item.jpg';
const empty = {
  title: null,
  image_url: null,
  shop_name: null,
  quantity: null,
  commission_rate_bp: null,
};

it('[AC-B1-08zzp#1] 拼多多去空白和空字符、升级图片协议，千分比转万分比且不推算退款', async () => {
  const fields = {
    goods_name: '  合\0成品 ',
    mall_name: ' 样\0品店 ',
    goods_thumbnail_url: 'http://img.example.test/item.jpg',
    goods_quantity: 3,
    promotion_rate: 127,
  };
  const dto = await pdd.oneIncrement(pdd.row(fields));
  const range = pdd.setup((body) => ({
    order_list_get_response:
      body.last_order_id === undefined
        ? { order_list: [pdd.row(fields)], last_order_id: '000000000000000000000000009991' }
        : { order_list: [], last_order_id: '' },
  }));
  const rows = await pdd.collect(range.adapter, pdd.win, { queryMode: 'pay_time' });
  const source = pdd.detailRow(fields);
  const detail = pdd.setup(() => ({ order_detail_response: source }));
  const single = await detail.adapter.getPddOrderDetail(String(source.order_sn), pdd.ctx);
  expect(dto.display).toEqual({
    title: '合成品',
    shop_name: '样品店',
    image_url,
    quantity: 3,
    commission_rate_bp: 1270,
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.display).toEqual(dto.display);
  expect(single).toMatchObject({ display: dto.display });
  expect(dto.promotion_rate).toBe(127n);
  expect(dto).not.toHaveProperty('quantity');
  expect(dto).not.toHaveProperty('refunded_quantity');
});

it('[AC-B1-08zzp#2] 淘宝补全图片协议，按总佣金百分比取值，件数仅展示', async () => {
  const dto = await tb.one(
    tb.row({
      item_title: ' 合成样品 ',
      seller_shop_title: ' 测试店 ',
      item_img: '//img.example.test/item.jpg',
      item_num: tb.num('7'),
      total_commission_rate: '12.34',
      refund_tag: tb.num('1'),
    }),
  );
  expect(dto.display).toEqual({
    title: '合成样品',
    shop_name: '测试店',
    image_url,
    quantity: 7,
    commission_rate_bp: 1234,
  });
  expect(dto).not.toHaveProperty('quantity');
  expect(dto).not.toHaveProperty('refunded_quantity');
});

it('[AC-B1-08zzp#3] 京东请求商品信息，件数与退件数保留在顶层', async () => {
  const { requests, adapter } = jd.wire(
    jd.pageAnswer([
      [
        jd.row({
          skuName: ' 试样 ',
          goodsInfo: { imageUrl: image_url, shopName: ' 样品店 ' },
          commissionRate: jd.num('6.25'),
          skuNum: jd.num('5'),
          skuReturnNum: jd.num('2'),
        }),
      ],
    ]),
  );
  const { orders } = await jd.collect(adapter);
  expect(requests[0]).toMatchObject({ fields: 'goodsInfo' });
  expect(orders[0]).toMatchObject({
    quantity: 5,
    refunded_quantity: 2,
    display: {
      title: '试样',
      image_url,
      shop_name: '样品店',
      quantity: null,
      commission_rate_bp: 625,
    },
  });
});

it('[AC-B1-08zzp#4] 京东缺失或畸形商品信息不丢单、不影响其余业务字段', async () => {
  const { display, ...base } = await jd.one(
    jd.row({ skuName: null, goodsInfo: null, commissionRate: null }),
  );
  expect(display).toEqual(empty);
  for (const goodsInfo of [false, { shopName: [], imageUrl: 'javascript:bad' }]) {
    const dto = await jd.one(jd.row({ skuName: ' \0 ', goodsInfo, commissionRate: 'bad' }));
    expect(dto).toEqual({ ...base, display: empty });
  }
});

it('[AC-B1-08zzp#5] 拼多多展示件数与费率含上下界，越界值不截断也不丢单', async () => {
  for (const [goods_quantity, promotion_rate, quantity, commission_rate_bp] of [
    [1, 0, 1, 0],
    [2147483647, 1000, 2147483647, 10000],
    [2147483648, 1001, null, null],
    [0, 127, null, 1270],
    [1.5, 127, null, 1270],
    [-1, 127, null, 1270],
  ] as const) {
    const dto = await pdd.oneIncrement(
      pdd.row({ goods_quantity, promotion_rate, mall_name: '测试店' }),
    );
    expect(dto.display).toMatchObject({ quantity, commission_rate_bp, shop_name: '测试店' });
    expect(dto.promotion_rate).toBe(BigInt(promotion_rate));
  }
});

it('[AC-B1-08zzp#6] 淘宝拒绝非绝对网络图片，坏件数与空店名不影响标题及比例', async () => {
  const badDisplay = {
    pub_share_fee_for_commission: '6.66',
    item_img: 'https://img.example.test:bad/a.jpg',
    seller_shop_title: [],
    item_title: ' \0 ',
  };
  for (const [patch, field, quantity, commission_rate_bp] of [
    [{}, null, 1, 900],
    [{ item_num: tb.num('2.5') }, 'item_num', null, 900],
    [{ total_commission_rate: '100.01' }, 'total_commission_rate', 1, null],
  ] as const) {
    const run = tb.setup(tb.onePage([tb.row({ ...badDisplay, ...patch })]));
    const { orders } = await tb.collect(run.adapter);
    expect(orders[0]?.display).toEqual({ ...empty, quantity, commission_rate_bp });
    expect(run.orderWarn.mock.calls).toEqual(
      field === null ? [] : [[{ event: 'taobao_order_field_invalid', field }]],
    );
  }
  for (const item_img of [
    'https://img.example.test:bad/a.jpg',
    '/item.jpg',
    'ftp://img.example.test/x',
    'https://',
    'data:text/plain,x',
    'img.example.test/x',
  ]) {
    const dto = await tb.one(
      tb.row({
        item_img,
        item_title: '测\0试',
        seller_shop_title: ' \0 ',
        item_num: tb.num('2.5'),
      }),
    );
    expect(dto.display).toEqual({ ...empty, title: '测试', commission_rate_bp: 900 });
  }
});

it('[AC-B1-08zzp#7] 京东百分比越界只清空展示比例', async () => {
  for (const commissionRate of [jd.num('-0.01'), jd.num('100.01')]) {
    const dto = await jd.one(jd.row({ commissionRate, skuName: '保留标题' }));
    expect(dto.display).toMatchObject({ commission_rate_bp: null, title: '保留标题' });
  }
});

it('[AC-B1-08zzp#8] 展示整体不进入旧订单哈希，顶层件数仍参与', () => {
  const base = order({ quantity: 2 });
  const display = {
    title: '样品',
    shop_name: '测试店',
    image_url,
    quantity: 9,
    commission_rate_bp: 123,
  };
  const hash = orderContentHash(base);
  expect(orderContentHash({ ...base, display })).toBe(hash);
  expect(orderContentHash({ ...base, display: empty })).toBe(hash);
  expect(orderContentHash({ ...base, quantity: 3 })).not.toBe(hash);
});
