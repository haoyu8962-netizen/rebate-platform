// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  configAnswer,
  copy,
  inviteCode,
  inviteConfig,
  inviteServer,
} from '../h5-invite/invite-fixtures.ts';
import { controls, mount, pageText, squash } from '../h5-invite/invite-helpers.ts';
import { b4copy } from './invite-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 依据：
// - BR-INV-24 ⑨：/v1/config.invite.reward_enabled（= 活动有效）为 true 时邀请页才显示
//   invite.reward.tip_inviter 与活动规则；BR-INV-18 细则「邀请页规则摘要明说不发奖励」：
//   无效时（含开关默认 off）显示「不发放」一句，有效时才显示奖励句与活动规则摘要（含
//   eligibility_days 天数）；01 F-INV-12 验收：「开关关闭时没有任何展示」。
// - BR-INV-18 细则（2026-10-21 W-08 改引）：邀请页用邀请人看的 tip_inviter，invite.reward.tip
//   是登录页与落地页给被邀请人看的句子。
// h5-invite 已用默认金额 1000 分覆盖开关关闭；这里换非默认金额与天数，确认关闭时配置里的金额、
// 天数都不漏到页面上。

it('[AC-F1-12c-INVITE#31] 活动无效但配置带非默认金额与天数：页面不出现金额、天数、各得或奖励活动说法', async () => {
  const http = inviteServer({
    config: () => configAnswer(inviteConfig({ enabled: false, amount_fen: 1550 }, 45)),
  });
  const view = mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const text = pageText(view.container);
  expect(text).toContain(squash(copy.noReward));
  for (const forbidden of ['15.5', '¥15', '各得', '45天', squash(copy.rewardTitle)]) {
    expect(text, `活动无效时不应出现「${forbidden}」`).not.toContain(forbidden);
  }
  expect(controls(new RegExp(copy.rewardRules))).toEqual([]);
});

it('[AC-F1-12c-INVITE#32] 活动有效：邀请页只用邀请人看的奖励句，不出现给被邀请人看的 invite.reward.tip', async () => {
  const http = inviteServer({
    config: () => configAnswer(inviteConfig({ enabled: true, amount_fen: 1000 })),
  });
  const view = mount(http.api);
  await screen.findAllByText(copy.rewardTitle, { exact: false });
  const text = pageText(view.container);
  expect(text).toContain(squash(copy.rewardTip.replace('{amount}', '¥10')));
  expect(text).not.toContain(squash(b4copy.inviteeTip.replace('{amount}', '¥10')));
  expect(text).not.toContain(squash(b4copy.inviteeTip.split('{amount}')[0]!));
});
