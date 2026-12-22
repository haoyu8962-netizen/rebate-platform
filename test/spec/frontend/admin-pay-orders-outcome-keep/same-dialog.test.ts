// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  changedBody,
  inProgress,
  newOutRefundNo,
  type PayRefund,
} from '../admin-pay-orders-write/fixtures.ts';
import {
  FLOW_TIMEOUT,
  freshText,
  refundDialogs,
  requestKey,
  settled,
  snapshotText,
  submitRefund,
} from '../admin-pay-orders-write/helpers.ts';
import { WAIT, refundCase, serverError, type RefundKind } from './scenarios.ts';

async function firstSubmission(kind: RefundKind, answer: () => Response) {
  const { server, path, open, fill } = refundCase(kind);
  const posts = () => server.requests('POST', path);
  const receipts: Response[] = [];
  const original = server.fetch;
  server.fetch = async (input, init) => {
    const response = await original(input, init);
    if (init?.method === 'POST' && response.ok) {
      receipts.push(response.clone());
      if (receipts.length === 1) return answer();
    }
    return response;
  };

  const modal = await open();
  await fill(modal);
  const before = snapshotText();
  await submitRefund(modal);
  await waitFor(() => expect(receipts).toHaveLength(1), WAIT);
  await settled(server);
  await waitFor(() => {
    expect(refundDialogs().length === 0 || freshText(before) !== '').toBe(true);
  }, WAIT);
  expect(posts()).toHaveLength(1);
  const first = posts()[0]!;
  expect(requestKey(first)?.trim()).toBeTruthy();

  async function assertSingleRefund() {
    const numbers = new Set<string>();
    for (const receipt of receipts) {
      const { data } = (await receipt.json()) as { data: PayRefund };
      numbers.add(data.out_refund_no);
    }
    expect([...numbers], '服务端只生成一笔退款').toEqual([newOutRefundNo(1)]);
  }

  return { server, posts, first, assertSingleRefund };
}

it.each([
  { id: 1, kind: 'order', target: '支付单' },
  { id: 2, kind: 'anomaly', target: '异常收款' },
] as const)(
  '[AC-F1-13e#$id] $target 退款收到 20901 后，同一对话框再次提交应不发请求或沿用原键和原请求体，只退款一笔',
  async ({ kind }) => {
    const { server, posts, first, assertSingleRefund } = await firstSubmission(kind, changedBody);
    const [dialog] = refundDialogs();
    if (dialog) await submitRefund(dialog);
    await settled(server);
    const requests = posts();
    if (!dialog) expect(requests, '对话框自行关闭时不应再次提交').toHaveLength(1);
    expect(requests.length).toBeLessThanOrEqual(2);
    const second = requests[1];
    if (second) {
      expect(requestKey(second)).toBe(requestKey(first));
      expect(second.body).toEqual(first.body);
    }
    await assertSingleRefund();
  },
  FLOW_TIMEOUT,
);

it.each([
  { id: 3, code: 50001, answer: serverError },
  { id: 4, code: 40901, answer: inProgress },
])(
  '[AC-F1-13e#$id] 异常收款退款收到 $code 后，同一对话框再次提交应沿用原键和原请求体，只退款一笔',
  async ({ answer }) => {
    const { server, posts, first, assertSingleRefund } = await firstSubmission('anomaly', answer);
    const dialogs = refundDialogs();
    expect(dialogs).toHaveLength(1);
    await submitRefund(dialogs[0]!);
    await waitFor(() => expect(posts()).toHaveLength(2), WAIT);
    await settled(server);
    expect(posts()).toHaveLength(2);
    const second = posts()[1]!;
    expect(requestKey(second)?.trim()).toBeTruthy();
    expect(requestKey(second)).toBe(requestKey(first));
    expect(second.body).toEqual(first.body);
    await assertSingleRefund();
  },
  FLOW_TIMEOUT,
);
