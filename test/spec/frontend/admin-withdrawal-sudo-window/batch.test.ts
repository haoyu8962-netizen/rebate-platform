// @vitest-environment jsdom
// BR-ID-34 sudo window on the withdrawal list's 【批量通过】 (adminBatchApproveWithdrawals): one
// submission of the selected ids. Within the window the server approves without a step-up token
// and the console asks for no dynamic code (the rule's own example: a batch approval of 20
// withdrawals ten minutes after login is not verified); outside it the server answers 403 / 10003
// data.tier=sudo first, and the console verifies and replays with the token, the same
// Idempotency-Key and the same body.
import { cleanup, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  APPROVE,
  RESULT_TEXT,
  VERIFY,
  assertRequest,
  button,
  click,
  compact,
  confirm,
  dialogs,
  disabled,
  mount,
  open,
  pendingRows,
  probes,
  rowsOf,
  select,
  serverFor,
  settle,
  settled,
  step,
  stepDialogs,
  succeed,
  sudoRequired,
  verify,
  writes,
  type Withdrawal,
} from '../admin-withdrawal-batch-approve/helpers.ts';

function bodyOf(items: readonly Withdrawal[]): unknown {
  return { withdrawal_ids: items.map((item) => item.withdrawal_id) };
}

/** Every selected row shows its approved result. */
function approvedShown(items: readonly Withdrawal[]): void {
  for (const item of items)
    expect(
      rowsOf(document.body, item.out_biz_no).filter(
        (row) => within(row).queryAllByText(RESULT_TEXT.approved, { exact: true }).length === 1,
      ),
      item.out_biz_no,
    ).toHaveLength(1);
}

it(
  '[AC-ADMUX-C-2#6] 窗口内批量通过：确认后直接提交整批，不出现动态码框、不调 /auth/step-up，只发一次写且不带 X-Step-Up-Token，带幂等键与整批 body，逐单显示结果',
  { timeout: 90_000 },
  async () => {
    const items = pendingRows().slice(0, 2);
    const server = serverFor(items, 'inside');
    server.once('POST', APPROVE, () => succeed(server, items));
    await mount(server);
    await select(items);
    const reads = server.reads().length;
    await click(button(await open(), '确认通过'));
    expect(stepDialogs(), 'no dynamic code within the window').toEqual([]);
    await waitFor(() => expect(writes(server)).toHaveLength(1));
    await waitFor(() => expect(server.reads().length).toBeGreaterThan(reads));
    await settled(server);
    expect(stepDialogs()).toEqual([]);
    expect(server.requests('POST', VERIFY)).toEqual([]);
    const sent = writes(server);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query).toEqual({});
    expect(sent[0]!.body).toEqual(bodyOf(items));
    expect(sent[0]!.headers.get('Authorization')).toBe('Bearer example-admin-token');
    expect(sent[0]!.headers.get('X-Step-Up-Token')).toBeNull();
    expect(sent[0]!.headers.get('Idempotency-Key')).toEqual(expect.stringMatching(/^\S+$/));
    expect(probes(server)).toEqual([]);
    approvedShown(items);
  },
);

it(
  '[AC-ADMUX-C-2#7] 窗口外批量通过：先发一次不带令牌的写、收到 10003 tier=sudo 才弹动态码框（不提示凭证失效），验证后同幂等键、同整批 body 并带令牌重发，只成功写一次',
  { timeout: 90_000 },
  async () => {
    const items = pendingRows().slice(0, 2);
    const server = serverFor(items);
    server.once('POST', APPROVE, () => succeed(server, items));
    await mount(server);
    await select(items);
    const reads = server.reads().length;
    // confirm(): exactly one attempt without a token, and no verification before its 10003.
    await confirm(server, await open());
    const first = probes(server);
    expect(first).toHaveLength(1);
    expect(first[0]!.body).toEqual(bodyOf(items));
    expect(first[0]!.headers.get('Authorization')).toBe('Bearer example-admin-token');
    expect(first[0]!.headers.get('X-Step-Up-Token')).toBeNull();
    // The first prompt is not a stale credential: none was ever issued.
    expect(compact((await step()).textContent)).not.toMatch(/失效|过期/);
    expect(compact(document.body.textContent)).not.toContain('凭证已失效');
    expect(writes(server)).toEqual([]);
    await verify();
    await waitFor(() => expect(writes(server)).toHaveLength(1));
    await waitFor(() => expect(server.reads().length).toBeGreaterThan(reads));
    await settled(server);
    assertRequest(server, items);
    const second = writes(server)[0]!;
    expect(second.headers.get('Idempotency-Key')).toBe(first[0]!.headers.get('Idempotency-Key'));
    expect(second.body).toEqual(first[0]!.body);
    expect(probes(server)).toHaveLength(1);
    approvedShown(items);
  },
);

it(
  '[AC-ADMUX-C-2#8] 窗口外取消批量通过的动态码：不验证、不再发任何写（含不带令牌的重试），关掉确认框后也不补发',
  { timeout: 60_000 },
  async () => {
    const items = pendingRows().slice(0, 2);
    const server = serverFor(items);
    await mount(server);
    await select(items);
    await confirm(server, await open());
    await click(button(await step(), '取消'));
    await waitFor(() => expect(stepDialogs()).toEqual([]));
    await settled(server);
    for (const remaining of dialogs()) await click(button(remaining, '取消'));
    await waitFor(() => expect(dialogs()).toEqual([]));
    await settled(server);
    await settle();
    expect(writes(server)).toEqual([]);
    expect(server.requests('POST', VERIFY)).toEqual([]);
    expect(probes(server), 'only the refused first attempt').toHaveLength(1);
  },
);

it(
  '[AC-ADMUX-C-2#9] 窗口外批量通过验证后仍被 10003 拒绝：重新要动态码、等待期间不重发，再验证后沿用原幂等键与整批 body、换新令牌',
  { timeout: 90_000 },
  async () => {
    const items = pendingRows().slice(0, 2);
    const server = serverFor(items);
    server.once('POST', APPROVE, () => sudoRequired());
    server.once('POST', APPROVE, () => succeed(server, items));
    await mount(server);
    await select(items);
    const reads = server.reads().length;
    await confirm(server, await open());
    await verify();
    await waitFor(() => expect(writes(server)).toHaveLength(1));
    await step();
    await settled(server);
    expect(writes(server)).toHaveLength(1);
    expect(server.requests('POST', VERIFY)).toHaveLength(1);
    await verify();
    await waitFor(() => expect(writes(server)).toHaveLength(2));
    await waitFor(() => expect(server.reads().length).toBeGreaterThan(reads));
    await settled(server);
    assertRequest(server, items, 2);
    const key = probes(server)[0]!.headers.get('Idempotency-Key');
    expect(key).toEqual(expect.stringMatching(/^\S+$/));
    const sent = writes(server);
    expect(sent.map((one) => one.headers.get('Idempotency-Key'))).toEqual([key, key]);
    expect(sent.map((one) => one.body)).toEqual([bodyOf(items), bodyOf(items)]);
    expect(sent.map((one) => one.headers.get('X-Step-Up-Token'))).toEqual([
      'batch-pass-1',
      'batch-pass-2',
    ]);
    expect(probes(server)).toHaveLength(1);
    approvedShown(items);
  },
);

it(
  '[AC-ADMUX-C-2#10] 批量通过连点确认只有一次在途请求：窗口内双击确认及在途再点只发一次写；窗口外双击确认只发一次不带令牌的写、双击验证只验一次并只发一次带令牌的写',
  { timeout: 120_000 },
  async () => {
    const items = pendingRows().slice(0, 2);
    const inside = serverFor(items, 'inside');
    const release = inside.hold('POST', APPROVE, () => succeed(inside, items));
    await mount(inside);
    try {
      await select(items);
      const modal = await open();
      const submit = button(modal, '确认通过');
      await click(submit, true);
      await waitFor(() => expect(writes(inside)).toHaveLength(1));
      await waitFor(() => expect(disabled(submit)).toBe(true));
      await click(submit, true);
      await settle();
      expect(writes(inside)).toHaveLength(1);
      expect(inside.pending).toBe(1);
      expect(stepDialogs()).toEqual([]);
    } finally {
      release();
    }
    await settled(inside);
    expect(writes(inside)).toHaveLength(1);
    expect(inside.requests('POST', VERIFY)).toEqual([]);
    cleanup();

    const outside = serverFor(items);
    outside.once('POST', APPROVE, () => succeed(outside, items));
    await mount(outside);
    await select(items);
    await confirm(outside, await open(), true);
    await verify(true);
    await waitFor(() => expect(writes(outside)).toHaveLength(1));
    await settled(outside);
    expect(writes(outside)).toHaveLength(1);
    expect(probes(outside)).toHaveLength(1);
    assertRequest(outside, items);
  },
);
