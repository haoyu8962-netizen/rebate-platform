// 「退款单」页签（只读）：没打开时不读；筛选参数；【详情】按单重新读取，以那次读到的状态为准。
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  accessOf,
  button,
  choose,
  click,
  createServer,
  envelope,
  mount,
  ok,
  openTab,
  pageOf,
  stubMatchMedia,
} from '../fund-ledger/testkit.tsx';
import type { PayRefund } from './model.ts';
import { PayOrdersPage } from './PayOrdersPage.tsx';

vi.setConfig({ testTimeout: 30_000 });

const t = payOrdersTexts.refunds;
const ORDERS = '/admin/v1/pay-orders';
const REFUNDS = '/admin/v1/pay-refunds';
const REFUND: PayRefund = {
  pay_refund_id: 'b0000000-0000-4000-8000-00000000a001',
  target_type: 'pay_anomaly',
  target_id: 'b0000000-0000-4000-8000-00000000b001',
  out_refund_no: 'TESTREFUND0001',
  amount_fen: 1990,
  reason_code: 'ANOMALY_RECEIPT',
  note: '测试备注',
  status: 'PROCESSING',
  channel_refund_no: null,
  operator: 'b0000000-0000-4000-8000-00000000c001',
  created_at: '2026-12-09T10:00:00+08:00',
  succeeded_at: null,
};
const ONE = `${REFUNDS}/${REFUND.pay_refund_id}`;

beforeEach(stubMatchMedia);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[F1-10m-FUND-UNIT#19] 打开页签才读退款单；按状态与对象筛选只带契约参数；没有写请求', async () => {
  const server = createServer({ [ORDERS]: ok(pageOf([])), [REFUNDS]: ok(pageOf([REFUND])) });
  await mount(server, <PayOrdersPage access={accessOf('pay.view', 'pay.refund')} />);
  await waitFor(() => expect(server.reads(ORDERS)).toHaveLength(1));
  expect(server.reads(REFUNDS)).toEqual([]);
  await openTab(payOrdersTexts.tabs.refunds);
  await waitFor(() => expect(document.body.textContent).toContain('¥19.90'));
  await choose(document.body, t.filter.status, '处理中');
  await choose(document.body, t.filter.target, '异常收款');
  const panel = document.querySelector<HTMLElement>('.ant-tabs-tabpane-active')!;
  await click(button('查询', panel));
  await waitFor(() => expect(server.reads(REFUNDS)).toHaveLength(2));
  expect(server.reads(REFUNDS)[1]!.query).toEqual({
    page: '1',
    page_size: '20',
    status: 'PROCESSING',
    target_type: 'pay_anomaly',
  });
  expect(server.writes()).toEqual([]);
});

it('[F1-10m-FUND-UNIT#20] 【详情】重新读取这一单：显示读到的最新状态；读不到（20001）写明不存在', async () => {
  let gone = false;
  const server = createServer({
    [ORDERS]: ok(pageOf([])),
    [REFUNDS]: ok(pageOf([REFUND])),
    [ONE]: () =>
      gone
        ? envelope(20001, { fields: ['pay_refund_id'] }, 422)
        : envelope(0, {
            ...REFUND,
            status: 'SUCCESS',
            channel_refund_no: 'TESTCHANNEL0001',
            succeeded_at: '2026-12-09T10:05:00+08:00',
          }),
  });
  await mount(server, <PayOrdersPage access={accessOf('pay.view')} />, '/?tab=refund');
  await waitFor(() => expect(document.body.textContent).toContain('TESTREFUND0001'));
  const drawer = () => document.querySelector<HTMLElement>('.ant-drawer');
  await click(button(t.detailOf(REFUND.out_refund_no)));
  await waitFor(() => expect(drawer()?.textContent).toContain('TESTCHANNEL0001'));
  expect(drawer()!.textContent).toContain('2026-12-09 10:05:00');
  expect(drawer()!.textContent).not.toContain('处理中');
  await click(drawer()!.querySelector<HTMLElement>('.ant-drawer-close')!);
  gone = true;
  await click(button(t.detailOf(REFUND.out_refund_no)));
  await waitFor(() => expect(drawer()?.textContent).toContain(t.detail.missing));
});

it('[F1-10n-REVIEW-UNIT#5] 金额缺失：列表这一格显示占位、其余照常；详情说明加载失败，【重试】重新读取', async () => {
  let missing = true;
  const bare = { ...REFUND, amount_fen: undefined };
  const server = createServer({
    [ORDERS]: ok(pageOf([])),
    [REFUNDS]: ok(
      pageOf([
        bare,
        { ...REFUND, pay_refund_id: 'r2', out_refund_no: 'TESTREFUND0002', amount_fen: null },
        { ...REFUND, pay_refund_id: 'r3', out_refund_no: 'TESTREFUND0003', amount_fen: 0 },
      ]),
    ),
    [ONE]: () => envelope(0, missing ? bare : REFUND),
  });
  await mount(server, <PayOrdersPage access={accessOf('pay.view')} />, '/?tab=refund');
  await waitFor(() => expect(document.body.textContent).toContain('TESTREFUND0003'));
  const amount = (no: string) =>
    [...document.querySelectorAll('tbody tr')]
      .find((row) => row.textContent?.includes(no))!
      .querySelectorAll('td')[2]!.textContent;
  expect(amount('TESTREFUND0001')).toBe(componentsTexts.placeholder);
  expect(amount('TESTREFUND0002')).toBe(componentsTexts.placeholder);
  expect(amount('TESTREFUND0003')).toBe('¥0.00');
  const drawer = () => document.querySelector<HTMLElement>('.ant-drawer')!;
  await click(button(t.detailOf(REFUND.out_refund_no)));
  await waitFor(() => expect(button('重试', drawer())).toBeTruthy());
  expect(drawer().textContent).not.toContain('¥');
  missing = false;
  await click(button('重试', drawer()));
  await waitFor(() => expect(drawer().textContent).toContain('¥19.90'));
});

it('[F1-10n-REVIEW-UNIT#15] 整页没有一个金额：列表说明加载失败，【重试】重新读取；空列表不算', async () => {
  let rows: unknown[] = [
    { ...REFUND, amount_fen: null },
    { ...REFUND, pay_refund_id: 'r2', out_refund_no: 'TESTREFUND0002', amount_fen: undefined },
  ];
  const server = createServer({
    [ORDERS]: ok(pageOf([])),
    [REFUNDS]: () => envelope(0, { items: rows, page: 1, page_size: 20, total: rows.length }),
  });
  await mount(server, <PayOrdersPage access={accessOf('pay.view')} />, '/?tab=refund');
  const panel = () => document.querySelector<HTMLElement>('.ant-tabs-tabpane-active')!;
  await waitFor(() => expect(button('重试', panel())).toBeTruthy());
  expect(panel().textContent).not.toContain('TESTREFUND0001');
  rows = [REFUND];
  await click(button('重试', panel()));
  await waitFor(() => expect(panel().textContent).toContain('¥19.90'));
  expect(server.reads(REFUNDS)).toHaveLength(2);
  rows = [];
  await click(button('查询', panel()));
  await waitFor(() => expect(server.reads(REFUNDS)).toHaveLength(3));
  await waitFor(() => expect(panel().textContent).not.toContain('¥19.90'));
  expect(panel().querySelector('.ant-empty')).not.toBeNull();
});
