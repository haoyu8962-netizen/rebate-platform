import { BridgeError } from '@couli/bridge-sdk';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { inviteRuleSummary, inviteTexts } from '../../../../texts/invite.ts';
import { CodeCard } from './invite-page.tsx';
import { InvitePreview } from './invite-preview.tsx';
import { inviteUrl, parseBackfillHours, parseInviteLinks } from './model.ts';

const native = vi.hoisted(() => ({
  enabled: true,
  save: false,
  call: vi.fn(async () => ({ shared: false })),
}));
vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) =>
    native.enabled && (method === 'share.open' || (native.save && method === 'media.saveImage'))
      ? method
      : null,
  call: native.call,
}));
afterEach(() => {
  cleanup();
  native.enabled = true;
  native.save = false;
  native.call.mockReset();
});
const link = 'https://example.invalid/i/K7M2QX';
const poster = 'https://example.invalid/image.png';

it('[AC-B4-08-INVITE-UNIT#1] 只在确认后分享服务端邀请链接，取消后可重新选择原海报', async () => {
  const close = vi.fn();
  const user = userEvent.setup();
  render(<InvitePreview open onClose={close} link={link} poster={poster} />);
  expect(screen.getByText(link)).toBeTruthy();
  expect(native.call).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: inviteTexts.shareLink }));
  expect(native.call).toHaveBeenCalledExactlyOnceWith('share.open', {
    channel: 'system',
    content: {
      type: 'link',
      url: link,
      title: inviteTexts.messageTitle,
      desc: inviteTexts.messageBody,
    },
  });
  expect(close).not.toHaveBeenCalled();
  native.call.mockResolvedValueOnce({ shared: true });
  await user.click(screen.getByRole('button', { name: inviteTexts.sharePoster }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(native.call).toHaveBeenLastCalledWith('share.open', {
    channel: 'system',
    content: { type: 'image', images: [poster] },
  });
});

it('[AC-B4-08-INVITE-UNIT#2] 系统未提供分享时仍可预览文字，不显示失效操作', () => {
  native.enabled = false;
  render(<InvitePreview open onClose={vi.fn()} link={link} poster={null} />);
  expect(screen.getByText(inviteTexts.copyInstead)).toBeTruthy();
  expect(screen.queryByRole('button', { name: inviteTexts.sharePoster })).toBeNull();
  expect(screen.queryByRole('button', { name: inviteTexts.shareLink })).toBeNull();
  expect(native.call).not.toHaveBeenCalled();
});

it('[AC-B4-08-INVITE-UNIT#3] 补填时限来自配置，配置缺失或不合法时不写死天数', () => {
  expect(
    inviteRuleSummary(parseBackfillHours({ invite: { backfill_hours: 48 } })).join(''),
  ).toContain('2 天');
  expect(
    inviteRuleSummary(parseBackfillHours({ invite: { backfill_hours: 36 } })).join(''),
  ).toContain('36 小时');
  for (const value of [
    null,
    { invite: { backfill_hours: 0 } },
    { invite: { backfill_hours: '48' } },
  ]) {
    expect(inviteRuleSummary(parseBackfillHours(value)).join('')).not.toMatch(/\d/);
  }
});

it('[AC-B4-08-INVITE-UNIT#4] 规则入口只接受帮助文章，异常链接不下交原生', () => {
  for (const target of [
    { route: 'Wallet', params: { article_id: 'a' } },
    { route: 'Help', params: { article_id: '   ' } },
    { route: 'Help', params: { article_id: 'a', url: link } },
  ]) {
    expect(
      parseInviteLinks({ help_links: { invite_rules: target, invite_reward_rules: target } }),
    ).toEqual({ rules: null, rewardRules: null });
  }
  for (const value of [
    'http://example.invalid/',
    'https://u:p@example.invalid/',
    'data:text/plain,test',
    'not a url',
    '',
    null,
  ]) {
    expect(inviteUrl(value)).toBeNull();
  }
  expect(inviteUrl(link + '?ch=app')).toBe(link + '?ch=app');
});

it('[AC-B4-08-INVITE-UNIT#5] 先看绑定步骤与海报，无分享副作用；海报错误可重试，分享链接仍可用', async () => {
  const user = userEvent.setup();
  render(
    <InvitePreview
      open
      onClose={vi.fn()}
      link={link}
      poster={poster}
      code="K7M2QX"
      backfillHours={36}
    />,
  );
  await user.click(screen.getByText(inviteTexts.guest));
  expect(screen.getByText(/36 小时/)).toBeTruthy();
  expect(screen.getByText(inviteTexts.guestPrivacy)).toBeTruthy();
  expect(screen.getByText(/只打开链接不会绑定.*注册.*即与你绑定.*不能自行更改/)).toBeTruthy();
  for (const hours of [36, null]) {
    const rules = inviteRuleSummary(hours).join('');
    expect(rules).toMatch(/邀请链接注册.*注册后填写你的邀请码.*符合条件即与你绑定/);
    expect(rules).not.toMatch(/确认绑定|确认邀请关系/);
  }
  await user.click(screen.getByRole('button', { name: inviteTexts.enlargePoster }));
  const original = screen.getByAltText(inviteTexts.posterDescription);
  expect(original.getAttribute('src')).toBe(poster);
  fireEvent.error(original);
  expect(screen.queryByRole('button', { name: inviteTexts.sharePoster })).toBeNull();
  await user.click(screen.getByRole('button', { name: inviteTexts.retryPoster }));
  expect(screen.getByAltText(inviteTexts.posterDescription)).not.toBe(original);
  expect(native.call).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: inviteTexts.shareLink }));
  expect(native.call).toHaveBeenCalledExactlyOnceWith('share.open', {
    channel: 'system',
    content: {
      type: 'link',
      url: link,
      title: inviteTexts.messageTitle,
      desc: inviteTexts.withCode('K7M2QX'),
    },
  });
});

it('[AC-B4-08-INVITE-UNIT#6] 用户取消不报错，分享被拒不自动改走其他渠道，普通失败保留手动邀请说明', async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  native.call
    .mockRejectedValueOnce(new BridgeError(90004, ''))
    .mockRejectedValueOnce(new BridgeError(90403, ''))
    .mockRejectedValueOnce(new Error('failed'));
  render(<InvitePreview open onClose={close} link={link} code="K7M2QX" poster={null} />);
  const button = screen.getByRole('button', { name: inviteTexts.shareLink });
  await user.click(button);
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(button);
  expect(screen.getByRole('alert').textContent).toBe(inviteTexts.blocked);
  expect(screen.queryByText(inviteTexts.copyInstead)).toBeNull();
  expect(native.call).toHaveBeenCalledTimes(2);
  await user.click(button);
  expect(screen.getByText(inviteTexts.manual)).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
});

it('[AC-B4-08-INVITE-UNIT#7] 没有原生海报预览时能在卡内展开和收起，缺少保存与复制能力时不留空按钮', async () => {
  native.enabled = false;
  const user = userEvent.setup();
  const preview = vi.fn();
  render(
    <CodeCard code="K7M2QX" link={link} poster={poster} notify={vi.fn()} onPreview={preview} />,
  );
  await user.click(screen.getByRole('button', { name: inviteTexts.posterPreview }));
  await user.click(screen.getByRole('button', { name: inviteTexts.shrinkPoster }));
  expect(screen.queryByRole('button', { name: /保存|复制/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: inviteTexts.previewOnly }));
  expect(preview).toHaveBeenCalledExactlyOnceWith(poster);
  expect(native.call).not.toHaveBeenCalled();
});

it('[AC-B4-08-INVITE-UNIT#8] 支持保存时海报失败保留禁用按钮，重试恢复后才能操作', async () => {
  native.save = true;
  const user = userEvent.setup();
  const view = render(<CodeCard code="K7M2QX" link={link} poster={poster} notify={vi.fn()} />);
  const save = () => screen.getByRole('button', { name: /保存海报/ });
  fireEvent.error(view.container.querySelector('img')!);
  expect(save().hasAttribute('disabled')).toBe(true);
  await user.click(save());
  expect(native.call).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: inviteTexts.retryPoster }));
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: inviteTexts.posterPreview }),
  );
  fireEvent.load(view.container.querySelector('img')!);
  expect(save().hasAttribute('disabled')).toBe(false);
  expect(native.call).not.toHaveBeenCalled();
});
