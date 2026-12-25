// @vitest-environment jsdom
import { fireEvent, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { inviteCode, inviteServer, posterUrl } from '../h5-invite/invite-fixtures.ts';
import { controls, entry, mount, pageText } from '../h5-invite/invite-helpers.ts';
import { overrideBridge } from './invite-b4-kit.ts';
import {
  POSTER_THUMB,
  answerError,
  dropBridge,
  openPreview,
  previewButton,
  usable,
  words,
} from './invite-preview-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

// 依据：规格 app-invite-share.md（第 4 批）
// - §2「海报缩略图与保存」：旁边写「查看海报」，没有原生大图预览时写「展开海报」，展开后写「收起海报」；桥没有
//   media.previewImage 或调用失败时在卡内展开，再点收起；图片加载失败时【保存海报】置灰，给【重试加载海报】，
//   只重新加载图片、不重取接口。
// - §2「邀请预览」：没有海报或海报加载失败时不出现【分享邀请海报】；§1：邀请码、复制链接和分享链接照常可用。
// - §6 读屏名：海报缩略图「预览邀请海报」，展开后「收起海报」。

const EXPANDED = /收起海报/;

/** 邀请码卡缩略图里的那张图。 */
function thumbImage(): HTMLImageElement {
  const image = entry(POSTER_THUMB).querySelector('img');
  if (image === null) throw new Error('海报缩略图里没有图片');
  return image;
}

it.each([
  {
    label: '桥没有 media.previewImage',
    prepare: () => dropBridge('media.previewImage'),
    hint: words.expandPoster,
  },
  {
    label: 'media.previewImage 调用失败',
    prepare: () => overrideBridge('media.previewImage', (request) => answerError(request, 90500)),
    hint: words.viewPoster,
  },
])(
  '[AC-F1-12b-INVITE#26] $label：缩略图旁写「$hint」，点了在卡内展开海报，再点收起',
  async ({ prepare, hint }) => {
    const http = inviteServer();
    prepare();
    const view = mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    expect(pageText(view.container)).toContain(hint);
    expect(controls(EXPANDED)).toEqual([]);
    const user = userEvent.setup();

    await user.click(entry(POSTER_THUMB));
    await waitFor(() => expect(controls(EXPANDED)).toHaveLength(1));
    expect(pageText(view.container)).toContain(words.collapsePoster);

    await user.click(entry(EXPANDED));
    await waitFor(() => expect(controls(EXPANDED)).toEqual([]));
    expect(controls(POSTER_THUMB)).toHaveLength(1);
  },
);

it('[AC-F1-12b-INVITE#27] 卡内海报加载失败：【保存海报】置灰并给【重试加载海报】，重试只重新加载图片、不重取接口', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  expect(usable(entry(/保存海报/))).toBe(true);
  const requestsBefore = http.requests.length;
  const configsBefore = http.calls('app.getConfig').length;
  const user = userEvent.setup();

  fireEvent.error(thumbImage());
  await waitFor(() => expect(controls(/重试加载海报/)).toHaveLength(1));
  expect(usable(entry(/保存海报/))).toBe(false);
  await user.click(entry(/保存海报/));
  expect(http.calls('media.saveImage')).toEqual([]);

  await user.click(entry(/重试加载海报/));
  await waitFor(() => expect(thumbImage().getAttribute('src')).toBe(posterUrl));
  fireEvent.load(thumbImage());
  await waitFor(() => expect(usable(entry(/保存海报/))).toBe(true));
  expect(controls(/重试加载海报/)).toEqual([]);
  expect(http.requests, '重试加载海报不重取接口').toHaveLength(requestsBefore);
  expect(http.calls('app.getConfig')).toHaveLength(configsBefore);
});

it('[AC-F1-12b-INVITE#28] 卡内海报已加载失败时打开预览：没有【分享邀请海报】，链接照常可分享', async () => {
  const http = inviteServer();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  fireEvent.error(thumbImage());
  await waitFor(() => expect(controls(/重试加载海报/)).toHaveLength(1));

  const dialog = await openPreview(userEvent.setup());
  expect(usable(previewButton(dialog, words.shareLink))).toBe(true);
  expect(within(dialog).queryByRole('button', { name: words.sharePoster })).toBeNull();
});
