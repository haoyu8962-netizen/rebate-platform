// @vitest-environment jsdom
// 收益看板第 4 批（design/specs/app-earnings.md 二次改进稿 amt-miss、col-failed）：
// 单个金额缺失写「—」且读屏读 state.value_missing.a11y；一栏金额全缺时只这一栏出错并可重试，其他栏与
// 筛选保留。
// 依据：规格 §1「某个金额缺失、某一栏金额全缺」行、§2 自购分享两栏行、§3 金额缺失行；
// BR-TEXT-10 细则「金额缺失」；BR-TEXT-14 表 C 通用状态键；BR-FUND-25 细则三栏与「platform 筛选」。
// 期望值按 BR-TEXT-10 手算，不调用实现的格式化函数。已有 h5-earnings 覆盖的真实 0、负数带负号、
// 平台筛选取数、referral 为 null 不再重复。
import { act, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  ALL,
  copy,
  defaultSummary,
  earningsServer,
  period,
  platformNames,
  reply,
  summary,
  taobaoSummary,
  type EarningsSummary,
} from '../h5-earnings/earnings-fixtures.ts';
import {
  columnValues,
  control,
  expectQuery,
  isSelected,
  metric,
  money,
  mount,
  numbers,
  pageText,
  ready,
  section,
  squash,
} from '../h5-earnings/earnings-helpers.ts';
import { edited as withNulls } from './earnings-b4-helpers.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const texts = dictionary.texts;
/** BR-TEXT-14 表 C 通用状态键（规格 §3 金额缺失行）。 */
const state = {
  missingA11y: texts['state.value_missing.a11y'],
  failedTitle: texts['state.load_failed.title'],
  failedDesc: texts['state.load_failed.desc'],
  retry: texts['state.retry'],
  loading: texts['state.loading'],
} as const;
/** BR-TEXT-10「缺失」一行：U+2014，一个字符。 */
const DASH = '\u2014';
const SELF_METRICS = [copy.paidCount, copy.estSelf, copy.credited] as const;
const SHARE_METRICS = [copy.paidCount, copy.estPromo, copy.credited] as const;

/** Deepest elements in `root` whose whole text is `text`, outside buttons and dialogs. */
function labels(root: HTMLElement, text: string): HTMLElement[] {
  const wanted = squash(text);
  const all = Array.from(root.querySelectorAll<HTMLElement>('*')).filter(
    (element) =>
      squash(element.textContent) === wanted &&
      element.closest('button, [role="dialog"], [role="tab"], [role="radio"]') === null,
  );
  return all.filter(
    (element) => !all.some((other) => other !== element && element.contains(other)),
  );
}

/**
 * What a screen reader gets from `element`: aria-hidden / hidden subtrees skipped, an aria-label
 * replaces the element's content (approximation of the accessible-name computation).
 */
function spoken(element: Element): string {
  if (element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('hidden')) return '';
  const label = element.getAttribute('aria-label');
  if (label !== null) return label;
  let text = '';
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
    else if (child.nodeType === Node.ELEMENT_NODE) text += spoken(child as Element);
  }
  return text;
}

/**
 * The cell of a metric whose value is missing: the smallest container above the metric name that
 * also holds the dash; it must not hold another metric of the same column.
 */
function missingCell(card: HTMLElement, name: string, others: readonly string[]): HTMLElement {
  const found = labels(card, name);
  expect(found, `「${name}」在栏内只出现一次`).toHaveLength(1);
  let cell: HTMLElement | null = found[0]!.parentElement;
  while (cell !== null && card.contains(cell) && !(cell.textContent ?? '').includes(DASH))
    cell = cell.parentElement;
  expect(cell !== null && card.contains(cell), `「${name}」旁有「${DASH}」`).toBe(true);
  for (const other of others) {
    if (other === name) continue;
    expect(labels(cell!, other), `「${name}」与「${other}」各自成组`).toEqual([]);
  }
  return cell!;
}

/** BR-TEXT-10「金额缺失」：只写「—」，不带 ¥、正负号与 +，不补 0；读屏在标签后读 a11y 词，不读符号。 */
function expectMissing(cell: HTMLElement, name: string): void {
  const text = squash(cell.textContent);
  expect(money(cell), `「${name}」缺失时不显示金额`).toEqual([]);
  expect(numbers(cell), `「${name}」缺失时不补 0`).toEqual([]);
  expect(text).not.toMatch(new RegExp(`[+−-]${DASH}|${DASH}[+−-]`));
  const voice = squash(spoken(cell));
  expect(voice, `「${name}」读屏读 state.value_missing.a11y`).toContain(squash(state.missingA11y));
  expect(voice.indexOf(squash(name)), '先读指标名').toBeGreaterThanOrEqual(0);
  expect(voice.indexOf(squash(state.missingA11y))).toBeGreaterThan(voice.indexOf(squash(name)));
  expect(voice, '读屏不读「—」').not.toContain(DASH);
}

/** `a` comes before `b` in document order. */
function before(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

it('[AC-F1-12b-EARN#30] 单个金额为 null 或缺字段时那一格写「—」、读屏读 state.value_missing.a11y；同栏 0 仍是 ¥0，其他格与其他栏照常', async () => {
  // 自购本月：预估为 null、已结算为真实 0；分享本月：已结算字段整个缺失（BR-TEXT-10「为 null 或没有该字段」）。
  const partial = withNulls(summary, (draft) => {
    draft.self!.this_month = { paid_count: 5, est_fen: null, credited_fen: 0 };
    delete draft.share!.this_month!.credited_fen;
  });
  const http = earningsServer({ summary: () => reply(partial) });
  mount(http.api);
  await ready();
  const self = section(copy.self);
  expectMissing(missingCell(self, copy.estSelf, SELF_METRICS), copy.estSelf);
  expect(money(metric(self, copy.credited, SELF_METRICS)), '0 不算缺失').toEqual(['¥0']);
  expect(numbers(metric(self, copy.paidCount, SELF_METRICS))).toEqual(['5']);
  const share = section(copy.share);
  expectMissing(missingCell(share, copy.credited, SHARE_METRICS), copy.credited);
  // 同一块里的其他金额照常显示，且取的是分享栏自己的数（¥10.01），不是自购栏的。
  expect(money(metric(share, copy.estPromo, SHARE_METRICS))).toEqual(['¥10.01']);
  expect(numbers(metric(share, copy.paidCount, SHARE_METRICS))).toEqual(['6']);
  expect(money(section(copy.referral))).toEqual(expect.arrayContaining(['¥0.54', '¥0.3']));
  // 单个缺失不升级成整块出错。
  expect(pageText(document.body)).not.toContain(squash(state.failedTitle));
  expect(pageText(document.body)).not.toContain(squash(copy.loadFailed));
  expect(screen.queryAllByRole('button', { name: new RegExp(`^\\s*${state.retry}\\s*$`) })).toEqual(
    [],
  );
  // 缺失只在本月：切到上月两栏照常显示该期间的数。
  await userEvent.setup().click(control(copy.period.last_month));
  await waitFor(() => expect(isSelected(control(copy.period.last_month))).toBe(true));
  expect(columnValues(copy.self)).toEqual({ count: ['7'], est: ['¥19.9'], credited: ['¥3'] });
  expect(columnValues(copy.share)).toEqual({ count: ['8'], est: ['¥20'], credited: ['¥9.9'] });
  expect(http.summaryRequests()).toHaveLength(1);
});

it('[AC-F1-12b-EARN#31] 切平台后该平台的金额缺失写「—」，不拿「全部」的旧值或 0 补位；回到「全部」照常', async () => {
  const taobaoMissing = withNulls(taobaoSummary, (draft) => {
    draft.self!.this_month!.est_fen = null;
  });
  const http = earningsServer({
    summary: (url) =>
      url.searchParams.get('platform') === 'taobao' ? reply(taobaoMissing) : defaultSummary(url),
  });
  mount(http.api);
  await ready();
  expect(columnValues(copy.self).est).toEqual(['¥8.12']);
  const user = userEvent.setup();
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(2));
  expectQuery(http.summaryRequests()[1]!, 'taobao');
  // BR-TEXT-10：不补 0，不用缓存、其他字段或本机计算推算补位。
  await waitFor(() =>
    expect(numbers(metric(section(copy.self), copy.paidCount, SELF_METRICS))).toEqual(['2']),
  );
  const self = section(copy.self);
  expectMissing(missingCell(self, copy.estSelf, SELF_METRICS), copy.estSelf);
  expect(money(metric(self, copy.credited, SELF_METRICS))).toEqual(['¥3.33']);
  expect(columnValues(copy.share)).toEqual({ count: ['1'], est: ['¥5.55'], credited: ['¥0'] });
  // 邀请栏不受平台筛选（BR-FUND-25）：仍是全部平台合计并注「不分平台」。
  const referral = section(copy.referral);
  expect(money(referral)).toEqual(expect.arrayContaining(['¥0.54', '¥0.3']));
  expect(squash(referral.textContent)).toContain(squash(copy.platformNote));
  await user.click(control(ALL));
  await waitFor(() => expect(columnValues(copy.self).est).toEqual(['¥8.12']));
  expect(columnValues(copy.self)).toEqual({ count: ['5'], est: ['¥8.12'], credited: ['-¥5.2'] });
});

it('[AC-F1-12b-EARN#32] 分享栏金额全缺：只这一栏显示加载失败与【重试】，自购、邀请栏与所选平台、期间保留；重试带同一平台，回来后补上该栏', async () => {
  const blank = { est_fen: null, credited_fen: null };
  const shareMissing = withNulls(taobaoSummary, (draft) => {
    for (const key of ['today', 'yesterday', 'this_month', 'last_month'])
      draft.share![key] = { paid_count: draft.share![key]!.paid_count, ...blank };
  });
  const retried: EarningsSummary = {
    ...taobaoSummary,
    share: { ...taobaoSummary.share, last_month: period(3, 777, 88) },
  };
  const pending = Promise.withResolvers<Response>();
  const http = earningsServer({
    summary: (url, count) =>
      count === 2 ? reply(shareMissing) : count === 3 ? pending.promise : defaultSummary(url),
  });
  mount(http.api);
  await ready();
  const user = userEvent.setup();
  await user.click(control(copy.period.last_month));
  await user.click(control(platformNames.taobao));
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(2));
  await waitFor(() => expect(labels(document.body, state.failedTitle)).toHaveLength(1));

  // 出错的那一块位于自购栏之后、邀请栏之前（规格 §2 栏序），只此一处。
  const failed = labels(document.body, state.failedTitle)[0]!;
  const selfTitle = labels(document.body, copy.self)[0]!;
  const referralTitle = labels(document.body, copy.referral)[0]!;
  expect(before(selfTitle, failed), '出错块在自购栏之后').toBe(true);
  expect(before(failed, referralTitle), '出错块在邀请栏之前').toBe(true);
  expect(pageText(document.body)).toContain(squash(state.failedDesc));
  expect(pageText(document.body), '不是整页出错').not.toContain(squash(copy.loadFailed));
  const retries = screen.getAllByRole('button', { name: new RegExp(`^\\s*${state.retry}\\s*$`) });
  expect(retries, '只有这一栏有【重试】').toHaveLength(1);
  expect(before(selfTitle, retries[0]!) && before(retries[0]!, referralTitle)).toBe(true);

  // 其他栏与筛选保留：自购取淘宝上月的数，邀请栏照常。
  expect(columnValues(copy.self)).toEqual({ count: ['1'], est: ['¥4.44'], credited: ['¥0'] });
  expect(money(section(copy.referral))).toEqual(expect.arrayContaining(['¥0.77', '-¥0.15']));
  expect(isSelected(control(platformNames.taobao))).toBe(true);
  expect(isSelected(control(copy.period.last_month))).toBe(true);

  await user.click(retries[0]!);
  await waitFor(() => expect(http.summaryRequests()).toHaveLength(3));
  expectQuery(http.summaryRequests()[2]!, 'taobao');
  // 规格 §3「按钮等待时 state.loading」：等待期间有按钮的可访问名带「加载中」（文字或读屏名均可）。
  await waitFor(() =>
    expect(
      screen.queryAllByRole('button', { name: new RegExp(state.loading) }),
      `等待时按钮读「${state.loading}」`,
    ).not.toEqual([]),
  );
  // 其他栏与筛选不被清掉。
  expect(columnValues(copy.self)).toEqual({ count: ['1'], est: ['¥4.44'], credited: ['¥0'] });
  expect(isSelected(control(platformNames.taobao))).toBe(true);
  expect(isSelected(control(copy.period.last_month))).toBe(true);

  await act(async () => {
    pending.resolve(reply(retried));
  });
  await waitFor(() =>
    expect(columnValues(copy.share)).toEqual({ count: ['3'], est: ['¥7.77'], credited: ['¥0.88'] }),
  );
  expect(labels(document.body, state.failedTitle)).toEqual([]);
  expect(columnValues(copy.self)).toEqual({ count: ['1'], est: ['¥4.44'], credited: ['¥0'] });
  expect(isSelected(control(platformNames.taobao))).toBe(true);
  expect(isSelected(control(copy.period.last_month))).toBe(true);
  await act(async () => {});
  expect(http.summaryRequests()).toHaveLength(3);
});
