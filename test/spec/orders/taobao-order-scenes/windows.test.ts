import { expect, it, vi } from 'vitest';
import { fetchWindow } from '../../../../apps/api/src/modules/orders/application/fetch-window.ts';
import type { OrderSyncRequestProgress } from '../../../../apps/api/src/modules/orders/infra/order-sync-requests.ts';
import { handleManualSyncJob } from '../../../../apps/api/src/modules/orders/jobs/manual-sync.ts';
import { handleOrderRescanWindow } from '../../../../apps/api/src/modules/orders/jobs/order-rescan.ts';
import { handleOrderSyncWindow } from '../../../../apps/api/src/modules/orders/jobs/order-sync.ts';
import type { OrderScene, UnionOrder } from '../../../../apps/api/src/modules/union/index.ts';
import { ctx, win } from '../../union/taobao-orders/kit.ts';
import { capture } from '../attribution/kit.ts';
import { fixture, job, order } from '../rescan/kit.ts';
import { hourWindow, taobaoAccount } from '../taobao-rescan-tiers/kit.ts';

const rescan = hourWindow();
const increment = {
  app_id: rescan.app_id,
  platform: 'taobao',
  union_account_id: rescan.union_account_id,
  scene: '-',
  query_kind: 'increment',
  window_start: rescan.window_start,
  window_end: rescan.window_end,
} as const;
const syncId = '20000000-0000-4000-8000-0000000000bb';
const jobs = ['增量', '回扫', '手动'] as const;
type Task = (typeof jobs)[number];

function windows(scenes?: readonly OrderScene[], failure?: Error) {
  const f = fixture({ accounts: [taobaoAccount], cursor: increment.window_start });
  const adapter = { listOrders: f.listOrders, ...(scenes ? { orderScenes: scenes } : {}) };
  const deps = {
    ...f.handler,
    registry: { get: () => adapter },
    cursors: f.ruleTableCaps.cursors,
  };
  const finish = vi.fn<OrderSyncRequestProgress['finish']>().mockResolvedValue(undefined);
  f.listOrders.mockImplementation(async (_, { orderScene, cursor }) => {
    if (failure && orderScene === 1 && cursor) throw failure;
    // 两路游标文本碰巧相同，第二路的第一页仍须从头取。
    const id = cursor ? (orderScene === 2 ? 'channel-only' : 'ordinary-only') : 'shared';
    const item: UnionOrder = {
      ...order(id),
      order_id: 'same-parent',
      platform: 'taobao',
      ...(orderScene === 1 ? { relation_unreported: true } : {}),
    };
    return { items: [item], nextCursor: cursor ? null : 'page-two' };
  });
  function run(task: Task) {
    if (task === '回扫') {
      return handleOrderRescanWindow(job(rescan), { ...deps, platforms: ['taobao'] });
    }
    if (task === '增量') return handleOrderSyncWindow({ ...job(increment), name: 'window' }, deps);
    const payload = { ...increment, sync_id: syncId, sync_seq: 0 };
    return handleManualSyncJob(
      { ...job(payload), name: 'manual_window' },
      {
        ...deps,
        requests: {
          status: async () => 'running',
          start: async () => undefined,
          finish,
        },
      },
    );
  }
  return {
    ...f,
    adapter,
    finish,
    run,
    options: () => f.listOrders.mock.calls.map(([, opt]) => opt),
  };
}

it.each(jobs)('[AC-B1-04zzzzt#6] %s 按声明逐路翻完，未声明时每页都省略场景键', async (task) => {
  const base = { queryMode: 'increment', ...(task === '回扫' ? { timeBasis: 'pay' } : {}) };
  const legacy = windows();
  await legacy.run(task);
  expect(legacy.options()).toStrictEqual([base, { ...base, cursor: 'page-two' }]);

  const f = windows([2, 1]);
  expect(await capture(() => f.run(task))).toMatchObject({ ok: true });
  expect(f.options()).toStrictEqual([
    { ...base, orderScene: 2 },
    { ...base, orderScene: 2, cursor: 'page-two' },
    { ...base, orderScene: 1 },
    { ...base, orderScene: 1, cursor: 'page-two' },
  ]);
  expect(f.process.mock.calls.map(([item]) => item.sub_order_id)).toEqual([
    'shared',
    'channel-only',
    'shared',
    'ordinary-only',
  ]);
  if (task === '手动') {
    expect(f.advance).not.toHaveBeenCalled();
    expect(f.finish).toHaveBeenCalledExactlyOnceWith(increment.app_id, syncId, 0, {
      status: 'done',
      fetched: 3,
      stored: 0,
    });
  } else {
    expect(f.advance).toHaveBeenCalledTimes(1);
    expect(f.advance.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.process.mock.invocationCallOrder.at(-1)!,
    );
    expect(f.cursor()).toBe(increment.window_end);
  }
});

it.each(jobs)('[AC-B1-04zzzzt#7] %s 第二路末页失败，整窗失败且水位不动', async (task) => {
  const failure = new Error('synthetic second scene unavailable');
  const f = windows([2, 1], failure);
  expect(await capture(() => f.run(task))).toEqual({ ok: false, error: failure });
  expect(f.options().map((opt) => opt.orderScene)).toEqual([2, 2, 1, 1]);
  expect(f.advance).not.toHaveBeenCalled();
  expect(f.cursor()).toBe(increment.window_start);
  expect(f.finish).not.toHaveBeenCalled();
});

it('[AC-B1-04zzzzt#8] fetchWindow 以适配器声明顺序为准，每路从首页重新开始', async () => {
  const f = windows([1, 2]);
  await fetchWindow(win, {
    adapter: f.adapter,
    call: ctx,
    onPage: async () => undefined,
    onRejected: async () => undefined,
  });
  expect(f.options().map(({ orderScene, cursor }) => [orderScene, cursor])).toEqual([
    [1, undefined],
    [1, 'page-two'],
    [2, undefined],
    [2, 'page-two'],
  ]);
});
