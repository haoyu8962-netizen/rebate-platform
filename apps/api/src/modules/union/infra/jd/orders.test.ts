import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../../platform/index.ts';
import { UnionError, type CallCtx } from '../../domain/types.ts';
import type { UnionTransport, UnionTransportRequest } from '../replay.ts';
import { JdUnionAdapter } from './jd-adapter.ts';
import { JD_ORDER_KEYS } from './orders.ts';

// 规则测试没钉住的行为。报文全部合成，不是任何京东接口的录制。
const win = { from: '2026-10-30T02:00:00Z', to: '2026-10-30T03:00:00Z' };
const ctx: CallCtx = { appId: 'app-synthetic', requestId: 'req-synthetic', purpose: 'order_sync' };

function orderRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '2026103012345678901',
    orderId: 3123456789012345,
    parentId: 0,
    skuId: 100012345678,
    itemId: 'synthAseg-Bseg',
    positionId: 3100000001,
    subUnionId: 'n_synthetic',
    validCode: 16,
    orderTime: '2026-10-30 10:00:01',
    modifyTime: '2026-10-30 10:30:02',
    finishTime: '',
    estimateFee: 1.23,
    actualFee: 0.0,
    estimateCosPrice: 45.6,
    actualCosPrice: 0.0,
    ...overrides,
  };
}

function setup(innerOf: (orderReq: Record<string, unknown>) => unknown) {
  const transport = vi.fn<UnionTransport>(async (request: UnionTransportRequest) => {
    const parameters = new URLSearchParams(request.body ?? '').get('360buy_param_json') ?? '{}';
    const { orderReq } = JSON.parse(parameters) as { orderReq: Record<string, unknown> };
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        [JD_ORDER_KEYS.envelope]: {
          code: '0',
          [JD_ORDER_KEYS.resultKey]: JSON.stringify(innerOf(orderReq)),
        },
      }),
    };
  });
  const adapter = new JdUnionAdapter({
    clock: new FixedClock('2026-10-30T15:55:42.000Z'),
    credentials: async () => ({ appKey: 'k', appSecret: 's' }),
    transport,
    endpoint: {
      platform: 'jd',
      mode: 'live',
      baseUrl: 'https://jd-gateway.invalid/routerjson',
      quotaKey: 'jd-example',
    },
  });
  return { adapter, transport };
}

function single(row: Record<string, unknown>) {
  return setup(() => ({ code: 200, hasMore: false, data: [row] })).adapter.listOrders(win, {}, ctx);
}

it('[AC-B1-04zb#82] 末页满页 hasMore 仍为 true，下一页 data 与 hasMore 都缺：正常翻完（D10-524）', async () => {
  const { adapter, transport } = setup((orderReq) =>
    orderReq.pageIndex === 1
      ? { code: 200, hasMore: true, data: [orderRow()] }
      : { code: 200, message: 'success', requestId: 'synthetic-request' },
  );
  const first = await adapter.listOrders(win, {}, ctx);
  expect(first.items).toHaveLength(1);
  expect(first.nextCursor).not.toBeNull();
  const next = { cursor: first.nextCursor! };
  await expect(adapter.listOrders(win, next, ctx)).resolves.toEqual({
    items: [],
    nextCursor: null,
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([
  ['data 不是数组', { hasMore: false, data: 'not-a-list' }],
  ['data 为空而 hasMore 为 true', { hasMore: true, data: [] }],
  ['缺 data 却有 hasMore', { hasMore: false }],
  ['有 data 而缺 hasMore', { data: [orderRow()] }],
  ['hasMore 非布尔', { hasMore: 'false', data: [orderRow()] }],
] as const)('[AC-B1-04zb#89] 翻页途中 %s 仍报 UnionError', async (_name, members) => {
  const { adapter } = setup(() => ({ code: 200, ...members }));
  await expect(adapter.listOrders(win, { cursor: 'jd-order:2' }, ctx)).rejects.toBeInstanceOf(
    UnionError,
  );
});

it.each([
  ['非数字', 'not-a-number'],
  ['负数', -1],
  ['null', null],
] as const)('[AC-B1-04zb#83] 未完成单的 actualFee、actualCosPrice 是%s：不读', async (_n, bad) => {
  const page = await single(orderRow({ actualFee: bad, actualCosPrice: bad }));
  expect(page.items[0]).toMatchObject({ settle_commission_fen: null, paid_fen: 4560n });
});

it('[AC-B1-04zl-UNIT#1] validCode 17 且 payMonth 非 0：settle、settled_at 仍是 null，est 取 actualFee', async () => {
  const page = await single(
    orderRow({ validCode: 17, payMonth: 20261120, actualFee: 7.89, actualCosPrice: 44.1 }),
  );
  expect(page.items[0]).toMatchObject({
    settle_commission_fen: null,
    settled_at: null,
    est_commission_fen: 789n,
    commission_fen: 789n,
    paid_fen: 4410n,
  });
});

it('[AC-B1-04zb#84] 请求不带 positionId，别的推广位与无效单照常返回', async () => {
  const seen: Record<string, unknown>[] = [];
  const { adapter } = setup((orderReq) => {
    seen.push(orderReq);
    return {
      code: 200,
      hasMore: false,
      data: [orderRow({ positionId: 3199999999, validCode: 3 })],
    };
  });
  const page = await adapter.listOrders(win, {}, ctx);
  expect(Object.keys(seen[0]!)).not.toContain('positionId');
  expect(page.items).toHaveLength(1);
  expect(page.items[0]?.raw_status).toBe('3');
});

it('[AC-B1-04zb#85] 待付款单不读 orderTime，空值不影响该行', async () => {
  const page = await single(orderRow({ validCode: 15, orderTime: '' }));
  expect(page.items[0]).toMatchObject({ paid_at: null, deposit_paid_at: null });
});

it.each(['2026-02-30 10:00:00', '2026-10-30 24:00:00', '2026-13-01 10:00:00'])(
  '[AC-B1-04zb#86] 不存在的时刻 %s → invalid_dto，不滚到别的日期',
  async (modifyTime) => {
    await expect(single(orderRow({ modifyTime }))).rejects.toMatchObject({
      code: 'invalid_dto',
      platform: 'jd',
    });
  },
);

it.each([
  ['别的查询的游标', { cursor: 'inc:2' }],
  ['第 1 页的游标', { cursor: 'jd-order:1' }],
  ['不支持的查询方式', { queryMode: 'pay_time' }],
] as const)('[AC-B1-04zb#87] %s → invalid_dto，不发请求', async (_name, options) => {
  const { adapter, transport } = setup(() => ({ code: 200, hasMore: false, data: [] }));
  await expect(adapter.listOrders(win, options, ctx)).rejects.toMatchObject({
    code: 'invalid_dto',
  });
  expect(transport).not.toHaveBeenCalled();
});

it('[AC-B1-04zb#88] 缺 itemId 时 item 模式给 null，不用 skuId 顶替', async () => {
  const page = await single(orderRow({ itemId: '' }));
  expect(page.items[0]?.item_id).toBeNull();
});

// 错实现：每次 listOrders 都读开关（没有候选行的页也多读一个配置键），或每行读一次。
it('[AC-B2-19a-UNIT#21] 已结算开关：页里有 17 且 payMonth 已过的行才读，一页一次', async () => {
  const read = vi.fn(async () => true);
  const list = async (rows: readonly unknown[]) => {
    const adapter = new JdUnionAdapter({
      clock: new FixedClock('2026-10-30T15:55:42.000Z'),
      credentials: async () => ({ appKey: 'k', appSecret: 's' }),
      transport: async () => ({
        status: 200,
        headers: {},
        body: JSON.stringify({
          [JD_ORDER_KEYS.envelope]: {
            code: '0',
            [JD_ORDER_KEYS.resultKey]: JSON.stringify({ code: 200, data: rows, hasMore: false }),
          },
        }),
      }),
      endpoint: {
        platform: 'jd',
        mode: 'live',
        baseUrl: 'https://jd-gateway.invalid/routerjson',
        quotaKey: 'jd-example',
      },
      settleByPayMonth: { read },
    });
    return (await adapter.listOrders(win, {}, ctx)).items;
  };
  const past = orderRow({ validCode: 17, actualFee: 7.89, payMonth: 20261029 });
  await list([]);
  await list([
    orderRow({ payMonth: 20261029 }),
    { ...past, payMonth: 20261030 },
    { ...past, payMonth: 0 },
    { ...past, payMonth: '00001029' },
  ]);
  expect(read).not.toHaveBeenCalled();
  const items = await list([past, { ...past, id: '2' }]);
  expect(items.map((order) => order.settle_commission_fen)).toEqual([789n, 789n]);
  expect(read).toHaveBeenCalledExactlyOnceWith('app-synthetic');
});

/** 一好一坏两行的订单页；metadata 是归档传输挂在响应上的不可枚举属性。 */
async function pageWith(metadata: Record<string, unknown>, gate = false) {
  const requests: UnionTransportRequest[] = [];
  const adapter = new JdUnionAdapter({
    clock: new FixedClock('2026-10-30T15:55:42.000Z'),
    credentials: async () => ({ appKey: 'k', appSecret: 's' }),
    transport: async (request) => {
      requests.push(request);
      const response = {
        status: 200,
        headers: {},
        body: JSON.stringify({
          [JD_ORDER_KEYS.envelope]: {
            code: '0',
            [JD_ORDER_KEYS.resultKey]: JSON.stringify({
              code: 200,
              hasMore: false,
              data: [orderRow(), orderRow({ id: '2026103012345678902', modifyTime: '' })],
            }),
          },
        }),
      };
      for (const [name, value] of Object.entries(metadata)) {
        Object.defineProperty(response, name, { value, enumerable: false });
      }
      return response;
    },
    endpoint: {
      platform: 'jd',
      mode: 'live',
      baseUrl: 'https://jd-gateway.invalid/routerjson',
      quotaKey: 'jd-example',
    },
  });
  const page = await adapter.listOrders(
    win,
    {},
    {
      ...ctx,
      rowErrors: 'collect',
      ...(gate ? { gateUpstream: (send) => send(new AbortController().signal) } : {}),
    },
  );
  expect(page.items).toHaveLength(1);
  expect(page.rejected).toHaveLength(1);
  return { dtos: [...page.items, ...page.rejected!], requests };
}

// 错实现：归档成功也给 receive_seq；没有号时给 null / undefined 键；不验十进制；坏行不带号。
it('[AC-B2-19c-UNIT#8] 接收号只在没有归档行 id 且是十进制串时给出，好行与坏行一致', async () => {
  for (const { dtos } of [
    await pageWith({ receive_seq: '9007199254740993' }),
    await pageWith({ receive_seq: '9007199254740993', raw_payload_id: 'not-decimal' }),
  ]) {
    for (const dto of dtos) {
      expect(dto).toMatchObject({ raw_payload_id: null, receive_seq: '9007199254740993' });
    }
  }
  for (const [metadata, rawPayloadId] of [
    [{}, null],
    [{ raw_payload_id: '41' }, '41'],
    [{ raw_payload_id: '41', receive_seq: '42' }, '41'],
    [{ receive_seq: 42 }, null],
    [{ receive_seq: '-42' }, null],
    [{ receive_seq: '' }, null],
    [{ receive_seq: '42x' }, null],
  ] as const) {
    const { dtos } = await pageWith(metadata);
    for (const dto of dtos) {
      expect(dto.raw_payload_id).toBe(rawPayloadId);
      expect(Object.hasOwn(dto, 'receive_seq')).toBe(false);
    }
  }
});

// 错实现：只有直连一路带标志；标志带到别的京东请求；标志进了表单。
it('[AC-B2-19c-UNIT#9] 取号标志只在订单请求上（直连与 gateUpstream 两路），不上线路', async () => {
  for (const gate of [false, true]) {
    const { requests } = await pageWith({}, gate);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      archiveReserveId: true,
      archive: { appId: 'app-synthetic', kind: 'order' },
    });
    expect(requests[0]!.body).not.toContain('archiveReserveId');
    expect(JSON.stringify(requests[0]!.headers)).not.toContain('archiveReserveId');
  }
  const { adapter, transport } = setup(() => ({ code: 200 }));
  await adapter
    .request('jd.union.open.synthetic.get', {}, { ...JD_ORDER_KEYS })
    .catch(() => undefined);
  await adapter.searchItems({ keyword: '合成商品' }, ctx).catch(() => undefined);
  expect(transport).toHaveBeenCalledTimes(2);
  for (const [request] of transport.mock.calls) {
    expect(request).not.toHaveProperty('archiveReserveId');
  }
});
