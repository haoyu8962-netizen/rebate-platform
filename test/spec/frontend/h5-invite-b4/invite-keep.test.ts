// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  copy,
  inviteCode,
  inviteServer,
  myInvite,
  reply,
  rewardLead,
  unavailable,
  type MyInvite,
} from '../h5-invite/invite-fixtures.ts';
import { controls, mount, pageText, squash } from '../h5-invite/invite-helpers.ts';
import { PROMO_WHERE, durations, inviteAnswer } from './invite-b4-kit.ts';
import { POSTER_THUMB, PREVIEW_AND_SHARE, PREVIEW_ONLY, dropBridge } from './invite-preview-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

// 邀请页第 4 批不得改坏的已有行为：没有链接按暂不可邀请、奖励金额不可用按活动无效、桥没有客服就不给客服按钮。
// 依据：规格 app-invite-share.md
// - §1（第 4 批）：没有可用的邀请链接时按「暂不可邀请」显示。其余不可用的写法（邀请码不合格式、http 地址、
//   带用户信息）是第 4 批的新行为，由 F1-12b 补。
// - §1「可邀请（奖励活动无效）」：开关为真但金额缺失、不是正整数，也按无效显示。
// - §6：桥缺哪个方法，就不出现对应的按钮，不留点了没反应的按钮。

const unusableInvites: { label: string; invite: Partial<MyInvite> }[] = [
  { label: '邀请链接为 null', invite: { landing_url: null } },
];

it.each(unusableInvites)(
  '[AC-F1-12c-INVITE#15] can_invite=true 但$label：按暂不可邀请显示，不给复制、海报与预览入口',
  async ({ invite }) => {
    const http = inviteServer({ invite: () => reply(myInvite(invite)) });
    const view = mount(http.api);
    await screen.findAllByText(copy.unavailable, { exact: false });
    for (const name of [
      /复制邀请码/,
      /复制邀请链接/,
      /保存海报/,
      POSTER_THUMB,
      PREVIEW_AND_SHARE,
      PREVIEW_ONLY,
    ]) {
      expect(controls(name), `不应出现入口 ${String(name)}`).toEqual([]);
    }
    expect(pageText(view.container), '没有邀请码卡').not.toContain(
      invite.invite_code ?? inviteCode,
    );
  },
);

it.each([
  { label: '缺失', amount: undefined },
  { label: '是 0', amount: 0 },
  { label: '是小数', amount: 1000.5 },
  { label: '是字符串', amount: '1000' },
])(
  '[AC-F1-12c-INVITE#20] 活动开关为真但金额$label：按活动无效显示，不出奖励卡和金额，不补默认金额',
  async ({ amount }) => {
    const http = inviteServer({
      config: () => inviteAnswer({ reward_enabled: true, reward_amount_fen: amount }),
    });
    const view = mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    // 邀请码出现时配置已取回（取回前是骨架）；第 4 批起这里的 7 天取自 backfill_hours。
    await waitFor(() => expect(durations(pageText(view.container))).toEqual(['7天']));
    const text = pageText(view.container);
    expect(text).toContain(squash(copy.noReward));
    for (const forbidden of [copy.rewardTitle, rewardLead, '¥']) {
      expect(text, `金额不可用时不应出现「${forbidden}」`).not.toContain(squash(forbidden));
    }
    expect(controls(new RegExp(copy.rewardRules))).toEqual([]);
  },
);

it('[AC-F1-12c-INVITE#23] 暂不可邀请而桥没有 cs.open：不出现【联系客服】，人数卡入口照常', async () => {
  const http = inviteServer({ invite: () => reply(unavailable) });
  dropBridge('cs.open');
  mount(http.api);
  await screen.findAllByText(copy.unavailable, { exact: false });
  expect(controls(PROMO_WHERE)).toHaveLength(1);
  expect(controls(/联系客服/)).toEqual([]);
});
