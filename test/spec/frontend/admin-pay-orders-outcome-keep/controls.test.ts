// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  changedBody,
  denied,
  inProgress,
  networkDown,
  newOutRefundNo,
  rejected,
} from '../admin-pay-orders-write/fixtures.ts';
import {
  ACCEPTED,
  FLOW_TIMEOUT,
  FORBIDDEN,
  dismissRefundDialogs,
  freshText,
  main,
  refundDialog,
  requestKey,
  rowsOf,
  settled,
  snapshotText,
  squash,
} from '../admin-pay-orders-write/helpers.ts';
import {
  FAILED,
  UNCONFIRMED,
  WAIT,
  acceptThenReply,
  emptyError,
  refundCase,
  resolveAndRead,
  resolveCase,
  serverError,
  submitAndRead,
  warnsOfRepeat,
} from './scenarios.ts';

const refundTargets = [
  { kind: 'order', target: '支付单' },
  { kind: 'anomaly', target: '异常收款' },
] as const;

const rejectReason = () => rejected(['reason_code']);

async function gatewayStatus(answer: Response): Promise<Response> {
  const body: unknown = await answer.json();
  return Response.json(body, { status: 502 });
}

it.each(refundTargets)(
  '[AC-F1-13d#8] 对照：$target 退款遇到网络错误，提示未确认，取消后重新读取',
  async ({ kind }) => {
    const { server, path, reads, open, fill } = refundCase(kind);
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, networkDown);
    const reply = await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    expect(reply).toMatch(UNCONFIRMED);
    expect(reply).not.toMatch(FAILED);
    const readsBeforeCancel = reads();
    await dismissRefundDialogs();
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBeforeCancel), WAIT);
    await settled(server);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-13d#9] 对照：立即查询遇到网络错误，提示未确认并自动重新读取详情',
  async () => {
    const { server, path, reads, open } = resolveCase();
    server.setResolveOutcome('paid');
    await open();
    const readsBefore = reads();
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, networkDown);
    const reply = await resolveAndRead(server, pagePosts);
    assertAccepted();
    expect(reply).toMatch(UNCONFIRMED);
    expect(reply).not.toMatch(FAILED);
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore), WAIT);
    await settled(server);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each(
  refundTargets.flatMap((target) => [
    { ...target, code: 40901, answer: inProgress },
    { ...target, code: 20901, answer: changedBody },
  ]),
)(
  '[AC-F1-13d#10] 对照：$target 退款收到 $code，取消后重新读取，页面只提交一次',
  async ({ kind, answer }) => {
    const { server, path, reads, open, fill } = refundCase(kind);
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    const readsBeforeCancel = reads();
    await dismissRefundDialogs();
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBeforeCancel), WAIT);
    await settled(server);
    expect(pagePosts()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it.each([
  ...refundTargets.map((target) => ({ ...target, http: 400, answer: rejectReason })),
  { ...refundTargets[0], http: 502, answer: () => gatewayStatus(rejectReason()) },
])(
  '[AC-F1-13d#11] 对照：$target 退款收到 HTTP $http 的原因码校验拒绝，提示提交失败',
  async ({ kind, answer }) => {
    const { server, path, open, fill } = refundCase(kind);
    const modal = await open();
    await fill(modal);
    server.once('POST', path, answer);
    const reply = await submitAndRead(server, modal, () => server.requests('POST', path), 1);
    expect(reply).toMatch(FAILED);
    expect(reply).not.toMatch(UNCONFIRMED);
  },
  FLOW_TIMEOUT,
);

it.each([
  { http: 403, answer: denied },
  { http: 502, answer: () => gatewayStatus(denied()) },
])(
  '[AC-F1-13d#12] 对照：立即查询收到 HTTP $http 的 10403，按业务码提示没有权限',
  async ({ answer }) => {
    const { server, path, open } = resolveCase();
    await open();
    server.once('POST', path, answer);
    const reply = await resolveAndRead(server, () => server.requests('POST', path));
    expect(reply).toMatch(FORBIDDEN);
    expect(reply).not.toMatch(UNCONFIRMED);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '50001', answer: serverError },
  { name: 'HTTP 500 空体', answer: emptyError },
  { name: '40901', answer: inProgress },
])(
  '[AC-F1-13d#13] 对照：支付单退款收到 $name 后在同一对话框原样重试，沿用键和请求体，只受理一笔',
  async ({ answer }) => {
    const { server, path, open, fill } = refundCase('order');
    const modal = await open();
    await fill(modal);
    const { pagePosts, assertAccepted } = acceptThenReply(server, path, answer);
    await submitAndRead(server, modal, pagePosts, 1);
    assertAccepted();
    expect(pagePosts()).toHaveLength(1);

    const reply = await submitAndRead(server, await refundDialog(), pagePosts, 2);
    expect(reply).toMatch(ACCEPTED);
    expect(pagePosts()).toHaveLength(2);
    const [first, retry] = pagePosts();
    expect(requestKey(first!)).toBeTruthy();
    expect(requestKey(retry!)).toBe(requestKey(first!));
    expect(retry!.body).toEqual(first!.body);
    await waitFor(() => expect(rowsOf(main(), newOutRefundNo(1))).toHaveLength(1), WAIT);
    expect(rowsOf(main(), newOutRefundNo(2))).toHaveLength(0);
  },
  FLOW_TIMEOUT,
);

it.each([
  { name: '上次没有提交过', outcome: 'unused' },
  { name: '上次只收到原因码校验拒绝', outcome: 'rejected' },
  { name: '上次未确认后在同一对话框重试并已受理', outcome: 'accepted' },
] as const)(
  '[AC-F1-13d#14] 对照：$name 时，重开异常收款退款对话框无需显示重复退款核对警示',
  async ({ outcome }) => {
    const { server, path, open, reopen, fill } = refundCase('anomaly');
    const modal = await open();
    if (outcome !== 'unused') await fill(modal);
    if (outcome === 'rejected') {
      server.once('POST', path, rejectReason);
      const reply = await submitAndRead(server, modal, () => server.requests('POST', path), 1);
      expect(reply).toMatch(FAILED);
    }
    if (outcome === 'accepted') {
      const { pagePosts, assertAccepted } = acceptThenReply(server, path, networkDown);
      const first = await submitAndRead(server, modal, pagePosts, 1);
      assertAccepted();
      expect(first).toMatch(UNCONFIRMED);
      const reply = await submitAndRead(server, await refundDialog(), pagePosts, 2);
      expect(reply).toMatch(ACCEPTED);
    }
    await dismissRefundDialogs();
    await settled(server);
    const before = snapshotText();
    const again = await reopen();
    await settled(server);
    const text = squash(again.textContent) + freshText(before);
    expect(warnsOfRepeat(text), text).toBe(false);
  },
  FLOW_TIMEOUT,
);
