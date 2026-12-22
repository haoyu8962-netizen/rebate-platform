// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BASE_URL, newOutRefundNo, rejected } from '../admin-pay-orders-write/fixtures.ts';
import {
  FLOW_TIMEOUT,
  dismissRefundDialogs,
  main,
  refundDialogs,
  refundableShown,
  rowsOf,
  settled,
  showsYuan,
  textOf,
} from '../admin-pay-orders-write/helpers.ts';
import {
  CHECK_RECORDS,
  FAILED,
  UNCONFIRMED,
  WAIT,
  acceptThenReply,
  commonUnknown,
  dependencyTimeout,
  refundCase,
  submitAndRead,
  unexpectedStatus,
  wrongEnvelope,
} from './scenarios.ts';

it.each([
  ...commonUnknown,
  { name: '50401', answer: dependencyTimeout },
  { name: 'HTTP 200 非统一信封', answer: wrongEnvelope },
  { name: 'HTTP 201 且 code=0', answer: unexpectedStatus },
])(
  '[AC-F1-13d#1] 支付单退款收到 $name：提示未确认并核对退款记录，取消后读取详情，重开时可退 20.00 元，只提交一次',
  async ({ answer }) => {
    const { server, path, reads, open, reopen, fill } = refundCase('order');
    const modal = await open();
    expect(refundableShown(modal)).toContain('25.00');
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    const reply = await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();

    const readsBeforeCancel = reads();
    await dismissRefundDialogs();
    await settled(server);
    await waitFor(() => {
      const rows = rowsOf(main(), newOutRefundNo(1));
      expect({
        reply,
        asksToCheckRecords: CHECK_RECORDS.test(reply),
        saysFailed: FAILED.test(reply),
        readOnCancel: reads() > readsBeforeCancel,
        refundRows: rows.length,
        refundAmount: rows.some((row) => showsYuan(textOf(row), '5.00')),
        submissions: pagePosts().length,
      }).toEqual({
        reply: expect.stringMatching(UNCONFIRMED),
        asksToCheckRecords: true,
        saysFailed: false,
        readOnCancel: true,
        refundRows: 1,
        refundAmount: true,
        submissions: 1,
      });
    }, WAIT);
    const again = await reopen();
    await settled(server);
    await waitFor(() => expect(refundableShown(again)).toEqual(['20.00']), WAIT);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-13d#2] 支付单退款被明确拒绝后重开：先读取最新退款记录，计入另一笔已受理的 5.00 元退款',
  async () => {
    const { server, path, reads, open, reopen, fill } = refundCase('order');
    const modal = await open();
    expect(refundableShown(modal)).toContain('25.00');
    await fill(modal);
    const posts = () => server.requests('POST', path);
    server.once('POST', path, () => rejected(['reason_code']));
    await submitAndRead(server, modal, posts, 1);
    const readsBefore = reads();

    // 另一位操作员提交了退款，页面下次读取详情时应计入这笔额度。
    const other = await server.fetch(BASE_URL + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer example-admin-token',
        'Idempotency-Key': 'another-operator-refund',
      },
      body: JSON.stringify({ amount_fen: 500, reason_code: 'USER_REQUEST' }),
    });
    expect(other.status).toBe(200);
    await dismissRefundDialogs();
    await settled(server);
    await reopen();
    await settled(server);
    await waitFor(
      () =>
        expect({
          readAgain: reads() > readsBefore,
          refundRows: rowsOf(main(), newOutRefundNo(1)).length,
          refundable: refundDialogs().flatMap(refundableShown),
          submissions: posts().length - 1,
        }).toEqual({
          readAgain: true,
          refundRows: 1,
          refundable: ['20.00'],
          submissions: 1,
        }),
      WAIT,
    );
  },
  FLOW_TIMEOUT,
);
