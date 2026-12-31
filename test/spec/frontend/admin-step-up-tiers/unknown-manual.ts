import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { loggedOut } from '../admin-unknown-relogin-marker/helpers.ts';
import {
  MANUAL,
  button,
  click,
  dialogs,
  failure,
  fillRows,
  open,
  select,
  settled,
  stepDialogs,
  unknown,
  writes,
  type Server,
  type Withdrawal,
} from '../admin-withdrawal-manual-paid/helpers.ts';
import { confirm } from './manual-paid.ts';

export async function sendManual(server: Server, row: Withdrawal): Promise<HTMLElement> {
  const before = writes(server).length;
  await select([row]);
  const dialog = await open();
  await fillRows(dialog, [row]);
  await confirm(server, dialog);
  expect(writes(server)).toHaveLength(before + 1);
  return dialog;
}

export async function enterManualUnknown(
  server: Server,
  rows: readonly Withdrawal[],
): Promise<HTMLElement> {
  server.once('POST', MANUAL, () => {
    throw new Error('response lost');
  });
  await select(rows);
  const modal = await open();
  await fillRows(modal, rows);
  await confirm(server, modal);
  await settled(server);
  await unknown(modal);
  return modal;
}

// 在途离页和 10001 都不能等录入框保持打开或等待写请求结束。
export async function startRetry(server: Server, modal: HTMLElement) {
  const count = writes(server).length;
  await click(button(modal, '重试'));
  expect(stepDialogs()).toEqual([]);
  await waitFor(() => expect(writes(server)).toHaveLength(count + 1), { timeout: 1500 });
  expect(server.log.filter((call) => call.path.startsWith('/admin/v1/auth/step-up'))).toEqual([]);
  expect(writes(server).at(-1)!.headers.has('X-Step-Up-Token')).toBe(false);
}

export async function expireOnManualRetry(server: Server, modal: HTMLElement) {
  server.once('POST', MANUAL, () => failure(10001, undefined));
  await startRetry(server, modal);
  await waitFor(() => expect(loggedOut()).toBe(true), { timeout: 1500 });
  expect(dialogs()).toEqual([]);
}
