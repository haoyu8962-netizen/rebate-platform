// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  MANUAL,
  approvedRows,
  assertReplay,
  assertRequest,
  button,
  click,
  confirm,
  dialogs,
  failure,
  field,
  fill,
  fillRows,
  inputs,
  mount,
  notice,
  open,
  paid,
  reply,
  retry,
  select,
  serverFor,
  settled,
  stepDialogs,
  unknown,
  verify,
  writes,
} from '../admin-withdrawal-manual-paid/helpers.ts';

it(
  '[AC-F1-08czl#2] 提现手动录入结果未知时锁定，取消重验再试仍用原键原文，明确拒绝后可改',
  { timeout: 90_000 },
  async () => {
    const rows = approvedRows(1);
    const server = serverFor(rows);
    server.once('POST', MANUAL, () => failure(50001, {}));
    server.once('POST', MANUAL, () => failure(20001, { fields: ['items'] }));
    server.once('POST', MANUAL, () => reply(server, paid(rows)));
    await mount(server);
    await select(rows);
    const modal = await open();
    const body = await fillRows(modal, rows);
    const original = inputs(modal).map((input) => input.value);
    await confirm(server, modal, true);
    await verify();
    await settled(server);
    await unknown(modal);
    expect(modal.textContent).toContain('可能已经生效');
    assertRequest(server, body);

    await click(button(modal, '重试'));
    expect(stepDialogs()).toHaveLength(1);
    await click(button(stepDialogs()[0]!, '取消'));
    await unknown(modal);
    expect(inputs(modal).map((input) => input.value)).toEqual(original);
    expect(writes(server)).toHaveLength(1);
    await retry(server, modal);
    // 核对实际发送的字符串和 Idempotency-Key，不能只比较解析后的对象。
    assertReplay(server, body, 2);

    const reason = '提交内容有误，请检查后重试';
    await notice(reason, modal);
    expect(dialogs()[0]).toBe(modal);
    expect(modal.textContent).not.toContain('可能已经生效');
    expect(inputs(modal).every((input) => !input.disabled)).toBe(true);
    const error = within(modal).getByText(reason);
    const amount = field(modal, '实付金额（元）');
    const submit = button(modal, '确认录入');
    // 拒绝原因紧跟填写区，位于操作按钮上方。
    expect(amount.compareDocumentPosition(error)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(error.compareDocumentPosition(submit)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await fill(field(modal, '通道流水号'), 'Serial-corrected');
    await confirm(server, modal);
    await verify();
    await settled(server);
    await notice('已录入 1 张，跳过 0 张', modal);
    const corrected = { ...body.items[0]!, channel_order_id: 'Serial-corrected' };
    assertRequest(server, { items: [corrected] }, 3);
    const keys = writes(server).map((request) => request.headers.get('Idempotency-Key'));
    expect(keys[2]).not.toBe(keys[0]);
  },
);
