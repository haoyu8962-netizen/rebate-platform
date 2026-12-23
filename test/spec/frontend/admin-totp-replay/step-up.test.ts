// @vitest-environment jsdom
import { createElement } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  StepUpModal,
  type StepUpResult,
} from '../../../../apps/admin/src/components/step-up/index.ts';
import {
  ADJUSTMENTS,
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  TEXT,
  USER,
  VERIFY,
  createWriteServer,
  createdId,
  failure,
  reasonName,
} from '../admin-adjustment-create/fixtures.ts';
import {
  click,
  fill,
  fillForm,
  mount,
  openCreate,
  pressSubmit,
  shows,
  stepUpDialogs,
  waitColumn,
} from '../admin-adjustment-create/helpers.ts';
import { TOTP, withTotp } from '../admin-adjustment-totp/fixtures.ts';
import { settledTransport, totpDialog } from '../admin-adjustment-totp/helpers.ts';
import { modalProps } from '../admin-stepup/fixtures.ts';

const REPLAY = '这个动态码刚刚已经用过，请等验证器换出下一个码后再输入';
const USED_CODE = '654321';

async function openAdjustment() {
  const transport = withTotp(createWriteServer());
  const { server } = transport;
  const fetch = server.fetch;
  const attempts: unknown[] = [];
  server.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (init?.method === 'POST' && url.pathname === VERIFY) {
      attempts.push(typeof init.body === 'string' ? JSON.parse(init.body) : undefined);
      if (attempts.length === 1) return failure(20003, { reason: 'totp_used' });
    }
    return fetch(input, init);
  };
  await mount(server);
  await waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
  const drawer = await openCreate();
  await fillForm(drawer, {
    user: USER.recon,
    direction: '调增',
    amount: '8.80',
    reason: reasonName('RECON_FIX'),
    refs: [['recon_diff', DOC.reconDiff]],
    note: '假数据：动态码重放后新建调账',
    subject: '佣金收入',
  });
  await pressSubmit(drawer);
  await settledTransport(transport);
  return { transport, attempts, dialog: await totpDialog() };
}

function inputOf(dialog: HTMLElement) {
  return within(dialog).getByRole('textbox', { name: '动态码' }) as HTMLInputElement;
}

async function submit(dialog: HTMLElement, code: string) {
  await fill(inputOf(dialog), code);
  const button = within(dialog).getByRole('button', { name: '验证并继续' });
  button.focus();
  await click(button);
}

it(
  '[AC-F1-08czh-REPLAY#3] 二次验证用动态码重放：提示已用过、清空并聚焦、没有重发入口，换新码后原操作只写一次',
  { timeout: 90_000 },
  async () => {
    const { transport, attempts, dialog } = await openAdjustment();
    const sends = transport.sends().length;
    await submit(dialog, USED_CODE);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(REPLAY);
    expect(dialog.textContent).not.toContain('验证失败，请稍后重试');
    expect(dialog.textContent).not.toContain('验证码已失效，请重新获取');
    expect(dialog.textContent).not.toContain('重新发送');
    expect(within(dialog).queryByRole('button', { name: /重新发送/ })).toBeNull();
    expect(inputOf(dialog).value).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(inputOf(dialog)));
    expect(transport.writes()).toHaveLength(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(await totpDialog()).toBe(dialog);
    expect(attempts).toEqual([{ tier: 'totp', code: USED_CODE }]);
    expect(transport.sends()).toHaveLength(sends);
    expect(transport.writes()).toHaveLength(0);
    expect(transport.tokens).toHaveLength(0);

    await submit(dialog, TOTP);
    await waitFor(() => expect(shows(TEXT.created(createdId(1)))).toBe(true));
    await settledTransport(transport);
    await waitFor(() => expect(stepUpDialogs()).toHaveLength(0));
    expect(attempts).toEqual([
      { tier: 'totp', code: USED_CODE },
      { tier: 'totp', code: TOTP },
    ]);
    expect(transport.sends()).toHaveLength(sends);
    expect(transport.tokens).toHaveLength(1);
    const writes = transport.writes();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(ADJUSTMENTS);
    expect(writes[0]?.body).toMatchObject({
      user_id: USER.recon,
      direction: 'increase',
      amount_fen: 880,
      reason_code: 'RECON_FIX',
    });
    expect(writes[0]?.headers.get('X-Step-Up-Token')).toBe(transport.tokens[0]);
  },
);

it('[AC-F1-08czh-REPLAY#4] 同一弹窗里先重放再输错，提示换成验证码错误，两句不同时出现', async () => {
  const onSubmit = vi
    .fn<(code: string) => Promise<StepUpResult>>()
    .mockResolvedValueOnce({ ok: false, code: 20003 })
    .mockResolvedValueOnce({ ok: false, code: 20002 });
  render(createElement(StepUpModal, modalProps({ tier: 'totp', onSubmit })));
  const dialog = screen.getByRole('dialog', { name: '二次验证 · 动态码' });
  await submit(dialog, USED_CODE);
  expect(within(dialog).getByRole('alert').textContent).toBe(REPLAY);
  expect(dialog.textContent).not.toContain('验证码错误，请重新输入');
  expect(inputOf(dialog).value).toBe('');

  await submit(dialog, '111111');
  expect(within(dialog).getByRole('alert').textContent).toBe('验证码错误，请重新输入');
  expect(dialog.textContent).not.toContain(REPLAY);
  expect(inputOf(dialog).value).toBe('');
  expect(onSubmit.mock.calls).toEqual([[USED_CODE], ['111111']]);
});
