// B2-19a 源码旁单元测试：归档重映射用该 App 的商品键模式（FU-JD-REMAP-PRODUCT-KEY-MODE）。报文全部合成，不是录制；
// 不连库：归档行由脚本化驱动回。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';
import { gzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { JdUnionAdapter } from '../infra/jd/jd-adapter.ts';
import { JD_ORDER_KEYS, type JdProductKeyMode } from '../infra/jd/orders.ts';
import { createJdArchivedOrders, type JdArchivedOrdersDeps } from './jd-archived-orders.ts';

const APP = 'app-synthetic';
const PAYLOAD_ID = '4242';
const SYNCED = '2026-11-02T02:00:00.000Z';
const BEFORE_PAY = '2026-11-20T15:59:59.999Z';
const PAST = '2026-11-20T16:00:00.000Z';
/** 归档行的入档时刻，原样带出（不取此刻的时钟）。 */
const FETCHED = new FixedClock(SYNCED).now();

function rowOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '9001',
    orderId: 3123456789012345,
    parentId: 0,
    skuId: 100012345678,
    itemId: 'synthAseg-Bseg',
    positionId: 3100000001,
    subUnionId: 'n_synthetic',
    validCode: 17,
    orderTime: '2026-10-30 10:00:01',
    modifyTime: '2026-10-31 12:30:02',
    finishTime: '2026-10-31 12:00:00',
    payMonth: 20261120,
    estimateFee: 1.23,
    actualFee: 7.89,
    estimateCosPrice: 45.6,
    actualCosPrice: 44.1,
    ...overrides,
  };
}

function bodyOf(rows: readonly unknown[]): string {
  return JSON.stringify({
    [JD_ORDER_KEYS.envelope]: {
      code: '0',
      [JD_ORDER_KEYS.resultKey]: JSON.stringify({ code: 200, hasMore: false, data: rows }),
    },
  });
}

/** 同步时的 DTO：生产适配器在 SYNCED 取到同一份正文。 */
async function synced(body: string, mode: JdProductKeyMode) {
  const adapter = new JdUnionAdapter({
    clock: new FixedClock(SYNCED),
    credentials: async () => ({ appKey: 'k', appSecret: 's' }),
    transport: async () => {
      const response = { status: 200, headers: {}, body };
      Object.defineProperty(response, 'raw_payload_id', { value: PAYLOAD_ID });
      return response;
    },
    endpoint: {
      platform: 'jd',
      mode: 'live',
      baseUrl: 'https://jd-gateway.invalid/routerjson',
      quotaKey: 'jd-example',
    },
    productKeyMode: { read: async () => mode },
    settleByPayMonth: { read: async () => true },
  });
  const page = await adapter.listOrders(
    { from: '2026-11-02T01:00:00Z', to: '2026-11-02T02:00:00Z' },
    {},
    { appId: APP, requestId: 'req', purpose: 'order_sync' },
  );
  return page.items;
}

function archive(body: string | null, now: string, deps: Partial<JdArchivedOrdersDeps> = {}) {
  const asked: (readonly unknown[])[] = [];
  class ScriptedDriver extends DummyDriver {
    override acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve({
        executeQuery<R>(compiled: { parameters: readonly unknown[] }): Promise<QueryResult<R>> {
          asked.push(compiled.parameters);
          const rows = body === null ? [] : [{ payload: gzipSync(body), fetched_at: FETCHED }];
          return Promise.resolve({ rows: rows as R[] });
        },
        streamQuery() {
          throw new Error('not used');
        },
      });
    }
  }
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new ScriptedDriver(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const archived = createJdArchivedOrders({ db, clock: new FixedClock(now), ...deps });
  const read = (subOrderId = '9001') =>
    archived.read({ appId: APP, rawPayloadId: PAYLOAD_ID, subOrderId });
  return { read, asked };
}

// 错实现：补拉不读商品键模式（恒 item）：sku 模式的 App 重映射后 item_id 变成 itemId，改写 orders.raw_item_id。
it.each([
  ['sku', '100012345678'],
  ['item', 'synthAseg-Bseg'],
] as const)(
  '[AC-B2-19a-UNIT#17] 商品键模式 %s：未到 payMonth 的单重映射出的 DTO 与同模式同步的逐字段相同（item_id %s）',
  async (mode, itemId) => {
    const body = bodyOf([rowOf({ id: '9000' }), rowOf()]);
    const modes = vi.fn(async () => mode);
    const { read, asked } = archive(body, BEFORE_PAY, {
      productKeyMode: { read: modes },
      settleByPayMonth: { read: async () => true },
    });
    const original = (await synced(body, mode))[1];
    expect(original).toMatchObject({ sub_order_id: '9001', item_id: itemId });
    expect(await read()).toEqual({ kind: 'order', order: original, fetchedAt: FETCHED });
    expect(modes).toHaveBeenCalledWith(APP);
    expect(asked[0]).toEqual(expect.arrayContaining([BigInt(PAYLOAD_ID), APP, 'jd', 'order']));
  },
);

it('[AC-B2-19a-UNIT#18] payMonth 过后：除结算佣金与结算时间外与同步的 DTO 相同；开关只在该行已过时读', async () => {
  const body = bodyOf([rowOf(), rowOf({ id: '9002', payMonth: 20261231 })]);
  const settle = vi.fn(async () => true);
  const deps = { settleByPayMonth: { read: settle } };
  const { read } = archive(body, PAST, deps);
  await read('9002');
  expect(settle).not.toHaveBeenCalled();
  const [original] = await synced(body, 'item');
  expect(await read()).toEqual({
    kind: 'order',
    order: {
      ...original,
      settle_commission_fen: 789n,
      settled_at: new FixedClock('2026-11-19T16:00:00.000Z').now(),
    },
    fetchedAt: FETCHED,
  });
  expect(settle).toHaveBeenCalledExactlyOnceWith(APP);
});

// 错实现：读失败吞掉，按 item / 按关继续映射。
it('[AC-B2-19a-UNIT#19] 商品键模式或开关读失败：读归档失败，不回落', async () => {
  const body = bodyOf([rowOf()]);
  const down = async (): Promise<never> => {
    throw new Error('unit: config store down');
  };
  const mode = archive(body, PAST, { productKeyMode: { read: down } });
  await expect(mode.read()).rejects.toThrow('config store down');
  const settle = archive(body, PAST, { settleByPayMonth: { read: down } });
  await expect(settle.read()).rejects.toThrow('config store down');
});

it('[AC-B2-19a-UNIT#20] 同一页同一子订单有多行取最后一行；归档不在与页里没有该行各报各的', async () => {
  const body = bodyOf([rowOf(), rowOf({ actualFee: 6.5 })]);
  const settleByPayMonth = { read: async () => true };
  expect(await archive(body, PAST, { settleByPayMonth }).read()).toMatchObject({
    kind: 'order',
    order: { settle_commission_fen: 650n },
  });
  expect(await archive(body, PAST).read('9009')).toEqual({ kind: 'row_missing' });
  expect(await archive(null, PAST).read()).toEqual({ kind: 'payload_missing' });
});
