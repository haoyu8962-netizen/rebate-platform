// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { networkDown, unavailable } from '../admin-adjustment-create/fixtures.ts';
import {
  REASONS,
  REJECT,
  SUBMIT,
  actions,
  button,
  choose,
  click,
  dialogs,
  disabled,
  failure,
  fill,
  mount,
  noteField,
  open,
  serverFor,
  settled,
  succeed,
  writes,
} from '../admin-withdrawal-review/helpers.ts';

function checkFields(modal: HTMLElement, locked: boolean) {
  const reasons = within(modal).queryAllByRole('radio');
  expect(reasons).toHaveLength(REASONS.length);
  const note = noteField(modal);
  expect({
    reasons: reasons.map(disabled),
    note: disabled(note) || note.hasAttribute('readonly'),
  }).toEqual({ reasons: REASONS.map(() => locked), note: locked });
}

it.each([
  { scenario: '网络中断', reply: networkDown },
  { scenario: 'HTTP 500（50001）', reply: unavailable },
])(
  '[AC-F1-08czl#2] 提现驳回明确被拒可改，$scenario 后锁定原因和备注，重提沿用原键原文',
  { timeout: 90_000 },
  async ({ reply }) => {
    // 二次验证有效期内，直接观察每次点击发出的驳回请求。夹具日志只存解析后的对象。
    const server = serverFor(undefined, 'inside');
    const send = server.fetch;
    const rawBodies: string[] = [];
    server.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === REJECT) {
        const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
        if (typeof raw === 'string') rawBodies.push(raw);
      }
      return send(input, init);
    };
    server.once('POST', REJECT, () => failure(20001, { fields: ['note'] }));
    server.once('POST', REJECT, reply);
    server.once('POST', REJECT, () => succeed(server, 'reject', 'USER_REQUEST'));
    await mount(server);
    const modal = await open('reject');
    await choose(modal, 'OTHER');
    await fill(noteField(modal), '待补充说明');
    await click(button(modal, SUBMIT));
    await settled(server);
    expect(writes(server)).toHaveLength(1);
    const refused = writes(server)[0]!;
    expect(refused.body).toEqual({ reason_code: 'OTHER', note: '待补充说明' });
    const refusedKey = refused.headers.get('Idempotency-Key');
    expect(refusedKey).toMatch(/\S/);
    expect(dialogs()[0]).toBe(modal);
    expect(modal.textContent).toContain('内部备注不符合要求');
    expect(modal.textContent).not.toContain('可能已经生效');
    checkFields(modal, false);

    const note = '已核对用户撤销申请';
    await choose(modal, 'USER_REQUEST');
    await fill(noteField(modal), note);
    await click(button(modal, SUBMIT));
    await settled(server);
    expect(writes(server)).toHaveLength(2);
    const uncertain = writes(server)[1]!;
    expect(uncertain.path).toBe(REJECT);
    expect(uncertain.body).toEqual({ reason_code: 'USER_REQUEST', note });
    const key = uncertain.headers.get('Idempotency-Key');
    expect(key).toMatch(/\S/);
    expect(key).not.toBe(refusedKey);
    expect(rawBodies).toHaveLength(2);
    expect(rawBodies[1]).toMatch(/\S/);
    expect(dialogs()[0]).toBe(modal);
    expect(noteField(modal)).toHaveProperty('value', note);
    checkFields(modal, true);
    expect(modal.textContent).toContain('可能已经生效');

    // 仅在页面提供重提操作时点击，不能自动重发，也不能另换键或重新拼装请求体。
    const retry = actions(modal, SUBMIT)
      .concat(actions(modal, /重试|重提|再提交|再次提交|重新提交/))
      .filter((action) => !disabled(action));
    expect(retry.length).toBeLessThanOrEqual(1);
    if (retry.length === 0) return;
    await click(retry[0]!);
    await settled(server);
    expect(writes(server)).toHaveLength(3);
    const replay = writes(server)[2]!;
    expect(replay.path).toBe(REJECT);
    expect(replay.headers.get('Idempotency-Key')).toBe(key);
    expect(rawBodies).toHaveLength(3);
    expect(rawBodies[2]).toBe(rawBodies[1]);
  },
);
