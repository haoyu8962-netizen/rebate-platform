import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { orderContentHash } from '../../../../apps/api/src/modules/orders/domain/content-hash.ts';
import {
  withDataokeAuthAlert,
  type OrderScene,
  type UnionAdapter,
} from '../../../../apps/api/src/modules/union/index.ts';
import {
  collect,
  ctx,
  govern,
  listed,
  num,
  onePage,
  pageData,
  positionOf,
  rejection,
  reply,
  rowOf,
  setup,
  win,
} from '../../union/taobao-orders/kit.ts';

it('[AC-B1-04zzzzt#1] 淘宝、治理和大淘客告警三层都声明先渠道后全量，翻页保留场景和付款时间口径', async () => {
  const { adapter, requests, clock } = setup((q) => {
    const first = q.positionIndex === undefined;
    return reply(pageData([rowOf(first ? 1 : 2)], { hasNext: first, position: positionOf(0, 1) }));
  });
  const governed = govern(adapter, () => true);
  const watched = withDataokeAuthAlert(governed, {
    clock,
    account: async () => 'synthetic-account',
    logger: { error: vi.fn() },
  });
  const layers: UnionAdapter[] = [adapter, governed, watched];
  for (const layer of layers) expect(layer.orderScenes).toEqual([2, 1]);
  for (const orderScene of [2, 1] as const) {
    const result = await collect(watched, win, { orderScene, timeBasis: 'pay' });
    expect(result.orders).toHaveLength(2);
  }
  expect(requests.map((q) => [q.orderScene, q.queryType, q.positionIndex])).toEqual([
    ['2', '2', undefined],
    ['2', '2', positionOf(0, 1)],
    ['1', '2', undefined],
    ['1', '2', positionOf(0, 1)],
  ]);
});

it('[AC-B1-04zzzzt#2] 缺省仍查 1，只有显式 1 缺渠道号才标记未报告，收集坏行时也一样', async () => {
  const relation = '817000231';
  const paid = { tk_status: num('12'), tk_earning_time: undefined };
  const rows = [
    { ...rowOf(1), ...paid },
    { ...rowOf(2), ...paid, relation_id: num(relation) },
  ];
  const { adapter, requests } = setup(onePage(rows));
  for (const call of [ctx, { ...ctx, rowErrors: 'collect' as const }]) {
    for (const opt of [{}, { orderScene: 1 }, { orderScene: 2 }] as const) {
      const { items } = await listed(adapter.listOrders(win, opt, call));
      expect(items).toHaveLength(2);
      expect(items[0]?.attr_params?.relation_id).toBeNull();
      expect(items[1]?.attr_params?.relation_id).toBe(relation);
      expect(items[1]).not.toHaveProperty('relation_unreported');
      if ('orderScene' in opt && opt.orderScene === 1) {
        expect(items[0]).toHaveProperty('relation_unreported', true);
      } else {
        expect(items[0]).not.toHaveProperty('relation_unreported');
      }
    }
  }
  expect(requests.map((q) => q.orderScene)).toEqual(['1', '1', '2', '1', '1', '2']);
});

it.each([0, 3, -1, '2', null])(
  '[AC-B1-04zzzzt#3] 非法场景 %j 在读推广位、凭据和发请求前拒绝',
  async (value) => {
    const f = setup();
    const orderScene = value as OrderScene;
    await rejection(() => f.adapter.listOrders(win, { orderScene }, ctx), 'invalid_dto');
    expect(f.orderSlots).not.toHaveBeenCalled();
    expect(f.dataokeCredentials).not.toHaveBeenCalled();
    expect(f.taobaoCredentials).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
    expect(f.taobaoTransport).not.toHaveBeenCalled();
  },
);

it.each([1, 2] as const)(
  '[AC-B1-04zzzzt#4] 场景 %i 的游标不能交给另一路，拒绝前不读取配置或发送请求',
  async (orderScene) => {
    const f = setup((q) => reply(pageData([rowOf(1)], { hasNext: !q.positionIndex })));
    const first = await listed(f.adapter.listOrders(win, { orderScene }, ctx));
    expect(first.nextCursor).toBeTypeOf('string');
    const opt = { cursor: first.nextCursor!, orderScene: orderScene === 1 ? 2 : 1 } as const;
    f.orderSlots.mockClear();
    f.dataokeCredentials.mockClear();
    f.transport.mockClear();
    await rejection(() => f.adapter.listOrders(win, opt, ctx), 'invalid_dto');
    expect(f.orderSlots).not.toHaveBeenCalled();
    expect(f.dataokeCredentials).not.toHaveBeenCalled();
    expect(f.taobaoCredentials).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
    expect(f.taobaoTransport).not.toHaveBeenCalled();
  },
);

it('[AC-B1-04zzzzt#5] 未报告标志和 special_id 不改变旧哈希，补报真实渠道号会改变哈希', async () => {
  const { adapter } = setup(onePage([rowOf(3)]));
  const { orders } = await collect(adapter);
  expect(orders).toHaveLength(1);
  const order = orders[0]!;
  const hash = orderContentHash(order);
  expect(orderContentHash({ ...order, relation_unreported: true })).toBe(hash);
  const attr_params = { ...order.attr_params!, relation_id: '817000232' };
  expect(orderContentHash({ ...order, attr_params })).not.toBe(hash);

  const original = {
    platform: 'taobao' as const,
    order_id: 'o',
    paid_fen: 100n,
    commission_fen: 1n,
    special_id: null,
  };
  const canonical =
    '{"commission_fen":"1","order_id":"o","paid_fen":"100","platform":"taobao","special_id":null}';
  const expected = createHash('sha256').update(canonical).digest('hex');
  expect(orderContentHash(original)).toBe(expected);
  expect(orderContentHash({ ...original, special_id: '817000231' })).toBe(expected);
});
