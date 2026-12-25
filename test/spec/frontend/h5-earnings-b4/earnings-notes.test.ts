// @vitest-environment jsdom
// 收益看板第 4 批：统计说明、如何核对入账、如何核对邀请收益、【查看所有平台】、分栏重试又失败与邀请栏的出错条件
// （design/specs/app-earnings.md §1、§2「第 4 批」；BR-FUND-25 及其细则；BR-TEXT-19 流水名称）。
// 说明文字 08 还没有键，只断言规格与 08 写明的内容，不逐字比对整段。
// ledger-helpers 放在 earnings-helpers 前面：两者都固定 Date，后注册的（看板的 NOW）生效。
import { mount as mountLedger } from '../h5-ledger/ledger-helpers.ts';
import { ledgerNames, ledgerServer } from '../h5-ledger/ledger-fixtures.ts';
import { act, cleanup, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  ALL,
  copy,
  earningsServer,
  platformNames,
  reply,
  summary,
  zeroSummary,
  type EarningsSummary,
} from '../h5-earnings/earnings-fixtures.ts';
import {
  columnValues,
  control,
  exactName,
  expectQuery,
  isSelected,
  money,
  mount,
  numbers,
  pageText,
  ready,
  section,
  squash,
} from '../h5-earnings/earnings-helpers.ts';
import {
  before,
  buttons,
  DASH,
  edited,
  openCompare,
  sentences,
  source,
  spoken,
  state,
  whole,
  withoutAmounts,
  wording,
  type User,
} from './earnings-b4-helpers.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

/** BR-TEXT-19 / 字典：邀请奖励（活动奖励）与好友推广奖励（间推分佣）是两种流水。 */
const REWARD = dictionary.texts['ledger_type.REWARD.name_invite'];
const INDIRECT = ledgerNames.INDIRECT;
/** 余额流水的筛选名（规格 §2「与余额流水的互相引用」，design/specs/app-ledger.md 归类表）。 */
const FILTER = { self: '自购', share: '分享', referral: '邀请', adjustment: '扣回与调整' } as const;
const NOT_COUNTED = /不(?:计|包括|包含|含|算|统计)/;
const COUNTED = /计入|包括|包含|含|算|统计|在内/;

/** Open a plain note from a button of the page and return its dialog. */
async function openNote(user: User, name: string): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: exactName(name) }));
  return screen.findByRole('dialog', { name: exactName(name) });
}

/** The reconciliation note at the bottom of 「按月对比」, from its heading on. */
function reconcileText(dialog: HTMLElement): string {
  const text = squash(dialog.textContent);
  const at = text.indexOf(wording.reconcile);
  expect(at, `弹层底部有「${wording.reconcile}」`).toBeGreaterThanOrEqual(0);
  return text.slice(at + wording.reconcile.length);
}

it('[AC-F1-12b-EARN#15] 点「统计说明」写明付款笔数按付款时间、已结算按入账时间归期，不发请求', async () => {
  const http = earningsServer();
  mount(http.api);
  await ready();
  const text = squash((await openNote(userEvent.setup(), wording.statistics)).textContent);
  // 分隔符含「、」：「笔数按入账时间、已结算按付款时间」这种写反的句子不能蒙混过去。
  expect(text).toMatch(/付款时间[^，。；、]*笔数|笔数[^，。；、]*付款时间/);
  expect(text).toMatch(/入账(?:时间|日期)[^，。；、]*结算|结算[^，。；、]*入账(?:时间|日期)/);
  await act(async () => {});
  expect(http.summaryRequests()).toHaveLength(1);
});

it('[AC-F1-12b-EARN#16] 「如何核对入账」依次讲归期可能不同月、凑狸底部「订单」、余额流水，只有文字没有跳转', async () => {
  mount(earningsServer().api);
  await ready();
  const user = userEvent.setup();
  const dialog = await openCompare(user, 'self');
  for (const column of ['self', 'share'] as const) {
    await user.click(source(dialog, column));
    await waitFor(() => expect(isSelected(source(dialog, column))).toBe(true));
    const text = reconcileText(dialog);
    const months = text.search(/不同的?月份/);
    const orders = text.indexOf('凑狸底部「订单」');
    const ledger = text.indexOf('余额流水');
    expect(months, '两种归期可能落在不同月份').toBeGreaterThanOrEqual(0);
    expect(orders, '逐笔看订单').toBeGreaterThan(months);
    expect(ledger, '看入账').toBeGreaterThan(orders);
    expect(within(dialog).queryAllByRole('link')).toEqual([]);
    expect(within(dialog).queryAllByRole('button', { name: /订单|流水/ })).toEqual([]);
  }
});

it('[AC-F1-12b-EARN#17] 核对说明里写的「自购」「分享」「邀请」「扣回与调整」与余额流水页的筛选名逐字一致', async () => {
  mount(earningsServer().api);
  await ready();
  const user = userEvent.setup();
  const dialog = await openCompare(user, 'self');
  expect(reconcileText(dialog)).toContain(`「${FILTER.self}」`);
  expect(reconcileText(dialog)).toContain(`「${FILTER.adjustment}」`);
  await user.click(source(dialog, 'share'));
  await waitFor(() => expect(reconcileText(dialog)).toContain(`「${FILTER.share}」`));
  expect(reconcileText(dialog)).toContain(`「${FILTER.adjustment}」`);
  await user.click(within(dialog).getByRole('button', { name: wording.viewMonth.this_month }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const note = await openNote(user, wording.referralGuide);
  expect(squash(note.textContent)).toContain('余额流水');
  expect(squash(note.textContent)).toContain(`「${FILTER.referral}」`);
  cleanup();

  mountLedger(ledgerServer().api);
  const filters = await screen.findByLabelText('筛选余额流水');
  for (const name of Object.values(FILTER))
    expect(within(filters).queryAllByText(exactName(name)), `筛选「${name}」`).toHaveLength(1);
});

it('[AC-F1-12b-EARN#18] 选了某个平台时，「如何核对入账」写明余额流水不分平台', async () => {
  mount(earningsServer().api);
  await ready();
  const user = userEvent.setup();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['2']));
  const dialog = await openCompare(user, 'self');
  for (const column of ['self', 'share'] as const) {
    await user.click(source(dialog, column));
    await waitFor(() => expect(isSelected(source(dialog, column))).toBe(true));
    const told = sentences(reconcileText(dialog)).filter(
      (sentence) =>
        sentence.includes('流水') && /[不没无][^，。；]*平台|(?:全部|所有|各)平台/.test(sentence),
    );
    expect(told, `「${copy[column]}」的核对说明讲到余额流水没有平台筛选`).not.toEqual([]);
  }
});

it('[AC-F1-12b-EARN#19] 「如何核对邀请收益」写明扣回、补差、邀请奖励不计入已结算，好友推广奖励计入', async () => {
  mount(earningsServer().api);
  await ready();
  const dialog = await openNote(userEvent.setup(), wording.referralGuide);
  const lines = sentences(dialog.textContent);
  for (const name of ['扣回', '补差', REWARD])
    expect(
      lines.filter((line) => line.includes(name) && NOT_COUNTED.test(line)),
      `写明「${name}」不计入`,
    ).not.toEqual([]);
  const indirect = lines
    .flatMap((line) => line.split(/[，,（）()]/))
    .filter((clause) => clause.includes(INDIRECT));
  expect(indirect, `写到「${INDIRECT}」`).not.toEqual([]);
  for (const clause of indirect) expect(clause, '好友推广奖励是计入的').not.toMatch(NOT_COUNTED);
  expect(
    indirect.filter((clause) => COUNTED.test(clause)),
    `写明「${INDIRECT}」计入`,
  ).not.toEqual([]);
  // 去掉两个完整名称后不再有笼统的「奖励」。
  const rest = squash(dialog.textContent).replaceAll(INDIRECT, '').replaceAll(REWARD, '');
  expect(rest).not.toContain('奖励');
});

/** 「全部」自购、分享有收益，邀请栏两个月都是 0（邀请栏不分平台，两次响应须一致）。 */
const noReferral: EarningsSummary = { ...summary, referral: zeroSummary.referral };

it('[AC-F1-12b-EARN#20] 选了平台且没有收益：三栏之前有【查看所有平台】，点了回到「全部」并不带平台重新请求，期间不变', async () => {
  const http = earningsServer({
    summary: (url) => reply(url.searchParams.has('platform') ? zeroSummary : noReferral),
  });
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  await user.click(control(copy.period.last_month));
  await user.click(control(platformNames.taobao));
  const reset = await screen.findByRole('button', { name: exactName(wording.allPlatforms) });
  expect(columnValues(copy.self)).toEqual({ count: ['0'], est: ['¥0'], credited: ['¥0'] });
  expect(before(reset, whole(document.body, copy.self)[0]!), '在三栏之前').toBe(true);
  await user.click(reset);
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  expectQuery(http.summaryRequests()[2]!);
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['7']));
  expect(isSelected(control(ALL))).toBe(true);
  expect(isSelected(control(copy.period.last_month)), '期间不变').toBe(true);
  expect(buttons(document.body, wording.allPlatforms)).toEqual([]);
});

it('[AC-F1-12b-EARN#22] 自购栏整块出错点【重试】又失败：重取期间顶部写「正在刷新…」，之后这一栏仍出错，页面最上方另出带【重试】的失败横条', async () => {
  const pending = Promise.withResolvers<Response>();
  const http = earningsServer({
    summary: (_url, count) =>
      count === 1 ? reply(withoutAmounts(summary, 'self', ['this_month'])) : pending.promise,
  });
  const view = mount(http.api);
  await ready();
  expect(whole(document.body, state.failedTitle)).toHaveLength(1);
  expect(pageText(view.container)).not.toContain(squash(copy.loadFailed));
  await userEvent.setup().click(screen.getByRole('button', { name: exactName(state.retry) }));
  await waitFor(() => expect(whole(document.body, wording.refreshing)).toHaveLength(1));
  expect(
    before(whole(document.body, wording.refreshing)[0]!, control(copy.period.this_month)),
    '在页面顶部',
  ).toBe(true);
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(2));
  await act(async () => {
    pending.resolve(reply(null, 50001, 500));
  });
  await waitFor(() => expect(whole(document.body, copy.loadFailed)).toHaveLength(1));
  const retries = buttons(document.body, state.retry);
  expect(retries, '横条与自购栏各有一个【重试】').toHaveLength(2);
  const period = control(copy.period.this_month);
  expect(before(whole(document.body, copy.loadFailed)[0]!, period), '横条在页面最上方').toBe(true);
  expect(before(retries[0]!, period), '横条自带【重试】').toBe(true);
  const failed = whole(document.body, state.failedTitle);
  expect(failed, '自购栏保持出错').toHaveLength(1);
  expect(before(whole(document.body, copy.self)[0]!, failed[0]!)).toBe(true);
  expect(before(failed[0]!, whole(document.body, copy.share)[0]!)).toBe(true);
  expect(columnValues(copy.share)).toEqual({ count: ['6'], est: ['¥10.01'], credited: ['¥0.61'] });
});

it('[AC-F1-12b-EARN#23] 邀请栏按本月、上月四个金额一起判断：只缺本月时照常列出并写「—」，四个都缺才整栏出错，重试后恢复', async () => {
  const half = withoutAmounts(summary, 'referral', ['this_month']);
  mount(earningsServer({ summary: () => reply(half) }).api);
  await ready();
  const card = section(copy.referral);
  expect(money(card)).toEqual(['¥0.77', '-¥0.15']);
  expect(squash(card.textContent).split(DASH), '本月两个金额各写一个「—」').toHaveLength(3);
  // BR-TEXT-10 细则「金额缺失」：每个「—」都读 state.value_missing.a11y，不读符号。
  // 指标名靠表格的行列标题读出来：本月那一行里，每个指标列下面的格子只有「—」和这句读屏文字。
  const [head, ...rows] = within(card).getAllByRole('row');
  const thisMonth = rows.filter((row) =>
    squash(row.textContent).startsWith(copy.period.this_month),
  );
  expect(thisMonth).toHaveLength(1);
  expect(within(thisMonth[0]!).getByRole('rowheader').textContent).toBe(copy.period.this_month);
  for (const name of [copy.estPromo, copy.credited]) {
    const columns = Array.from(head!.children);
    const at = columns.findIndex((cell) => squash(spoken(cell)).startsWith(squash(name)));
    expect(within(head!).getAllByRole('columnheader'), `有「${name}」列标题`).toContain(
      columns[at],
    );
    const cell = thisMonth[0]!.children[at] as HTMLElement;
    expect(within(thisMonth[0]!).getAllByRole('cell')).toContain(cell);
    expect(squash(spoken(cell)), `本月「${name}」读屏`).toBe(squash(state.missingA11y));
    const seen = squash(cell.textContent).replace(squash(state.missingA11y), '');
    expect(seen, `本月「${name}」只显示「—」，不带正负号与「¥」`).toBe(DASH);
  }
  expect(whole(document.body, state.failedTitle)).toEqual([]);
  cleanup();

  const none = withoutAmounts(summary, 'referral', ['this_month', 'last_month']);
  const http = earningsServer({ summary: (_url, count) => reply(count === 1 ? none : summary) });
  mount(http.api);
  await ready();
  const failed = whole(document.body, state.failedTitle);
  expect(failed).toHaveLength(1);
  expect(before(whole(document.body, copy.referral)[0]!, failed[0]!), '出错的是邀请栏').toBe(true);
  expect(columnValues(copy.self)).toEqual({ count: ['5'], est: ['¥8.12'], credited: ['-¥5.2'] });

  // 整块进错误态：说明与【重试】都在邀请栏里，栏内不再列金额（BR-TEXT-14 表 C「通用状态·加载失败」）。
  let block = whole(document.body, copy.referral)[0]!.parentElement!;
  while (!block.contains(failed[0]!)) block = block.parentElement!;
  for (const other of [copy.self, copy.share])
    expect(whole(block, other), `邀请栏里没有「${other}」`).toEqual([]);
  expect(squash(block.textContent)).toContain(squash(state.failedDesc));
  expect(money(block)).toEqual([]);
  expect(buttons(block, state.retry), '邀请栏里有【重试】').toHaveLength(1);
  await userEvent.setup().click(buttons(block, state.retry)[0]!);
  await waitFor(() => expect(whole(document.body, state.failedTitle)).toEqual([]));
  expect(money(section(copy.referral))).toEqual(['¥0.54', '¥0.3', '¥0.77', '-¥0.15']);
  expect(buttons(document.body, state.retry)).toEqual([]);
  expect(columnValues(copy.self)).toEqual({ count: ['5'], est: ['¥8.12'], credited: ['-¥5.2'] });
  expect(http.summaryRequests()).toHaveLength(2);
});

it('[AC-F1-12b-EARN#27] 点「如何核对邀请收益」只打开一段说明：不请求、不跳转，说明里没有金额、笔数与去流水、订单的入口', async () => {
  const http = earningsServer();
  mount(http.api);
  await ready();
  const note = await openNote(userEvent.setup(), wording.referralGuide);
  expect(squash(note.textContent)).toContain('余额流水');
  expect(money(note)).toEqual([]);
  expect(numbers(note)).toEqual([]);
  expect(within(note).queryAllByRole('link')).toEqual([]);
  expect(within(note).queryAllByRole('button', { name: /流水|订单|好友/ })).toEqual([]);
  await act(async () => {});
  expect(http.requests, '只有进页取汇总的那一次').toHaveLength(1);
  expect(http.calls('nav.open')).toEqual([]);
});

it('[AC-F1-12b-EARN#28] 邀请栏始终同时列出本月、上月各自的预估与已结算，不随期间切换和平台筛选变', async () => {
  mount(earningsServer().api);
  await ready();
  const user = userEvent.setup();
  const check = () => {
    const rows = within(section(copy.referral)).getAllByRole('row');
    for (const [key, amounts] of [
      ['this_month', ['¥0.54', '¥0.3']],
      ['last_month', ['¥0.77', '-¥0.15']],
    ] as const) {
      const row = rows.filter((item) => squash(item.textContent).startsWith(copy.period[key]));
      expect(row, `「${copy.period[key]}」一行`).toHaveLength(1);
      expect(money(row[0]!)).toEqual(amounts);
    }
    expect(money(section(copy.referral))).toHaveLength(4);
  };
  check();
  await user.click(control(copy.period.today));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['1']));
  check();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(columnValues(copy.self).count).toEqual(['9']));
  check();
});

it('[AC-F1-12b-EARN#29] 页面上某栏的付款笔数取不到写「—」，不补 0，同栏金额照常', async () => {
  const data = edited(summary, (draft) => {
    delete draft.self!.this_month!.paid_count;
  });
  mount(earningsServer({ summary: () => reply(data) }).api);
  await ready();
  const card = section(copy.self);
  expect(money(card)).toEqual(['¥8.12', '-¥5.2']);
  expect(squash(card.textContent).split(DASH), '只有付款笔数写「—」').toHaveLength(2);
  expect(numbers(card)).toEqual([]);
  expect(columnValues(copy.share).count).toEqual(['6']);
});

it('[AC-F1-12b-EARN#35] 邀请栏的说明放在栏头，排在这一栏的金额之前', async () => {
  mount(earningsServer().api);
  await ready();
  const column = section(copy.referral);
  const note = within(column).getByText(copy.referralNote, { exact: false });
  const amounts = within(column).getAllByText(/^[+-]?¥/);
  expect(before(note, amounts[0]!), '说明在第一个金额之前').toBe(true);
});
