// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ORDERS, SERVER_MSG, SYNCS, createServer, diff, failure, syncResult } from './fixtures.ts';
import {
  CLOSE,
  FLOW_TIMEOUT,
  ORDER,
  SYNC,
  action,
  click,
  compact,
  disabled,
  dismissDrawer,
  expectEntries,
  expectNoStepUp,
  freshNotice,
  matching,
  mount,
  notices,
  openDetail,
  row,
} from './helpers.ts';

it(
  '[AC-F1-08ef-UNION#1] 去订单详情用第一个冒号和井号拆出平台与子订单号，正确编码且不写入',
  async () => {
    const orderNo = 'A:42+7&x=中文?';
    const item = diff(1, 'union_mismatch', 'open', {
      ref_id: 'jd:' + orderNo + '#COMMISSION_ZERO#event-42',
    });
    const server = createServer([item]);
    await mount(server, undefined, true);
    const detail = await openDetail(server, item);
    expect(server.writes()).toEqual([]);
    await click(action(detail, ORDER));
    await waitFor(() => {
      expect(window.location.pathname).toBe('/orders');
      expect(server.reads(ORDERS).length).toBeGreaterThan(0);
    });
    const search = new URLSearchParams(window.location.search);
    expect([...search.keys()].sort()).toEqual(['platform', 'q']);
    expect(search.get('platform')).toBe('jd');
    expect(search.get('q')).toBe(orderNo);
    expect(window.location.hash).toBe('');
    expect(server.reads(ORDERS)[0]?.query).toMatchObject({ platform: 'jd', q: orderNo });
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08ef-UNION#2] 无法拆分、平台不支持或非 order 关联时不出联盟入口，同账号合法关联仍正常显示',
  async () => {
    const cases = [
      { ref_id: 'sub-001' },
      { ref_id: ':sub-002' },
      { ref_id: 'jd:#COMMISSION_ZERO#event-003' },
      { ref_id: 'unknown:sub-004' },
      { ref_id: 'jd:sub-005', ref_type: 'withdrawal' },
      { ref_id: 'taobao#event:sub-006' },
    ] as const;
    const invalid = cases.map((overrides, index) =>
      diff(index + 1, 'union_mismatch', 'open', overrides),
    );
    const good = diff(20, 'union_mismatch');
    const server = createServer([...invalid, good]);
    await mount(server);
    for (const item of invalid) {
      expectEntries(await openDetail(server, item), [CLOSE], item.ref_id);
      await dismissDrawer(item);
    }
    expectEntries(await openDetail(server, good), [CLOSE, ORDER, SYNC], good.ref_id);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  [
    '[AC-F1-08ef-UNION#3] 同步已创建',
    () => syncResult(false),
    /同步.{0,8}(?:已提交|已加入|排队|队列)/,
  ],
  ['[AC-F1-08ef-UNION#4] 同步已复用', () => syncResult(true), /(?:已有|复用|相同条件|相同请求)/],
  ['[AC-F1-08ef-UNION#5] 同步无权限', () => failure(403, 10403), /权限/],
  [
    '[AC-F1-08ef-UNION#6] 同步断网',
    () => Promise.reject(new Error('fake network failure')),
    /网络|连接/,
  ],
  ['[AC-F1-08ef-UNION#7] 同步被限流', () => failure(429, 42901), /频繁|稍后再试|限流/],
  [
    '[AC-F1-08ef-UNION#8] 站长授权暂停',
    () => failure(422, 30156, { platform: 'pdd' }),
    /授权.{0,8}(?:暂停|停用)/,
  ],
] as const)(
  '%s 时按订单页结果提示，飞行中连点只发一次，差错单不自动结案',
  async (_title, reply, message) => {
    const orderNo = 'S:9001';
    const item = diff(1, 'union_mismatch', 'processing', {
      ref_id: 'pdd:' + orderNo + '#COMMISSION_ZERO#event-1',
    });
    const server = createServer([item]);
    const pending = Promise.withResolvers<Response>();
    server.once('POST', SYNCS, () => pending.promise);
    await mount(server);
    const detail = await openDetail(server, item);
    expect(server.writes()).toEqual([]);
    const before = notices();
    const sync = action(detail, SYNC);
    await click(sync, true);
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    expect(matching(detail, SYNC).filter((button) => !disabled(button))).toHaveLength(0);
    await click(sync);
    expect(server.writes()).toHaveLength(1);
    expectNoStepUp();
    const request = server.writes()[0]!;
    expect(request.method).toBe('POST');
    expect(request.path).toBe(SYNCS);
    expect(JSON.parse(request.raw)).toEqual({ platform: 'pdd', order_nos: [orderNo] });
    expect(request.headers.has('Idempotency-Key')).toBe(false);
    expect(request.headers.has('X-Step-Up-Token')).toBe(false);

    // reply() may reject like a fetch; settle the already pending request inside act.
    await act(async () => {
      try {
        pending.resolve(await reply());
      } catch (cause) {
        pending.reject(cause);
      }
    });
    await waitFor(() => expect(freshNotice(before)).toMatch(message));
    expect(freshNotice(before)).not.toContain(SERVER_MSG);
    expect(compact(row(item).textContent)).toContain('处理中');
    expect(compact(detail.textContent)).toContain('处理中');
    expect(matching(detail, CLOSE)).toHaveLength(1);
    expect(server.writes()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);
