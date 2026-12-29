import { expect, it } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import {
  active,
  cleanArchive,
  ctx,
  detail,
  detailBody,
  expectArchivedAs,
  foreign,
  list,
  modes,
  outcome,
  own,
  sn,
  success,
  win,
  wire,
} from './kit.ts';

// 抓按适配器缓存、漏传上下文、在请求之后才开始读取。
it('[AC-B1-38c#9] 同一适配器每次列表和详情均先按本次 ctx 读一次', async () => {
  const w = wire((body) => (body.type === detail ? detailBody(active) : list([own('SYN-a')])));
  const contexts = [0, 1, 2, 3].map((i) => ({ ...ctx, requestId: `SYN-${i}` }));
  for (const [i, call] of contexts.entries()) {
    if (i % 2 === 0) {
      await success(() => w.adapter.listOrders(win, modes[i / 2]!.opt, call));
    } else {
      await success(() => w.adapter.getPddOrderDetail(sn, call));
    }
    expect(w.orderSlots).toHaveBeenCalledTimes(i + 1);
    expect(w.orderSlots).toHaveBeenNthCalledWith(i + 1, call);
    expect(w.orderSlots.mock.invocationCallOrder[i]).toBeLessThan(
      w.upstream.mock.invocationCallOrder[i]!,
    );
  }
});

// 抓吞掉读取异常、包装原异常或读取失败仍请求。
it('[AC-B1-38c#10] 两种列表和详情原样抛出清单读取失败', async () => {
  const failure = new Error('SYN-reader-failed');
  const w = wire('{}', async () => {
    throw failure;
  });
  for (const { opt } of modes) {
    const result = await outcome(() => w.adapter.listOrders(win, opt, ctx));
    expect(result.refused).toBe(failure);
  }
  expect((await outcome(() => w.adapter.getPddOrderDetail(sn, ctx))).refused).toBe(failure);
  expect(w.orderSlots).toHaveBeenCalledTimes(3);
  expect(w.calls).toEqual([]);
});

// 抓空配置静默成功或先发送再拒绝。
it('[AC-B1-38c#11] 空清单阻止两个列表请求', async () => {
  for (const { opt } of modes) {
    const w = wire(list([]), async () => []);
    const result = await outcome(() => w.adapter.listOrders(win, opt, ctx));
    expect(result.refused).toBeInstanceOf(UnionError);
    expect(result.refused).toMatchObject({ code: 'adapter_unimplemented' });
    expect(w.calls).toEqual([]);
  }
});

const full = Array.from({ length: 50 }, (_, i) => foreign(i));
const fullIds = full.map((_, i) => `${sn}-${i}`);
const tail = own('SYN-tail');

// 抓按过滤后行数探尾、逐次探页重读清单，或倒序游标跳过第一页。
it('[AC-B1-38c#12] 增量首屏全外单仍探到尾页并倒序返回全部外单', async () => {
  const w = wire(({ page }) => list(page === 1 ? full : page === 2 ? [tail] : []));
  const first = await success(() => w.adapter.listOrders(win, {}, ctx));
  expect(first.items.map((x) => x.order_id)).toEqual(['SYN-tail']);
  expect(w.orderSlots).toHaveBeenCalledTimes(1);
  expect(first.nextCursor).toBeTypeOf('string');
  const last = await success(() => w.adapter.listOrders(win, { cursor: first.nextCursor! }, ctx));
  expect(last.items.map((x) => x.order_id)).toEqual(fullIds);
  expect(last.nextCursor).toBeNull();
  expect(w.calls.at(-1)?.page).toBe(1);
  expect(w.orderSlots).toHaveBeenCalledTimes(2);
  expect(w.inserted).toHaveLength(w.calls.length);
  expect(w.warnings).toEqual([]);
  cleanArchive(w);
  for (const [i, call] of w.calls.entries()) {
    if (call.page === 1) expectArchivedAs(w.inserted[i]!, list([]));
  }
});

// 抓按归档行数为零终止付款时间翻页或改写迭代器。
it('[AC-B1-38c#13] 付款时间全外单页仍回传上游迭代器', async () => {
  const token = '000000000000000000000000000078';
  const w = wire(({ last_order_id }) =>
    last_order_id === token ? list([tail]) : list(full, token),
  );
  const opt = modes[1].opt;
  const first = await success(() => w.adapter.listOrders(win, opt, ctx));
  expect(first.items.map((x) => x.order_id)).toEqual(fullIds);
  expect(first.nextCursor).toBeTypeOf('string');
  const last = await success(() =>
    w.adapter.listOrders(win, { ...opt, cursor: first.nextCursor! }, ctx),
  );
  expect(last.items.map((x) => x.order_id)).toEqual(['SYN-tail']);
  expect(last.nextCursor).toBeNull();
  expect(w.calls.map((x) => x.last_order_id)).toEqual([undefined, token]);
  expect(w.inserted).toHaveLength(w.calls.length);
  expect(w.warnings).toEqual([]);
  cleanArchive(w);
  expectArchivedAs(w.inserted[0]!, list([], token));
});
