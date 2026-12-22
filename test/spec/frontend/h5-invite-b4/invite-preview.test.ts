// @vitest-environment jsdom
import { fireEvent, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  configAnswer,
  copy,
  inviteCode,
  inviteConfig,
  inviteServer,
  landingUrl,
  posterUrl,
} from '../h5-invite/invite-fixtures.ts';
import { entry, mount, squash } from '../h5-invite/invite-helpers.ts';
import { openPreview, previewButton, shareRequests, usable, words } from './invite-preview-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

// 依据：规格 app-invite-share.md（第 4 批）
// - §1「邀请预览」：用已取得的 invite_code、landing_url、poster_url 和 invite.backfill_hours，不再调接口。
// - §2「邀请预览」：显示实际要发出的标题、说明和链接；海报默认收起；打开、展开和关闭预览都不分享、不保存、
//   不绑定；点了分享按钮才经桥 share.open 调系统分享：链接发预览里显示的那组标题、说明和链接，海报直接发
//   poster_url 这张图，不用先存相册；海报加载失败时不出现【分享邀请海报】；预览和发出去的内容都不写奖励和
//   金额，活动有效无效都一样。
// - §2「邀请预览」：预览打开时下面的页面不可操作。
// - §4：share.open 的 channel 固定用 system；clipboard.write 只在点两个复制按钮时调。

it('[AC-F1-12b-INVITE#1] 打开预览、展开说明与海报、收起再关闭，全程不分享、不保存、不复制，也不再调接口', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const requestsBefore = http.requests.length;
  const configsBefore = http.calls('app.getConfig').length;
  const user = userEvent.setup();

  const dialog = await openPreview(user);
  expect(squash(dialog.textContent)).toContain(landingUrl);
  // 海报默认收起。
  expect(within(dialog).queryByRole('img', { name: words.posterImage })).toBeNull();
  await user.click(within(dialog).getByText(words.guest));
  await user.click(previewButton(dialog, words.expandPoster));
  const poster = await within(dialog).findByRole('img', { name: words.posterImage });
  expect(poster.getAttribute('src')).toBe(posterUrl);
  await user.click(previewButton(dialog, words.collapsePoster));
  expect(within(dialog).queryByRole('img', { name: words.posterImage })).toBeNull();
  await user.click(previewButton(dialog, words.close));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  for (const method of ['share.open', 'media.saveImage', 'clipboard.write']) {
    expect(http.calls(method), `只看预览不应调用 ${method}`).toEqual([]);
  }
  expect(http.requests, '预览不发任何接口请求（含绑定）').toHaveLength(requestsBefore);
  expect(http.calls('app.getConfig')).toHaveLength(configsBefore);
});

it('[AC-F1-12b-INVITE#2] 【分享邀请链接】经系统分享发出的标题、说明、链接就是预览里显示的那一组', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const dialog = await openPreview(user);
  const shown = squash(dialog.textContent);

  await user.click(previewButton(dialog, words.shareLink));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(1));
  const { channel, content } = shareRequests(http)[0]!;
  expect(channel).toBe('system');
  expect(content.type).toBe('link');
  // 链接照服务端给的原样发，不去掉渠道参数。
  expect(content.url).toBe(landingUrl);
  for (const [part, sent] of [
    ['标题', content.title],
    ['说明', content.desc],
    ['链接', content.url],
  ] as const) {
    expect(squash(sent), `发出的${part}不为空`).not.toBe('');
    expect(shown, `点分享前预览里已显示要发出的${part}`).toContain(squash(sent));
  }
});

it('[AC-F1-12b-INVITE#3] 【分享邀请海报】直接把 poster_url 这张图交给系统分享，不先存相册', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const dialog = await openPreview(user);

  await user.click(previewButton(dialog, words.sharePoster));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(1));
  const { channel, content } = shareRequests(http)[0]!;
  expect(channel).toBe('system');
  expect(content).toEqual({ type: 'image', images: [posterUrl] });
  expect(http.calls('media.saveImage')).toEqual([]);
});

it.each([
  { label: '有效', enabled: true, anchor: copy.rewardTitle },
  { label: '无效', enabled: false, anchor: copy.noReward },
])(
  '[AC-F1-12b-INVITE#4] 奖励活动「$label」：邀请预览和分享出去的内容都不写奖励和金额',
  async ({ enabled, anchor }) => {
    const http = inviteServer({
      config: () => configAnswer(inviteConfig({ enabled, amount_fen: 1550 })),
    });
    mount(http.api);
    // 页面已按活动有效 / 无效显示，说明配置已经生效。
    await screen.findAllByText(anchor, { exact: false });
    const user = userEvent.setup();
    const dialog = await openPreview(user);
    await user.click(within(dialog).getByText(words.guest));
    const shown = squash(dialog.textContent);
    expect(shown).toContain(landingUrl);

    await user.click(previewButton(dialog, words.shareLink));
    await waitFor(() => expect(shareRequests(http)).toHaveLength(1));
    const sent = JSON.stringify(shareRequests(http)[0]!.content);
    expect(sent).toContain(landingUrl);

    const rewardWording = /奖励|红包|现金|各得|¥|15\.5/;
    expect(shown, '预览不写奖励和金额').not.toMatch(rewardWording);
    expect(sent, '发出去的内容不写奖励和金额').not.toMatch(rewardWording);
  },
);

it('[AC-F1-12b-INVITE#5] 预览里的海报加载失败：改给【重试加载海报】，不再给【分享邀请海报】，链接照常可分享', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const dialog = await openPreview(user);
  expect(usable(previewButton(dialog, words.sharePoster))).toBe(true);

  await user.click(previewButton(dialog, words.expandPoster));
  fireEvent.error(await within(dialog).findByRole('img', { name: words.posterImage }));
  await within(dialog).findByRole('button', { name: words.retryPoster });
  expect(within(dialog).queryByRole('button', { name: words.sharePoster })).toBeNull();
  expect(usable(previewButton(dialog, words.shareLink))).toBe(true);
});

it('[AC-F1-12b-INVITE#25] 预览打开时下面的页面不可操作，关闭后恢复', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const background = entry(/复制邀请码/);
  expect(background.closest('[inert]')).toBeNull();
  const user = userEvent.setup();

  const dialog = await openPreview(user);
  expect(background.closest('[inert]'), '预览下面的页面须不可操作').not.toBeNull();
  expect(dialog.closest('[inert]'), '预览本身可操作').toBeNull();

  await user.click(previewButton(dialog, words.close));
  await waitFor(() => expect(background.closest('[inert]')).toBeNull());
});
