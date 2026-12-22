// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { BridgeErrorCode, BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import { expect, it } from 'vitest';
import { inviteCode, inviteServer } from '../h5-invite/invite-fixtures.ts';
import { mount, noticeShown, squash } from '../h5-invite/invite-helpers.ts';
import {
  answerError,
  answerOk,
  dropBridge,
  holdShare,
  openPreview,
  previewButton,
  shareRequests,
  usable,
  words,
} from './invite-preview-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 依据：规格 app-invite-share.md §2「分享结果（第 4 批）」：
// - shared=true：关闭预览，不写「已发送」（规划/04 §9：shared=true 不代表对方已收到）；
// - 用户取消（90004）或 shared=false：留在预览，不提示；
// - 90403：「当前邀请内容无法分享，请检查后再试。」，不自动换渠道；
// - 其他失败：「分享未完成，请稍后再试。」，下面补一句复制链接（不能复制时改为告诉邀请码）；
// - 等结果时两个分享按钮都不能点，失败后由用户再点，不自动重试；等结果时关掉预览，这次的结果不再提示，
//   重新打开后要等上次调用返回才能再点分享。

it('[AC-F1-12b-INVITE#6] 分享返回 shared=true：关闭预览，不写「已发送」', async () => {
  const http = inviteServer();
  const share = holdShare();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const dialog = await openPreview(user);
  await user.click(previewButton(dialog, words.shareLink));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(1));

  await share.answer((request) => answerOk(request, { shared: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // 页面文字与轻提示都按「包含」核对，「已发送给好友」这类写法也算。
  const toasts = JSON.stringify(http.calls('ui.toast').map((request) => request.params));
  for (const text of [squash(document.body.textContent), toasts]) {
    expect(text, '分享面板调起成功不等于对方已收到').not.toContain('已发送');
  }
});

const cancelAnswers: { label: string; build: (request: BridgeRequest) => BridgeResponse }[] = [
  { label: '用户取消（90004）', build: (request) => answerError(request, 90004) },
  { label: 'shared=false', build: (request) => answerOk(request, { shared: false }) },
];

it.each(cancelAnswers)(
  '[AC-F1-12b-INVITE#7] 分享结果为$label：留在预览、不给任何提示，可以再点分享',
  async ({ build }) => {
    const http = inviteServer();
    const share = holdShare();
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();
    const dialog = await openPreview(user);
    const before = squash(dialog.textContent);
    await user.click(previewButton(dialog, words.shareLink));
    await waitFor(() => expect(shareRequests(http)).toHaveLength(1));

    await share.answer(build);
    // 按钮恢复可点，说明这次结果已经处理完；预览还开着，文字和分享前一样。
    await waitFor(() => expect(usable(previewButton(dialog, words.shareLink))).toBe(true));
    expect(screen.getByRole('dialog', { name: words.previewTitle })).toBe(dialog);
    expect(squash(dialog.textContent), '取消后预览里不多出提示').toBe(before);
    expect(http.calls('ui.toast'), '取消后也不弹轻提示').toEqual([]);
  },
);

const failures: {
  label: string;
  code: BridgeErrorCode;
  missing: string[];
  shown: string[];
  absent: string[];
}[] = [
  {
    label: '90403 内容不许分享',
    code: 90403,
    missing: [],
    shown: [words.shareBlocked],
    absent: [words.shareFailed],
  },
  {
    label: '其他失败、能复制',
    code: 90500,
    missing: [],
    shown: [words.shareFailed, words.copyInstead],
    absent: [words.shareBlocked, words.tellCode],
  },
  {
    label: '其他失败、桥没有 clipboard.write',
    code: 90500,
    missing: ['clipboard.write'],
    shown: [words.shareFailed, words.tellCode],
    absent: [words.shareBlocked, words.copyInstead],
  },
];

it.each(failures)(
  '[AC-F1-12b-INVITE#8] 分享失败（$label）：在预览内给对应的提示，不自动重试也不换渠道',
  async ({ code, missing, shown, absent }) => {
    const http = inviteServer();
    const share = holdShare();
    dropBridge(...missing);
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();
    const dialog = await openPreview(user);
    await user.click(previewButton(dialog, words.shareLink));
    await waitFor(() => expect(shareRequests(http)).toHaveLength(1));

    await share.answer((request) => answerError(request, code));
    await waitFor(() => expect(squash(dialog.textContent)).toContain(squash(shown[0]!)));
    const text = squash(dialog.textContent);
    for (const sentence of shown) expect(text).toContain(squash(sentence));
    for (const sentence of absent) expect(text).not.toContain(squash(sentence));
    // 预览还开着、按钮恢复，由用户决定要不要再点；只调用过一次，渠道仍是 system。
    expect(screen.getByRole('dialog', { name: words.previewTitle })).toBe(dialog);
    await waitFor(() => expect(usable(previewButton(dialog, words.shareLink))).toBe(true));
    expect(shareRequests(http).map(({ channel }) => channel)).toEqual(['system']);
  },
);

it('[AC-F1-12b-INVITE#9] 等分享结果时两个分享按钮都不能点，再点不会重复调用', async () => {
  const http = inviteServer();
  const share = holdShare();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const dialog = await openPreview(user);
  await user.click(previewButton(dialog, words.shareLink));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(1));

  for (const name of [words.shareLink, words.sharePoster]) {
    const button = previewButton(dialog, name);
    expect(usable(button), `等结果时【${name}】不能点`).toBe(false);
    await user.click(button);
  }
  expect(shareRequests(http)).toHaveLength(1);

  await share.answer((request) => answerError(request, 90004));
  await waitFor(() => expect(usable(previewButton(dialog, words.shareLink))).toBe(true));
  expect(usable(previewButton(dialog, words.sharePoster))).toBe(true);
});

it('[AC-F1-12b-INVITE#10] 等结果时关掉预览：重新打开后要等上次返回才能再分享，上次的失败不再提示', async () => {
  const http = inviteServer();
  const share = holdShare();
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  const first = await openPreview(user);
  await user.click(previewButton(first, words.shareLink));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(1));
  await user.click(previewButton(first, words.close));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  const reopened = await openPreview(user);
  for (const name of [words.shareLink, words.sharePoster]) {
    const button = previewButton(reopened, name);
    expect(usable(button), `上次调用没返回前【${name}】不能点`).toBe(false);
    await user.click(button);
  }
  expect(shareRequests(http)).toHaveLength(1);

  await share.answer((request) => answerError(request, 90500));
  await waitFor(() => expect(usable(previewButton(reopened, words.shareLink))).toBe(true));
  for (const sentence of [words.shareFailed, words.shareBlocked]) {
    expect(noticeShown(http, sentence), '关掉预览后，那次的结果不再提示').toBe(false);
  }
  await user.click(previewButton(reopened, words.shareLink));
  await waitFor(() => expect(shareRequests(http)).toHaveLength(2));
});
