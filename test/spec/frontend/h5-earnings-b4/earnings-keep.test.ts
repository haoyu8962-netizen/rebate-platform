// @vitest-environment jsdom
// 收益看板第 4 批不得改坏的已有行为（design/specs/app-earnings.md §1、§2）：没到「选了平台且没有收益」时不出现
// 【查看所有平台】；已结算为负只带负号、不另加提示；邀请栏只有推广收益，不出邀请奖励活动的文案与金额。
// 依据：规格 §2 自购分享两栏与邀请栏行；BR-FUND-25 细则三栏、「页面按带符号金额显示」与「platform 筛选」。
// 期望值按 BR-TEXT-10 手算，不调用实现的格式化函数。
import { cleanup, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  ALL,
  config,
  copy,
  earningsServer,
  platformNames,
  reply,
  summary,
  zeroSummary,
} from '../h5-earnings/earnings-fixtures.ts';
import {
  columnValues,
  control,
  isSelected,
  money,
  mount,
  pageText,
  ready,
  section,
  squash,
} from '../h5-earnings/earnings-helpers.ts';
import { buttons, edited as withNulls, wording } from './earnings-b4-helpers.ts';

const texts = dictionary.texts;
const MONEY = /[+−-]?[¥￥]\d+(?:\.\d+)?/g;

it('[AC-F1-12c-EARN#21] 选了平台但有收益，或在「全部」没有收益时，都不出现【查看所有平台】', async () => {
  mount(earningsServer().api);
  await ready();
  await userEvent.setup().click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['2']));
  expect(isSelected(control(platformNames.taobao))).toBe(true);
  expect(buttons(document.body, wording.allPlatforms)).toEqual([]);
  cleanup();

  const view = mount(earningsServer({ summary: () => reply(zeroSummary) }).api);
  await ready();
  expect(isSelected(control(ALL))).toBe(true);
  expect(pageText(view.container)).toContain(
    squash(copy.emptyHint.replace('{period}', copy.period.this_month)),
  );
  expect(buttons(document.body, wording.allPlatforms)).toEqual([]);
});

/** Page text and every aria-label/title, with money tokens blanked so only the sign can differ. */
function shape(container: HTMLElement): { text: string; labels: string[] } {
  const blank = (value: string | null) => squash(value).replace(MONEY, '¤');
  return {
    text: blank(container.textContent),
    labels: Array.from(container.querySelectorAll('[aria-label], [title], [aria-description]')).map(
      (element) =>
        ['aria-label', 'title', 'aria-description']
          .map((name) => blank(element.getAttribute(name)))
          .join('|'),
    ),
  };
}

it('[AC-F1-12c-EARN#33] 已结算为负只多一个负号：与同额为正时相比，页面文字与读屏标签不多任何提示', async () => {
  // 自购本月 -520、邀请上月 -15（BR-FUND-25「页面按带符号金额显示」；规格 §2「不另加提示」）。
  const positive = withNulls(summary, (draft) => {
    draft.self!.this_month!.credited_fen = 520;
    draft.referral!.last_month!.credited_fen = 15;
  });
  const shapes: { now: ReturnType<typeof shape>; last: ReturnType<typeof shape> }[] = [];
  for (const [data, credited] of [
    [summary, '-¥5.2'],
    [positive, '¥5.2'],
  ] as const) {
    const view = mount(earningsServer({ summary: () => reply(data) }).api);
    await ready();
    expect(columnValues(copy.self).credited).toEqual([credited]);
    const now = shape(view.container);
    await userEvent.setup().click(control(copy.period.last_month));
    await waitFor(() => expect(isSelected(control(copy.period.last_month))).toBe(true));
    shapes.push({ now, last: shape(view.container) });
    cleanup();
  }
  expect(shapes[0]).toEqual(shapes[1]);
});

it('[AC-F1-12c-EARN#34] 邀请栏只有推广收益：邀请奖励活动开着也不出奖励文案与奖励金额，说明在邀请栏内只出现一次', async () => {
  const rewardOn = () => ({
    ...config(),
    invite: { reward_enabled: true, reward_amount_fen: 1000 },
  });
  const http = earningsServer({ config: rewardOn });
  const view = mount(http.api);
  await ready();
  const banned = [
    texts['invite.reward.tip'],
    texts['invite.reward.tip_inviter'],
    texts['ledger_type.REWARD.name_invite'],
    texts['ledger_type.REWARD.hint_invite'],
  ].flatMap((sentence) => sentence.split('{amount}').filter((part) => part.length >= 4));
  const referralMoney = ['¥0.54', '¥0.3', '¥0.77', '-¥0.15'];
  const check = () => {
    const text = pageText(view.container);
    for (const part of banned) expect(text).not.toContain(squash(part));
    const card = section(copy.referral);
    for (const amount of money(card)) expect(referralMoney, amount).toContain(amount);
    const notes = text.split(squash(copy.referralNote)).length - 1;
    expect(notes, 'earnings.referral.note 只在邀请栏内出现一次').toBe(1);
    expect(squash(card.textContent)).toContain(squash(copy.referralNote));
  };
  check();
  const user = userEvent.setup();
  await user.click(control(copy.period.last_month));
  await waitFor(() => expect(isSelected(control(copy.period.last_month))).toBe(true));
  check();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['1']));
  check();
});
