// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import {
  INVITE_PATH,
  copy,
  inviteCode,
  inviteServer,
  posterUrl,
  reply,
  unavailable,
  type InviteServer,
} from '../h5-invite/invite-fixtures.ts';
import { controls, entry, mount, savePoster } from '../h5-invite/invite-helpers.ts';
import { settle } from './invite-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 依据：
// - 规格 app-invite-share.md §2 列出本页全部交互（复制邀请码 / 邀请链接、保存海报、余额流水、
//   完整规则 / 活动规则），§4 只调 issueH5Token（经桥）、getMyInvite、getConfig（经桥）；
//   「是否资金或归属页面：否（只展示邀请码、链接与直邀人数）」。
// - BR-INV-03：自助绑定只有 landing（落地页注册，服务端直接绑定）、register、backfill 三个渠道，
//   邀请人自己的邀请页不是绑定入口；BR-INV-10：用户端不得提供任何改绑或解绑上级的入口。
// 所以本页不应出现「确认绑定 / 核对 / 改绑 / 解绑」一类操作，也不应发出任何绑定请求。

// 按词根写，不列固定说法：绑定页在产品里就叫「填写邀请码」。
const BIND_CONTROLS = /绑|核对|补填|(填|输入|有|使用|更换).*邀请码|邀请人|上级|推荐人/;

/**
 * 页面向 API 客户端要过的接口。绑定（POST /v1/me/inviter）要签名，客户端会拦在发出之前，只看网络请求
 * 看不到页面写过这个调用，所以在入口上数。
 */
function watchApi(http: InviteServer): () => string[] {
  const asked = vi.spyOn(http.api!, 'request');
  return () => [...new Set(asked.mock.calls.map(([method, path]) => `${method} ${path}`))];
}

function nonInviteRequests(http: InviteServer): string[] {
  return http.requests
    .filter((r) => !(r.method === 'GET' && new URL(r.url).pathname === INVITE_PATH))
    .map((r) => `${r.method} ${new URL(r.url).pathname}`);
}

it('[AC-F1-12c-INVITE#33] 可邀请态没有绑定、核对或改绑类操作；复制与保存前后 HTTP 只有 GET /v1/invites/me', async () => {
  const http = inviteServer();
  const asked = watchApi(http);
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  expect(controls(BIND_CONTROLS)).toEqual([]);

  const user = userEvent.setup();
  await user.click(entry(/复制邀请码/));
  await waitFor(() => expect(http.calls('clipboard.write')).toHaveLength(1));
  await user.click(entry(/复制邀请链接/));
  await waitFor(() => expect(http.calls('clipboard.write')).toHaveLength(2));
  await savePoster(user, http, /保存海报/, posterUrl);
  await settle();

  // 复制、保存之后也不冒出「确认绑定」之类的后续步骤。
  expect(controls(BIND_CONTROLS)).toEqual([]);
  expect(
    screen.queryAllByRole('dialog').filter((d) => BIND_CONTROLS.test(d.textContent ?? '')),
  ).toEqual([]);
  expect(asked(), '本页只要这一个接口，不碰绑定').toEqual([`GET ${INVITE_PATH}`]);
  expect(nonInviteRequests(http), '本页不发绑定（POST /v1/me/inviter 等）或其他请求').toEqual([]);
  // 也没有让人填写邀请码的输入框（那是被邀请人的绑定页 InviteBackfill，不属于本页）。
  expect(screen.queryAllByRole('textbox')).toEqual([]);
});

it('[AC-F1-12c-INVITE#34] 暂不可邀请态同样没有绑定、核对或改绑类操作，也不发绑定请求', async () => {
  const http = inviteServer({ invite: () => reply(unavailable) });
  const asked = watchApi(http);
  mount(http.api);
  await screen.findAllByText(copy.unavailable, { exact: false });
  await settle();
  expect(controls(BIND_CONTROLS)).toEqual([]);
  expect(screen.queryAllByRole('textbox')).toEqual([]);
  expect(asked(), '本页只要这一个接口，不碰绑定').toEqual([`GET ${INVITE_PATH}`]);
  expect(nonInviteRequests(http)).toEqual([]);
});
