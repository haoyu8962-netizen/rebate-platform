import { act, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { PIDS } from '../admin-union-pids/fixtures.ts';
import { CREDENTIAL, START, VERIFY } from '../admin-unions/fixtures.ts';
import { click, settle, verify } from '../admin-unions/helpers.ts';
import {
  SHORT,
  holdSudo,
  type SudoOptions,
  type SudoServer,
  type UnionServer,
} from './union-requests.ts';

export function ordinaryButton(form: HTMLElement, name: RegExp) {
  const buttons = within(form).queryAllByRole('button', { name });
  expect(buttons, String(name)).toHaveLength(1);
  expect(within(form).queryAllByRole('button', { name: /验\s*证/ })).not.toContain(buttons[0]);
  return buttons[0]!;
}

function noPrompt() {
  const name = /二次验证|动态码|短信验证码/;
  expect(screen.queryAllByRole('dialog', { name })).toHaveLength(0);
  expect(screen.queryAllByRole('alertdialog', { name })).toHaveLength(0);
  expect(screen.queryAllByRole('textbox', { name })).toHaveLength(0);
  expect(screen.queryAllByRole('button', { name: '验证并继续' })).toHaveLength(0);
}

function submitName(path: string) {
  if (path === START) return /^开始授权$/;
  if (path === PIDS) return /^登记推广位$/;
  if (path.endsWith('/retire')) return /^确认停用$/;
  if (path === CREDENTIAL) return /^保存凭据$/;
  return /^保存修改$/;
}

export async function askSudo(
  server: SudoServer,
  form: HTMLElement,
  method: string,
  path: string,
  previous: SudoOptions & { submit?: RegExp } = {},
) {
  const submit = ordinaryButton(form, previous.submit ?? submitName(path));
  noPrompt();
  const held = holdSudo(server, method, path, previous);
  try {
    await click(submit);
    await waitFor(() => held.first(), SHORT);
    await settle();
    noPrompt();
    held.first();
  } finally {
    await act(async () => {
      held.release();
    });
  }
  const modal = await waitFor(() => {
    // 测试环境的两个弹窗可能共用标题 ID，按框内的验证按钮区分。
    const boxes = screen
      .queryAllByRole('dialog')
      .filter((box) => within(box).queryByRole('button', { name: '验证并继续' }));
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.textContent).toContain('二次验证');
    expect(within(boxes[0]!).queryByLabelText('动态码')).not.toBeNull();
    return boxes[0]!;
  }, SHORT);
  await settle();
  const first = held.first();
  async function confirm() {
    await verify(modal);
    await waitFor(held.replayed, SHORT);
    await afterResponse();
    return held.replayed();
  }
  return { modal, first, confirm, replayed: held.replayed };
}

export async function submitSudo(
  server: UnionServer,
  form: HTMLElement,
  method: string,
  path: string,
) {
  const step = await askSudo(server, form, method, path);
  return step.confirm();
}

// 再等一次事件循环，检查处理响应的回调没有触发额外写入。
export async function afterResponse() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

export function noVerification(server: UnionServer, count = 0) {
  noPrompt();
  expect(server.log.filter((r) => r.path.startsWith(VERIFY))).toHaveLength(count);
}
