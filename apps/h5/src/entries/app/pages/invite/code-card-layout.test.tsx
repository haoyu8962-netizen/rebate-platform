import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { t } from '../../../../shared/texts.ts';
import { CodeCard } from './invite-page.tsx';

const call = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) =>
    method === 'clipboard.write' || method === 'media.saveImage' ? method : null,
  call,
}));
afterEach(cleanup);

it('[AC-B4-08-INVITE-LAYOUT#1] 复制链接和保存海报按完整内容分配宽度，空间不足时按按钮换行', async () => {
  const link = 'https://example.invalid/i/ABCDEF';
  const notify = vi.fn();
  render(
    <CodeCard
      code="ABCDEF"
      link={link}
      poster="https://example.invalid/poster.png"
      notify={notify}
    />,
  );
  const copy = screen.getByRole('button', { name: t('invite.share.copy_link') });
  const save = screen.getByRole('button', { name: t('invite.share.save_poster') });
  expect(copy.parentElement?.parentElement).toBe(save.parentElement?.parentElement);
  expect(copy.parentElement?.parentElement?.classList.contains('flex-wrap')).toBe(true);
  for (const button of [copy, save]) {
    expect(button.parentElement?.classList.contains('basis-[max-content]')).toBe(true);
    expect(button.parentElement?.classList.contains('min-w-0')).toBe(true);
  }
  await userEvent.click(copy);
  expect(call).toHaveBeenCalledExactlyOnceWith('clipboard.write', { text: link });
  expect(notify).toHaveBeenCalledExactlyOnceWith(t('invite.copy_link.done'));
});
