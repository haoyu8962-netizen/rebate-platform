// @vitest-environment jsdom
// F1-12b · 余额流水第 4 批：筛选与翻页、刷新、按月定位。
// 依据 design/specs/app-ledger.md 第 1 节「筛选没有结果」「按月定位」、第 2 节「筛选范围提示」「加载更早」「刷新后」、
// 第 4 节（切换筛选和按月定位都不发请求）、第 6 节「不让人把筛出来的当成全部」「加载与刷新」。
// 已由 ../h5-ledger 与 ../h5-ledger-refresh 覆盖、这里不重复：「全部」的游标翻页、到底、刷新保留已加载页、刷新排队。
import { act, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { emptyTitle, endText, ledgerServer, list, reply } from '../h5-ledger/ledger-fixtures.ts';
import { LOADING, expectQuery, mount, pullDown, reachBottom } from '../h5-ledger/ledger-helpers.ts';
import { alertText, settle } from '../h5-ledger-refresh/refresh-helpers.ts';
import {
  announced,
  button,
  choose,
  copy,
  entriesOf,
  figure,
  isDisabled,
  monthNames,
  monthOptions,
  noButton,
  press,
  row,
  selected,
  shown,
  spoken,
  squash,
  state,
  type Row,
} from './ledger-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const self = (label: string, text: string, amount_fen: number, accounting_date = '2026-10-12') =>
  row(label, text, { amount_fen, accounting_date });
const share = (label: string, text: string, amount_fen: number, accounting_date = '2026-10-12') =>
  row(label, text, { ledger_type: 'SHARE_CREDIT', amount_fen, accounting_date });
const page = (rows: readonly Row[], next: string | null = null) =>
  reply(list(entriesOf(rows), next));
/** 等这一行出现在页面上，正好一次。 */
const visible = (one: Row) => waitFor(() => expect(shown([one])).toEqual([one.label]));

it('[AC-F1-12b-LEDGER#8] 还有下一页时筛出结果要写明只筛已加载的，切换筛选不发请求；「全部」和全部加载完时不写', async () => {
  const mine = self('自购', '+¥1.01', 101);
  const other = share('分享', '+¥1.02', 102);
  const older = self('更早的自购', '+¥1.03', 103);
  const rows = [mine, other, older];
  const http = ledgerServer((_url, n) => (n === 1 ? page([mine, other], 'c1') : page([older])));
  mount(http.api);
  await visible(other);
  expect(screen.queryByText(copy.scope)).toBeNull();
  await choose('自购');
  expect(shown(rows)).toEqual(['自购']);
  expect(screen.getByText(copy.scope)).toBeTruthy();
  await choose('全部');
  expect(shown(rows)).toEqual(['自购', '分享']);
  expect(screen.queryByText(copy.scope)).toBeNull();
  await choose('自购');
  await settle();
  expect(http.requests, '切换筛选不发请求').toHaveLength(1);

  await press(button(copy.loadEarlier));
  await visible(older);
  await settle();
  expect(shown(rows)).toEqual(['自购', '更早的自购']);
  expect(screen.queryByText(copy.scope)).toBeNull();
});

it('[AC-F1-12b-LEDGER#9] 选了某一类：滑到底不自动翻页，【加载更早的流水】点一次只取一页且仍按所选类型显示；回到「全部」恢复自动翻页', async () => {
  const first = share('第一页分享', '+¥1.01', 101);
  const second = self('第二页自购', '+¥1.02', 102);
  const third = share('第三页分享', '+¥1.03', 103);
  const fourth = self('第四页自购', '+¥1.04', 104);
  const rows = [first, second, third, fourth];
  const http = ledgerServer((_url, n) => {
    if (n === 1) return page([first], 'c1');
    if (n === 2) return page([second], 'c2');
    if (n === 3) return page([third], 'c3');
    return page([fourth]);
  });
  mount(http.api);
  await visible(first);
  await choose('分享');
  reachBottom(figure(first.text));
  await settle();
  expect(http.requests, '选了某一类不自动翻页').toHaveLength(1);

  // 取回的这一页没有分享：不连着取下一页，也不把自购混进来。
  await press(button(copy.loadEarlier));
  await waitFor(() => expect(http.requests).toHaveLength(2));
  await settle();
  await waitFor(() => expect(isDisabled(button(copy.loadEarlier))).toBe(false));
  expect(http.requests).toHaveLength(2);
  expectQuery(http.requests[1]!, 'c1');
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['第一页分享']);

  await press(button(copy.loadEarlier));
  await visible(third);
  await settle();
  expect(http.requests).toHaveLength(3);
  expectQuery(http.requests[2]!, 'c2');
  expect(shown(rows)).toEqual(['第一页分享', '第三页分享']);

  await choose('全部');
  expect(shown(rows)).toEqual(['第一页分享', '第二页自购', '第三页分享']);
  reachBottom(figure(third.text));
  await visible(fourth);
  expect(http.requests).toHaveLength(4);
  expectQuery(http.requests[3]!, 'c3');
});

it('[AC-F1-12b-LEDGER#10] 筛选没有结果：还有下一页时写「已加载的流水中」并给【加载更早的流水】，全部加载完才写没有符合筛选条件的', async () => {
  const first = self('自购', '+¥1.01', 101);
  const second = share('分享', '+¥1.02', 102);
  const http = ledgerServer((_url, n) => (n === 1 ? page([first], 'c1') : page([second])));
  mount(http.api);
  await visible(first);
  await choose('邀请');
  expect(screen.getByText(copy.noLoadedMatch)).toBeTruthy();
  expect(announced(copy.noLoadedMatch)).toBe(true);
  for (const text of [copy.noMatch, copy.scope, endText, emptyTitle])
    expect(screen.queryByText(text), text).toBeNull();

  await press(button(copy.loadEarlier));
  await screen.findByText(copy.noMatch);
  expect(announced(copy.noMatch)).toBe(true);
  expect(selected()).toEqual(['邀请']);
  expect(shown([first, second])).toEqual([]);
  expect(screen.queryByText(copy.noLoadedMatch)).toBeNull();
  expect(noButton(copy.loadEarlier)).toBe(true);
});

it('[AC-F1-12b-LEDGER#11] 下拉刷新成功后所选类型不变，只剩新的第一页、月份列表收起；新的第一页没有这一类时按没有结果显示，不回到「全部」', async () => {
  const old = [
    share('旧·十月', '+¥1.01', 101, '2026-10-12'),
    share('旧·九月', '+¥1.02', 102, '2026-09-20'),
  ];
  const oldNext = share('旧·第二页', '+¥1.03', 103, '2026-08-11');
  const fresh = [
    self('新·自购', '+¥2.01', 201, '2026-10-20'),
    share('新·十月', '+¥2.02', 202, '2026-10-19'),
    share('新·九月', '+¥2.03', 203, '2026-09-21'),
  ];
  const last = self('再刷新·自购', '+¥3.01', 301, '2026-10-21');
  const rows = [...old, oldNext, ...fresh, last];
  const http = ledgerServer((_url, n) => {
    if (n === 1) return page(old, 'c1');
    if (n === 2) return page([oldNext]);
    if (n === 3) return page(fresh, 'c2');
    return page([last], 'c3');
  });
  mount(http.api);
  await visible(old[0]!);
  await choose('分享');
  await press(button(copy.loadEarlier));
  await visible(oldNext);
  await press(button(copy.byMonth));
  expect(monthNames()).toHaveLength(3);

  pullDown(figure('+¥1.01'));
  await visible(fresh[1]!);
  await settle();
  expect(http.requests).toHaveLength(3);
  expectQuery(http.requests[2]!);
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['新·十月', '新·九月']);
  expect(button(copy.byLoadedMonth)).toBeTruthy();
  expect(monthNames(), '月份列表收起').toEqual([]);

  pullDown(figure('+¥2.02'));
  await screen.findByText(copy.noLoadedMatch);
  await settle();
  expect(http.requests).toHaveLength(4);
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual([]);
});

it('[AC-F1-12b-LEDGER#12] 刷新失败时已加载的流水和所选类型都不变，【加载更早的流水】先不出现，点顶部【重试】成功后再出现', async () => {
  const old = share('旧·分享', '+¥1.02', 102);
  const fresh = share('新·分享', '+¥2.02', 202);
  const rows = [self('旧·自购', '+¥1.01', 101), old, fresh];
  const http = ledgerServer((_url, n) => {
    if (n === 1) return page(rows.slice(0, 2), 'c1');
    if (n === 2) return reply(null, 50001, 500);
    return page([fresh], 'c2');
  });
  mount(http.api);
  await visible(old);
  await choose('分享');
  expect(button(copy.loadEarlier)).toBeTruthy();
  pullDown(figure(old.text));
  await waitFor(() => expect(alertText()).toContain('刷新失败'));
  await settle();
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['旧·分享']);
  expect(noButton(copy.loadEarlier)).toBe(true);

  await press(button(state.retry));
  await visible(fresh);
  await settle();
  expect(http.requests).toHaveLength(3);
  expectQuery(http.requests[2]!);
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['新·分享']);
  expect(button(copy.loadEarlier)).toBeTruthy();
});

it('[AC-F1-12b-LEDGER#13] 刷新失败、没有【加载更早的流水】可点时，不再写「可继续加载更早的流水」', async () => {
  const mine = share('分享', '+¥1.02', 102);
  const http = ledgerServer((_url, n) => (n === 1 ? page([mine], 'c1') : reply(null, 50001, 500)));
  mount(http.api);
  await visible(mine);
  await choose('分享');
  expect(screen.getByText(copy.scope)).toBeTruthy();
  pullDown(figure(mine.text));
  await waitFor(() => expect(alertText()).toContain('刷新失败'));
  await settle();
  expect(shown([mine])).toEqual(['分享']);
  expect(noButton(copy.loadEarlier)).toBe(true);
  expect(squash(document.body.textContent)).not.toContain('可继续加载更早的流水');
});

it('[AC-F1-12b-LEDGER#14] 正在下拉刷新时【加载更早的流水】禁用，刷新成功后恢复', async () => {
  const pending = Promise.withResolvers<Response>();
  const old = share('旧·分享', '+¥1.02', 102);
  const fresh = share('新·分享', '+¥2.02', 202);
  const http = ledgerServer((_url, n) => (n === 1 ? page([old], 'c1') : pending.promise));
  mount(http.api);
  await visible(old);
  await choose('分享');
  expect(isDisabled(button(copy.loadEarlier))).toBe(false);
  pullDown(figure(old.text));
  await waitFor(() => expect(http.requests).toHaveLength(2));
  await settle();
  expect(isDisabled(button(copy.loadEarlier))).toBe(true);
  await act(async () => {
    pending.resolve(page([fresh], 'c2'));
  });
  await visible(fresh);
  await waitFor(() => expect(isDisabled(button(copy.loadEarlier))).toBe(false));
});

it('[AC-F1-12b-LEDGER#15] 正在下拉刷新时翻页失败的【重试】禁用', async () => {
  const pending = Promise.withResolvers<Response>();
  const mine = self('自购', '+¥1.01', 101);
  const fresh = self('新·自购', '+¥2.01', 201);
  const http = ledgerServer((_url, n) => {
    if (n === 1) return page([mine], 'c1');
    if (n === 2) return reply(null, 50001, 500);
    return pending.promise;
  });
  mount(http.api);
  await visible(mine);
  reachBottom(figure(mine.text));
  await waitFor(() => expect(isDisabled(button(state.retry))).toBe(false));
  pullDown(figure(mine.text));
  await waitFor(() => expect(http.requests).toHaveLength(3));
  await settle();
  expect(isDisabled(button(state.retry))).toBe(true);
  await act(async () => {
    pending.resolve(page([fresh]));
  });
  await visible(fresh);
});

it('[AC-F1-12b-LEDGER#16] 翻页失败时底部只写加载失败标题加【重试】，不带说明句，已加载的不动', async () => {
  // app-ledger.md 第 3 节与 BR-TEXT-14 表 C：列表翻页失败只出 state.load_failed.title 加 state.retry。
  const mine = self('自购', '+¥1.01', 101);
  const http = ledgerServer((_url, n) => (n === 1 ? page([mine], 'c1') : reply(null, 50001, 500)));
  mount(http.api);
  await visible(mine);
  reachBottom(figure(mine.text));
  await screen.findByRole('button', { name: state.retry });
  await settle();
  expect(shown([mine])).toEqual(['自购']);
  expect(screen.queryAllByText(state.failedTitle, { exact: true })).toHaveLength(1);
  expect(squash(document.body.textContent)).not.toContain(squash(state.failedDesc));
});

it('[AC-F1-12b-LEDGER#17] 按月定位只列当前筛选下已加载的月份，只有一个月时不出现；还有下一页时写【定位已加载月份】', async () => {
  const older = self('自购·七月', '+¥1.04', 104, '2026-07-05');
  const rows = [
    self('自购·十月', '+¥1.01', 101, '2026-10-12'),
    share('分享·九月', '+¥1.02', 102, '2026-09-20'),
    share('分享·八月', '+¥1.03', 103, '2026-08-11'),
  ];
  const http = ledgerServer((_url, n) => (n === 1 ? page(rows, 'c1') : page([older])));
  mount(http.api);
  await visible(rows[0]!);
  await press(button(copy.byLoadedMonth));
  expect(monthNames()).toEqual(['2026年10月', '2026年9月', '2026年8月']);
  await press(button(copy.collapseMonths));
  expect(monthNames()).toEqual([]);

  await choose('分享');
  await press(button(copy.byLoadedMonth));
  expect(monthNames()).toEqual(['2026年9月', '2026年8月']);
  await press(button(copy.collapseMonths));

  await choose('自购');
  expect(shown(rows)).toEqual(['自购·十月']);
  for (const name of [copy.byLoadedMonth, copy.byMonth, copy.collapseMonths])
    expect(noButton(name), name).toBe(true);

  await choose('全部');
  reachBottom(figure('+¥1.03'));
  await visible(older);
  await press(button(copy.byMonth));
  expect(monthNames()).toEqual(['2026年10月', '2026年9月', '2026年8月', '2026年7月']);
});

it('[AC-F1-12b-LEDGER#18] 点某个月份：列表收起、焦点移到那个月的标题，不改筛选也不发请求', async () => {
  const rows = [
    self('自购·十月', '+¥1.01', 101, '2026-10-12'),
    share('分享·九月', '+¥1.02', 102, '2026-09-20'),
    share('分享·八月', '+¥1.03', 103, '2026-08-11'),
  ];
  const http = ledgerServer(() => page(rows, 'c1'));
  mount(http.api);
  await visible(rows[0]!);
  await choose('分享');
  await press(button(copy.byLoadedMonth));
  const august = monthOptions().find((option) => squash(option.textContent) === '2026年8月');
  expect(august).toBeDefined();
  await press(august!);
  const heading = screen.getByRole('heading', { name: /2026\s*年\s*8\s*月/ });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(monthNames()).toEqual([]);
  expect(button(copy.byLoadedMonth)).toBeTruthy();
  await settle();
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['分享·九月', '分享·八月']);
  expect(http.requests).toHaveLength(1);
});

it('[AC-F1-12b-LEDGER#27] 浏览器不支持触底检测时，「全部」也用【加载更早的流水】，点一次取一页', async () => {
  const first = self('第一页', '+¥1.01', 101);
  const second = self('第二页', '+¥1.02', 102);
  const http = ledgerServer((_url, n) => (n === 1 ? page([first], 'c1') : page([second], 'c2')));
  mount(http.api);
  // mount 装了假的 IntersectionObserver；第一页还没取到，这时拿掉等于浏览器不支持。
  vi.stubGlobal('IntersectionObserver', undefined);
  await visible(first);
  expect(selected()).toEqual(['全部']);
  expect(http.requests).toHaveLength(1);
  await press(button(copy.loadEarlier));
  await visible(second);
  await settle();
  expect(http.requests).toHaveLength(2);
  expectQuery(http.requests[1]!, 'c1');
  expect(button(copy.loadEarlier)).toBeTruthy();
});

it('[AC-F1-12b-LEDGER#28] 首屏骨架读屏读「加载中」，取到流水后不再读', async () => {
  const pending = Promise.withResolvers<Response>();
  const mine = self('自购', '+¥1.01', 101);
  const http = ledgerServer(() => pending.promise);
  const view = mount(http.api);
  await waitFor(() => expect(http.requests).toHaveLength(1));
  expect(view.container.querySelector(LOADING)).not.toBeNull();
  expect(squash(spoken(document.body))).toContain(state.loading);
  await act(async () => {
    pending.resolve(page([mine]));
  });
  await visible(mine);
  expect(squash(spoken(document.body))).not.toContain(state.loading);
});

it('[AC-F1-12b-LEDGER#29] 翻页骨架读屏读「加载中」，取到后不再读', async () => {
  const pending = Promise.withResolvers<Response>();
  const first = self('第一页', '+¥1.01', 101);
  const second = self('第二页', '+¥1.02', 102);
  const http = ledgerServer((_url, n) => (n === 1 ? page([first], 'c1') : pending.promise));
  const view = mount(http.api);
  await visible(first);
  expect(squash(spoken(document.body))).not.toContain(state.loading);
  reachBottom(figure(first.text));
  await waitFor(() => expect(http.requests).toHaveLength(2));
  await waitFor(() => expect(view.container.querySelector(LOADING)).not.toBeNull());
  expect(squash(spoken(document.body))).toContain(state.loading);
  await act(async () => {
    pending.resolve(page([second]));
  });
  await visible(second);
  expect(squash(spoken(document.body))).not.toContain(state.loading);
});
