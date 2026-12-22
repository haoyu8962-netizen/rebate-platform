// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  inviteCode as fixtureCode,
  inviteServer,
  landingUrl as fixtureLanding,
  myInvite,
  posterUrl as fixturePoster,
  reply,
  type InviteServer,
} from '../h5-invite/invite-fixtures.ts';
import { entry, mount, pageText, savePoster } from '../h5-invite/invite-helpers.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 依据：规格 app-invite-share.md §1「可邀请」数据来源 getMyInvite · 200（invite_code、landing_url、
// poster_url、direct_count），§2 邀请码卡展示 invite_code、复制邀请码 / 邀请链接、【保存海报】
// 预览与保存 poster_url（服务端出图，TECH-13）；BR-INV-18：landing_url 由服务端给出、可附加渠道码
// 参数。这里换一组与 h5-invite 夹具不同的值（明显的假域名），确保页面展示与写入的都是接口这次返回的。

const CODE = 'P3W8NZ';
const LANDING = `https://share.example.invalid/i/${CODE}?ch=poster&v=2`;
const POSTER = `https://media.example.invalid/posters/invite-${CODE}-v7.png`;

function clipboardTexts(http: InviteServer): unknown[] {
  return http
    .calls('clipboard.write')
    .map((request) => (request.params as { text?: unknown } | undefined)?.text);
}

it('[AC-F1-12c-INVITE#35] 页面显示的邀请码、复制写入的码与链接、海报预览与保存的图都取接口本次返回值', async () => {
  const http = inviteServer({
    invite: () => reply(myInvite({ invite_code: CODE, landing_url: LANDING, poster_url: POSTER })),
  });
  const view = mount(http.api);
  await screen.findAllByText(CODE, { exact: false });
  const text = pageText(view.container);
  // 不得出现别的码或链接（例如写死的样例值）。
  expect(text).not.toContain(fixtureCode);
  expect(text).not.toContain(fixtureLanding);

  const user = userEvent.setup();
  await user.click(entry(/复制邀请码/));
  await waitFor(() => expect(clipboardTexts(http)).toEqual([CODE]));
  await user.click(entry(/复制邀请链接/));
  // 链接原样写入：不删改渠道参数、不另拼域名或路径。
  await waitFor(() => expect(clipboardTexts(http)).toEqual([CODE, LANDING]));

  const { previewed } = await savePoster(user, http, /保存海报/, POSTER);
  expect(previewed, '海报预览显示接口返回的 poster_url').toBe(true);
  expect(http.calls('media.saveImage').map((request) => request.params)).toEqual([
    { urls: [POSTER] },
  ]);
  const shownImages = Array.from(document.querySelectorAll('img')).map((img) => img.src);
  expect(shownImages).not.toContain(fixturePoster);
  // 点缩略图看大图，交给原生的也是同一张。
  await user.click(entry(/预览邀请海报/));
  await waitFor(() =>
    expect(
      http
        .calls('media.previewImage')
        .flatMap((request) => (request.params as { urls?: unknown[] }).urls ?? []),
    ).toEqual([POSTER]),
  );
});
