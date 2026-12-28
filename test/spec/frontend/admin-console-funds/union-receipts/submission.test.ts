// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { rejected } from '../../admin-fund-ledger/fixtures.ts';
import { click, main, settled } from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { holdReply, observe } from '../../admin-write-outcome-unknown/replies.ts';
import { ENTRY, LIST, PATH, created, reversed, service, success } from './fixtures.ts';
import {
  button,
  checkWrite,
  dialog,
  enter,
  prepare,
  refreshed,
  send,
  submit,
  unmount,
} from './flows.ts';

it.each([
  [80, '录入'],
  [81, '红冲'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 回款%s在途时连点确认只提交一次，取消、关闭和 Esc 均不能退出',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    const root = await prepare(api, action);
    const name = '确认' + action;
    const confirm = button(root, name);
    const release = holdReply(api.server, PATH[action], () => {
      const row = action === '录入' ? created(ENTRY) : reversed();
      api.state.rows = [row];
      return success(row);
    });
    try {
      await submit(root, action);
      await waitFor(() => expect(api.writes()).toHaveLength(1));
      checkWrite(api, action);
      expect(api.server.pending).toBeGreaterThan(0);

      const ui = within(dialog(action));
      const repeat = ui.queryByRole('button', { name: new RegExp(name) }) ?? confirm;
      if (repeat.isConnected) await click(repeat);
      await observe();
      checkWrite(api, action);

      for (const dismiss of [/取\s*消/, /关\s*闭|close/i]) {
        const buttons = within(dialog(action)).queryAllByRole('button', { name: dismiss });
        for (const close of buttons) {
          await click(close);
          await observe();
          dialog(action);
        }
      }
      await act(async () => {
        fireEvent.keyDown(dialog(action), { key: 'Escape', code: 'Escape', keyCode: 27 });
      });
      await observe();
      dialog(action);
      checkWrite(api, action);
    } finally {
      await act(async () => release());
    }
    await refreshed(api);
    checkWrite(api, action);
  },
);

it.each([
  [82, '录入'],
  [83, '红冲'],
] as const)(
  '[AC-F1-10m-RCPT#%i] %s断线后未点去列表核对就刷新，仍提示结果未知和原提交时刻',
  { timeout: 60_000 },
  async (_, action) => {
    const api = service();
    api.server.once('POST', PATH[action], () => Promise.reject(new Error('网络中断')));
    await send(api, action);
    await waitFor(() => {
      expect(dialog(action).textContent).toContain('没有收到确定的结果，可能已经生效');
    });
    unmount();

    const reopened = service();
    await enter(reopened, '2026-10-06T16:12:00Z');
    expect(main().textContent).toContain('有一笔提交结果未知，请先到列表核对');
    expect(main().textContent).toContain('00:05');
    expect(reopened.writes()).toEqual([]);
    checkWrite(api, action);
  },
);

async function chooseAccount(root: HTMLElement, name: RegExp): Promise<void> {
  const radios = within(root).queryAllByRole('radio', { name });
  if (radios.length) await click(radios[0]!);
  else await choose(root, /到账账户/, name);
}

it(
  '[AC-F1-10m-RCPT#84] 银行账户被 20001 拒绝后在原对话框改选企业支付宝，须换幂等键再录入',
  { timeout: 60_000 },
  async () => {
    const api = service([]);
    const root = await prepare(api, '录入');
    await chooseAccount(root, /企业对公银行账户/);
    api.server.once('POST', LIST, () => rejected(['cash_account']));
    await submit(root, '录入');
    await settled(api.server);
    checkWrite(api, '录入', { ...ENTRY, cash_account: 'CASH_BANK' });
    const firstKey = api.writes()[0]!.headers.get('Idempotency-Key');
    await waitFor(() => {
      expect(dialog('录入').textContent).toContain('这个账户还不能用于回款，请改选其他账户');
    });

    await chooseAccount(dialog('录入'), /企业支付宝/);
    await settled(api.server);
    expect(api.writes()).toHaveLength(1);
    api.server.once('POST', LIST, () => {
      const row = created(ENTRY);
      api.state.rows = [row];
      return success(row);
    });
    await submit(dialog('录入'), '录入');
    await settled(api.server);
    checkWrite(api, '录入', ENTRY, 2);
    expect(api.writes()[1]!.headers.get('Idempotency-Key')).not.toBe(firstKey);
  },
);
