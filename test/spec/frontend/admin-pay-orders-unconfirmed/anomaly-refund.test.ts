// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  ANOMALY,
  changedBody,
  inProgress,
  networkDown,
  rejected,
} from '../admin-pay-orders-write/fixtures.ts';
import {
  FLOW_TIMEOUT,
  dismissRefundDialogs,
  freshText,
  refundDialog,
  refundDialogs,
  refundableShown,
  requestKey,
  settled,
  snapshotText,
  squash,
} from '../admin-pay-orders-write/helpers.ts';
import {
  FAILED,
  UNCONFIRMED,
  WAIT,
  acceptThenReply,
  commonUnknown,
  refundCase,
  serverError,
  submitAndRead,
  warnsOfRepeat,
} from './scenarios.ts';

it.each(commonUnknown)(
  '[AC-F1-13d#3] 异常收款退款收到 $name：提示未确认，取消后重新查询列表，仍可打开退款对话框，只提交一次',
  async ({ answer }) => {
    const { server, path, reads, open, reopen, fill } = refundCase('anomaly');
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    const reply = await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    const readsBeforeCancel = reads();
    await dismissRefundDialogs();
    await settled(server);
    await waitFor(
      () =>
        expect({
          reply,
          saysFailed: FAILED.test(reply),
          readOnCancel: reads() > readsBeforeCancel,
          submissions: pagePosts().length,
        }).toEqual({
          reply: expect.stringMatching(UNCONFIRMED),
          saysFailed: false,
          readOnCancel: true,
          submissions: 1,
        }),
      WAIT,
    );
    await reopen();
    await settled(server);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '50001', answer: serverError },
  { name: '40901', answer: inProgress },
  { name: '20901', answer: changedBody },
  { name: '网络错误', answer: networkDown },
])(
  '[AC-F1-13d#4] 异常收款退款收到 $name 后取消再打开：提交前提示可能重复退款并要求核对',
  async ({ answer }) => {
    const { server, path, open, reopen, fill } = refundCase('anomaly');
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    const reply = await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    expect(reply).not.toMatch(FAILED);
    await dismissRefundDialogs();
    await settled(server);
    const before = snapshotText();
    const again = await reopen();
    await settled(server);
    await waitFor(() => {
      const text = squash(again.textContent) + freshText(before);
      expect(warnsOfRepeat(text), text).toBe(true);
    }, WAIT);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '40901', answer: inProgress, closesDialog: false },
  { name: '20001 reason_code', answer: () => rejected(['reason_code']), closesDialog: false },
  {
    name: '20001 pay_anomaly_id 后对话框自行关闭并重新读取',
    answer: () => rejected(['pay_anomaly_id']),
    closesDialog: true,
  },
])(
  '[AC-F1-13d#5] 异常收款退款未确认，同一对话框再次提交收到 $name，重开后仍提示可能重复退款并要求核对',
  async ({ answer, closesDialog }) => {
    const { server, path, reads, open, reopen, fill } = refundCase('anomaly');
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, networkDown);
    const firstReply = await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    expect(firstReply).not.toMatch(FAILED);
    const readsBeforeRetry = reads();
    server.once('POST', path, answer);
    const retryReply = await submitAndRead(server, await refundDialog(), pagePosts, 2);
    if (answer === inProgress) expect(retryReply).not.toMatch(FAILED);
    const [first, second] = pagePosts();
    expect(requestKey(first!)).not.toBeNull();
    expect(requestKey(second!)).toBe(requestKey(first!));
    expect(second!.body).toEqual(first!.body);

    if (closesDialog) {
      await waitFor(() => expect(refundDialogs()).toHaveLength(0), WAIT);
      await waitFor(() => expect(reads()).toBeGreaterThan(readsBeforeRetry), WAIT);
    } else {
      await dismissRefundDialogs();
    }
    await settled(server);
    const before = snapshotText();
    const again = await reopen();
    await settled(server);
    await waitFor(() => {
      const text = squash(again.textContent) + freshText(before);
      expect(warnsOfRepeat(text), text).toBe(true);
    }, WAIT);
    expect(pagePosts()).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-13d#6] 异常收款退款被明确拒绝后重开：重新读取列表，显示最新的已退成功金额对应的可退 8.90 元',
  async () => {
    const { server, path, reads, open, reopen, fill } = refundCase('anomaly');
    const modal = await open();
    expect(refundableShown(modal)).toContain('9.90');
    await fill(modal);
    const posts = () => server.requests('POST', path);
    server.once('POST', path, () => rejected(['reason_code']));
    await submitAndRead(server, modal, posts, 1);
    const readsBefore = reads();
    // 另一笔退款已成功，收款记录上的已退金额变为 100 分。
    server.anomalyState.find((row) => row.pay_anomaly_id === ANOMALY.open)!.refunded_fen = 100;
    await dismissRefundDialogs();
    await settled(server);
    await reopen();
    await settled(server);
    await waitFor(
      () =>
        expect({
          readAgain: reads() > readsBefore,
          refundable: refundDialogs().flatMap(refundableShown),
          submissions: posts().length,
        }).toEqual({
          readAgain: true,
          refundable: ['8.90'],
          submissions: 1,
        }),
      WAIT,
    );
  },
  FLOW_TIMEOUT,
);
