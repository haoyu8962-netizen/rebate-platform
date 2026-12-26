// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ReasonModal } from '../../../../apps/admin/src/pages/users/ReasonModal.tsx';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import {
  approvedRows,
  button,
  click,
  dialogs,
  fill,
  mount,
  open,
  select,
  serverFor,
} from '../admin-withdrawal-manual-paid/helpers.ts';

const question = /放弃已填写的内容/;

async function checkDiscard(show: () => Promise<HTMLElement>, label: string, value: string) {
  const empty = await show();
  await click(button(empty, '取消'));
  expect(screen.queryByText(question)).toBeNull();
  expect(dialogs()).toHaveLength(0);

  const modal = await show();
  const input = () => within(modal).getByLabelText(label);
  await fill(input(), value);
  // antd 的遮罩点击由包住对话框的外层接收。
  const overlay = modal.closest<HTMLElement>('.ant-modal-wrap');
  expect(overlay).not.toBeNull();
  fireEvent.mouseDown(overlay!);
  fireEvent.mouseUp(overlay!);
  await click(overlay!);
  expect(dialogs()).toHaveLength(1);
  fireEvent.keyDown(input(), { key: 'Escape', code: 'Escape', keyCode: 27 });
  expect(dialogs()).toHaveLength(1);
  expect(screen.queryByText(question)).toBeNull();

  await click(button(modal, '取消'));
  expect(dialogs()).toHaveLength(1);
  const keep = await screen.findByRole('button', { name: '继续填写' });
  expect(screen.queryByText(question)).not.toBeNull();
  await click(keep);
  expect(dialogs()[0]).toBe(modal);
  expect(input()).toHaveProperty('value', value);

  await click(button(modal, '取消'));
  await click(await screen.findByRole('button', { name: /^放\s*弃$/ }));
  expect(dialogs()).toHaveLength(0);
}

it(
  '[AC-F1-08czl#1] 批量手动打款填过流水号后，点遮罩和按 Esc 保留输入，取消须确认放弃',
  { timeout: 60_000 },
  async () => {
    const rows = approvedRows(1);
    const server = serverFor(rows);
    await mount(server);
    await select(rows);
    await checkDiscard(open, '通道流水号', 'Serial-208');
    expect(server.log.filter((request) => request.method === 'POST')).toEqual([]);
  },
);

it('[AC-F1-08czl#1] 查看完整手机号填过原因后，取消须确认放弃', async () => {
  installMediaQuery();
  const onConfirm = vi.fn();
  function View() {
    const [visible, setVisible] = useState(false);
    return visible
      ? createElement(ReasonModal, {
          initialReason: '',
          onCancel: () => setVisible(false),
          onConfirm,
        })
      : createElement('button', { onClick: () => setVisible(true) }, '查看');
  }
  render(createElement(View));
  await checkDiscard(
    async () => {
      await click(button(document.body, '查看'));
      return screen.getByRole('dialog');
    },
    '查看原因',
    '用户来电核对注册信息',
  );
  expect(onConfirm).not.toHaveBeenCalled();
});
