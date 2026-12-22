// @vitest-environment jsdom
import { userEvent } from '@testing-library/user-event';
import type { BridgeErrorCode, BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import { expect, it } from 'vitest';
import {
  configAnswer,
  copy,
  inviteCode,
  inviteConfig,
  inviteServer,
  landingUrl,
} from '../h5-invite/invite-fixtures.ts';
import {
  controls,
  entry,
  expectNotice,
  mount,
  noticeShown,
  squash,
} from '../h5-invite/invite-helpers.ts';
import { PROMO_WHERE, overrideBridge } from './invite-b4-kit.ts';
import {
  PREVIEW_AND_SHARE,
  PREVIEW_ONLY,
  answerError,
  answerOk,
  dropBridge,
  openPreview,
  words,
} from './invite-preview-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

// 依据：规格 app-invite-share.md（第 4 批）
// - §6：桥缺哪个方法，就不出现对应的按钮，不留点了没反应的按钮；§2 各行写明 clipboard.write、
//   media.saveImage、nav.open、share.open 缺失时各自少哪些入口。
// - §2「分享结果」：桥没有 share.open 时，入口改写【预览邀请消息】，预览里不给分享按钮，只给补充说明。
// - §2「人数卡」「邀请规则卡」「邀请奖励活动卡」与 §4 nav.open 行：调用失败或 opened=false 时在卡内提示打不开。
// - §2「邀请码卡」与 §4 clipboard.write 行：写剪贴板任何失败都提示「复制失败，请稍后重试。」。

/** 活动有效且两个帮助入口都配了：【完整规则】【活动规则】本来都会出现。 */
const rewardOn = {
  config: () => configAnswer(inviteConfig({ enabled: true, amount_fen: 1000 })),
};

const RULES_FULL = new RegExp(copy.rulesFull);
const REWARD_RULES = new RegExp(copy.rewardRules);

it('[AC-F1-12b-INVITE#11] 桥没有 share.open：入口写【预览邀请消息】，预览照常可看，只给复制链接的说明、没有分享按钮', async () => {
  const http = inviteServer();
  dropBridge('share.open');
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  expect(controls(PREVIEW_AND_SHARE)).toEqual([]);

  const dialog = await openPreview(userEvent.setup(), PREVIEW_ONLY);
  const text = squash(dialog.textContent);
  expect(text).toContain(landingUrl);
  expect(text).toContain(squash(words.copyInstead));
  expect(within(dialog).queryAllByRole('button', { name: /分享/ })).toEqual([]);
});

it.each([
  { method: 'clipboard.write', gone: [/复制邀请码/, /复制邀请链接/], stays: /保存海报/ },
  { method: 'media.saveImage', gone: [/保存海报/], stays: /复制邀请链接/ },
  { method: 'nav.open', gone: [PROMO_WHERE, RULES_FULL, REWARD_RULES], stays: /复制邀请码/ },
])(
  '[AC-F1-12b-INVITE#12] 桥没有 $method：对应的按钮不出现，其他按钮照常',
  async ({ method, gone, stays }) => {
    const http = inviteServer(rewardOn);
    dropBridge(method);
    mount(http.api);
    // 奖励活动卡已出现，说明邀请信息和配置（含帮助入口）都已生效。
    await screen.findAllByText(copy.rewardTitle, { exact: false });
    expect(controls(stays)).toHaveLength(1);
    for (const name of gone) {
      expect(controls(name), `缺 ${method} 时不应出现 ${String(name)}`).toEqual([]);
    }
  },
);

const copyFailures: { label: string; name: RegExp; code: BridgeErrorCode; done: string }[] = [
  { label: '复制邀请码', name: /复制邀请码/, code: 90500, done: copy.copyCodeDone },
  { label: '复制邀请链接', name: /复制邀请链接/, code: 90404, done: copy.copyLinkDone },
];

it.each(copyFailures)(
  '[AC-F1-12b-INVITE#24] 【$label】写剪贴板失败（$code）：提示「复制失败，请稍后重试。」，不提示已复制',
  async ({ name, code, done }) => {
    const http = inviteServer();
    overrideBridge('clipboard.write', (request) => answerError(request, code));
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    expect(noticeShown(http, words.copyFailed)).toBe(false);
    await userEvent.setup().click(entry(name));
    await expectNotice(http, words.copyFailed);
    expect(noticeShown(http, done)).toBe(false);
  },
);

/** 同时包住两个元素的最小一块的文字（去空白）；两者在同一张卡里时，不会含别的卡的标题。 */
function sharedBlockText(first: HTMLElement, second: HTMLElement): string {
  let block: HTMLElement | null = first;
  while (block !== null && !block.contains(second)) block = block.parentElement;
  return squash(block?.textContent);
}

const openFailures: {
  label: string;
  name: RegExp;
  /** 另外两张卡的标题。 */
  otherCards: string[];
  build: (request: BridgeRequest) => BridgeResponse;
}[] = [
  {
    label: '【在余额流水里查看】opened=false',
    name: PROMO_WHERE,
    otherCards: [copy.rulesTitle, copy.rewardTitle],
    build: (request) => answerOk(request, { opened: false }),
  },
  {
    label: '【在余额流水里查看】调用失败',
    name: PROMO_WHERE,
    otherCards: [copy.rulesTitle, copy.rewardTitle],
    build: (request) => answerError(request, 90500),
  },
  {
    label: '【完整规则】opened=false',
    name: RULES_FULL,
    otherCards: [copy.invitedCount, copy.rewardTitle],
    build: (request) => answerOk(request, { opened: false }),
  },
  {
    label: '【活动规则】调用失败',
    name: REWARD_RULES,
    otherCards: [copy.invitedCount, copy.rulesTitle],
    build: (request) => answerError(request, 90500),
  },
];

it.each(openFailures)(
  '[AC-F1-12b-INVITE#13] $label：在这张卡内提示「暂时无法打开，请稍后重试。」',
  async ({ name, otherCards, build }) => {
    const http = inviteServer(rewardOn);
    overrideBridge('nav.open', build);
    mount(http.api);
    await screen.findAllByText(copy.rewardTitle, { exact: false });
    expect(screen.queryByText(words.openFailed)).toBeNull();
    await userEvent.setup().click(entry(name));
    // 规格要求提示写在卡内，不是原生轻提示；三张卡里只有点的那张给提示。
    const hints = await screen.findAllByText(words.openFailed);
    expect(hints).toHaveLength(1);
    const block = sharedBlockText(entry(name), hints[0]!);
    expect(block).toContain(squash(words.openFailed));
    for (const title of otherCards) {
      expect(block, `提示应在点的那张卡内，不与「${title}」同块`).not.toContain(squash(title));
    }
  },
);
