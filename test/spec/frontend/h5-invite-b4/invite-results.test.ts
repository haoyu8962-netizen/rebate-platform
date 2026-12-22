// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  copy,
  inviteCode,
  inviteServer,
  landingUrl,
  posterUrl,
  type InviteServer,
} from '../h5-invite/invite-fixtures.ts';
import {
  controls,
  entry,
  expectNotice,
  mount,
  noticeShown,
  savePoster,
} from '../h5-invite/invite-helpers.ts';
import { bridgeError, overrideBridge, savedLikeShown, settle } from './invite-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 依据：BR-TEXT-14 表 C「复制反馈」两行（invite.copy_code.done / invite.copy_link.done 是复制
// 「成功后」的提示）与「分享面板·保存图片」一行（按 media.saveImage 逐张结果渲染，严禁 0 张成功
// 报成功，用户主动取消不报成功）；规格 app-invite-share.md §2「复制后轻提示」、§3「复制成功」两键。
// 逐张结果（全部成功、cancelled、failed、权限被拒、部分成功）的提示已由受保护的
// contracts/bridge-save-image-and-settlement/invite-save.test.ts（AC-CT-18d-INVITE#1～#5）覆盖，
// 这里只补桥层直接报错（拿不到逐张结果）与剪贴板写入失败。

const COPY_CODE = /复制邀请码/;
const COPY_LINK = /复制邀请链接/;
const SAVE_POSTER = /保存海报/;

function clipboardTexts(http: InviteServer): unknown[] {
  return http
    .calls('clipboard.write')
    .map((request) => (request.params as { text?: unknown } | undefined)?.text);
}

/**
 * 页面仍是可邀请的正常态：邀请码在、没有整页失败、三个入口都还在。
 * 保存失败后海报预览可能仍开着（规格没规定关不关），所以只要求入口存在，不要求唯一。
 */
function expectPageIntact(): void {
  expect(screen.getAllByText(inviteCode, { exact: false }).length).toBeGreaterThan(0);
  expect(screen.queryByText(copy.loadFailed, { exact: false })).toBeNull();
  expect(controls(COPY_CODE).length).toBeGreaterThan(0);
  expect(controls(COPY_LINK).length).toBeGreaterThan(0);
  expect(controls(SAVE_POSTER).length).toBeGreaterThan(0);
}

function toastTexts(http: InviteServer): unknown[] {
  return http
    .calls('ui.toast')
    .map((request) => (request.params as { text?: unknown } | undefined)?.text);
}

it.each([
  { label: '复制邀请码', name: COPY_CODE, text: inviteCode, done: copy.copyCodeDone },
  { label: '复制邀请链接', name: COPY_LINK, text: landingUrl, done: copy.copyLinkDone },
])(
  '[AC-F1-12c-INVITE#29] 【$label】写剪贴板失败时不提示已复制，页面不崩，再点成功才提示',
  async ({ name, text, done }) => {
    const http = inviteServer();
    overrideBridge('clipboard.write', (request, count) =>
      count === 1 ? bridgeError(request, 90500) : { id: request.id, code: 0, msg: '', data: {} },
    );
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();

    await user.click(entry(name));
    await waitFor(() => expect(clipboardTexts(http)).toEqual([text]));
    await settle();
    expect(noticeShown(http, done), '写入失败不得提示复制成功').toBe(false);
    expectPageIntact();

    await user.click(entry(name));
    await waitFor(() => expect(clipboardTexts(http)).toEqual([text, text]));
    await expectNotice(http, done);
  },
);

it.each([
  { label: '用户取消（90004）', code: 90004 as const },
  { label: '原生内部错误（90500）', code: 90500 as const },
])(
  '[AC-F1-12c-INVITE#30] 保存海报桥调用结束于「$label」时不出任何提示，页面不崩可继续操作',
  async ({ code }) => {
    const http = inviteServer({ saveImage: (request) => bridgeError(request, code) });
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();
    await savePoster(user, http, SAVE_POSTER, posterUrl);
    await settle();
    expect(savedLikeShown(toastTexts(http)), '没有逐张成功结果不得报已保存（任何张数）').toBe(
      false,
    );
    expect(toastTexts(http), '桥调用本身报错时不提示').toEqual([]);
    expect(screen.queryAllByRole('status')).toEqual([]);
    expect(screen.queryAllByRole('alert')).toEqual([]);
    expect(noticeShown(http, copy.loadFailed), '桥报错不得让整页进入失败态').toBe(false);
    expectPageIntact();
    // 可继续操作：复制邀请码照常可用（同受保护用例 AC-CT-18d-INVITE 的 stillUsable 做法）。
    await user.click(controls(COPY_CODE)[0]!);
    await expectNotice(http, copy.copyCodeDone);
    expect(savedLikeShown(toastTexts(http)), '之后也不冒出已保存提示').toBe(false);
  },
);
