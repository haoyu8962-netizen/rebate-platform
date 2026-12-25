// @vitest-environment jsdom
// F1-12b · 余额流水第 4 批：金额取不到与行内【重试】。
// 依据 design/specs/app-ledger.md 第 1 节「金额取不到」、第 2 节「缺金额与行内重试」与「缺金额的【重试】」、第 6 节「缺金额」；
// 08 BR-TEXT-10 细则「金额缺失」（null 或没有该字段写「—」，0 不算缺失，不推算；读屏读 state.value_missing.a11y）。
// 契约里这些金额必有，用例故意去掉或置 null，看页面怎么显示。
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  ledgerNames,
  ledgerServer,
  list,
  orderId,
  paid,
  posting,
  reply,
  type LedgerEntry,
} from '../h5-ledger/ledger-fixtures.ts';
import { entry, expectQuery, mount, pullDown, reachBottom } from '../h5-ledger/ledger-helpers.ts';
import { settle } from '../h5-ledger-refresh/refresh-helpers.ts';
import {
  DASH,
  button,
  choose,
  copy,
  figure,
  isDisabled,
  item,
  money,
  press,
  row,
  shown,
  spoken,
  squash,
  state,
  without,
} from './ledger-b4-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

// 页面渲染时抛出、没有接住的错误，React 19 会报到 window。记下来在用例里断言「没有崩溃」，不让它变成用例之外
// 的错误（先红门禁不认；写法照 admin-error-boundary/boundary.test.ts）。
const crashes: unknown[] = [];
function recordCrash(event: ErrorEvent): void {
  event.preventDefault();
  crashes.push(event.error);
}

beforeEach(() => {
  crashes.length = 0;
  window.addEventListener('error', recordCrash);
});

afterEach(() => {
  window.removeEventListener('error', recordCrash);
  expect(crashes.map(String), '缺金额时页面没有崩溃').toEqual([]);
});

/** 自己的金额一个都没有的流水：变动金额和变动后余额都缺。 */
const gone = (overrides: Parameters<typeof posting>[0] = {}): LedgerEntry =>
  without(posting(overrides), 'amount_fen', 'balance_after_fen');
const dashes = (line: HTMLElement) => (line.textContent ?? '').split(DASH).length - 1;
const retryIn = (line: HTMLElement, name: string = state.retry) =>
  within(line).getByRole('button', { name });

it('[AC-F1-12b-LEDGER#19] 一行里缺哪个金额哪个写「—」、读屏读暂时取不到，其余照常，不补 0、不推算、不出【重试】', async () => {
  mount(
    ledgerServer(() =>
      reply(
        list([
          without(posting({ balance_after_fen: 1234 }), 'amount_fen'),
          {
            ...posting({ ledger_type: 'SHARE_CREDIT', amount_fen: 102 }),
            balance_after_fen: null,
          } as unknown as LedgerEntry,
          without(paid, 'amount_fen', 'tax_fen'),
        ]),
      ),
    ).api,
  );
  await screen.findByText(ledgerNames.WITHDRAW_PAID);
  // 自购：变动金额缺，余额还在。
  const self = item(ledgerNames.REBATE_CREDIT);
  expect(money(self)).toEqual(['¥12.34']);
  expect(dashes(self)).toBe(1);
  // 分享：余额缺（null），变动金额还在。
  const share = item(ledgerNames.SHARE_CREDIT);
  expect(money(share)).toEqual(['+¥1.02']);
  expect(dashes(share)).toBe(1);
  expect(squash(spoken(share))).toContain(`余额${state.missingA11y}`);
  // 提现到账：到账额和代扣个税缺，手续费还在。
  const withdrawn = item(ledgerNames.WITHDRAW_PAID);
  expect(money(withdrawn)).toEqual(['¥0.23']);
  expect(dashes(withdrawn)).toBe(2);
  expect(squash(spoken(withdrawn))).toContain(`${ledgerNames.TAX_WITHHOLD}${state.missingA11y}`);
  for (const line of [self, share, withdrawn]) {
    expect(spoken(line)).toContain(state.missingA11y);
    expect(spoken(line), '读屏不读「—」').not.toContain(DASH);
    expect(within(line).queryByRole('button', { name: state.retry })).toBeNull();
  }
});

it('[AC-F1-12b-LEDGER#20] 一行自己的金额全缺才在这一行出加载失败和【重试】，名称和日期照常；金额是 0 照常显示 ¥0', async () => {
  mount(
    ledgerServer(() =>
      reply(
        list([
          posting({ amount_fen: 0, balance_after_fen: 0 }),
          gone({ ledger_type: 'SHARE_CREDIT', accounting_date: '2026-10-09' }),
          // 提现到账本来就没有变动后余额：到账额、代扣个税、手续费三样都缺才算全缺。
          without(paid, 'amount_fen', 'tax_fen', 'fee_fen'),
        ]),
      ),
    ).api,
  );
  await screen.findByText(ledgerNames.WITHDRAW_PAID);
  const zero = item(ledgerNames.REBATE_CREDIT);
  expect(money(zero)).toEqual(['¥0', '¥0']);
  expect(dashes(zero)).toBe(0);
  expect(screen.getAllByRole('button', { name: state.retry })).toHaveLength(2);
  for (const [name, date] of [
    [ledgerNames.SHARE_CREDIT, '10-09'],
    [ledgerNames.WITHDRAW_PAID, '09-28'],
  ] as const) {
    const line = item(name);
    expect(retryIn(line)).toBeTruthy();
    expect(within(line).getByText(state.failedTitle)).toBeTruthy();
    expect(line.textContent).toContain(date);
    expect(money(line)).toEqual([]);
  }
});

it('[AC-F1-12b-LEDGER#21] 点行内【重试】只按这一页原来的游标重取这一页，成功后换上新的这一页，别的页不动', async () => {
  const first = row('第一页自购', '+¥1.01', { amount_fen: 101 });
  const same = row('同页冻结', '-¥1.11', { ledger_type: 'WITHDRAW_FREEZE', amount_fen: -111 });
  const fixed = row('补回的分享', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return reply(list([first.entry], 'c1'));
    if (n === 2) return reply(list([gone({ ledger_type: 'SHARE_CREDIT' }), same.entry], 'c2'));
    return reply(list([fixed.entry, same.entry], 'c2'));
  });
  mount(http.api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  reachBottom(figure(first.text));
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  await settle();
  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(shown([fixed])).toEqual(['补回的分享']));
  await settle();
  expect(http.requests).toHaveLength(3);
  expectQuery(http.requests[2]!, 'c1');
  expect(shown([first, fixed, same])).toEqual(['第一页自购', '补回的分享', '同页冻结']);
  expect(screen.queryByText(state.failedTitle)).toBeNull();
  expect(screen.queryByRole('button', { name: state.retry })).toBeNull();
});

it('[AC-F1-12b-LEDGER#22] 行内重取期间：同页全缺行的按钮写加载中并禁用，别页的【重试】和【加载更早的流水】只禁用，不会同时发别的请求', async () => {
  const pending = Promise.withResolvers<Response>();
  const share = (accounting_date: string, amount_fen: number) =>
    posting({ ledger_type: 'SHARE_CREDIT', accounting_date, amount_fen });
  const missing = (accounting_date: string) =>
    gone({ ledger_type: 'SHARE_CREDIT', accounting_date });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return reply(list([missing('2026-10-12')], 'c1'));
    if (n === 2) return reply(list([missing('2026-09-30'), missing('2026-09-29')], 'c2'));
    return pending.promise;
  });
  mount(http.api);
  await screen.findByText(/10-12/);
  await choose('分享');
  await press(button(copy.loadEarlier));
  await screen.findByText(/09-30/);
  await settle();
  await waitFor(() => expect(isDisabled(retryIn(item('09-30')))).toBe(false));

  await press(retryIn(item('09-30')));
  await waitFor(() => expect(http.requests).toHaveLength(3));
  await settle();
  expect(isDisabled(retryIn(item('09-30'), state.loading))).toBe(true);
  expect(isDisabled(retryIn(item('09-29'), state.loading))).toBe(true);
  expect(isDisabled(retryIn(item('10-12')))).toBe(true);
  expect(isDisabled(button(copy.loadEarlier))).toBe(true);
  await press(retryIn(item('10-12')));
  await press(button(copy.loadEarlier));
  await settle();
  expect(http.requests).toHaveLength(3);

  await act(async () => {
    pending.resolve(reply(list([share('2026-09-30', 102), share('2026-09-29', 103)], 'c2')));
  });
  await waitFor(() => expect(money(item('09-30'))).toContain('+¥1.02'));
  await waitFor(() => expect(isDisabled(retryIn(item('10-12')))).toBe(false));
  expect(isDisabled(button(copy.loadEarlier))).toBe(false);
});

it('[AC-F1-12b-LEDGER#23] 行内【重试】又失败：只播报点过的那一行，焦点回到那一行，可以再点，别的行不动', async () => {
  const fixed = row('补回的分享', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 });
  const same = row('同页冻结', '-¥1.11', { ledger_type: 'WITHDRAW_FREEZE', amount_fen: -111 });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return reply(list([gone({ ledger_type: 'SHARE_CREDIT' }), gone(), same.entry]));
    if (n === 2) return reply(null, 50001, 500);
    return reply(list([fixed.entry, gone(), same.entry]));
  });
  mount(http.api);
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  expect(screen.queryByRole('alert'), '没点过就不播报').toBeNull();
  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(http.requests).toHaveLength(2));
  expectQuery(http.requests[1]!);
  const alert = await screen.findByRole('alert');
  await settle();
  const line = item(ledgerNames.SHARE_CREDIT);
  expect(line.contains(alert)).toBe(true);
  expect(alert.textContent).toContain(state.failedTitle);
  await waitFor(() => expect(line.contains(document.activeElement)).toBe(true));
  expect(isDisabled(retryIn(item(ledgerNames.REBATE_CREDIT)))).toBe(false);
  expect(shown([same])).toEqual(['同页冻结']);

  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(shown([fixed])).toEqual(['补回的分享']));
  expect(http.requests).toHaveLength(3);
});

it('[AC-F1-12b-LEDGER#30] 行内【重试】成功后焦点回到点过的那一行，同页仍全缺的行不播报', async () => {
  const fixed = row('补回的分享', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 });
  const http = ledgerServer((_url, n) =>
    reply(list([n === 1 ? gone({ ledger_type: 'SHARE_CREDIT' }) : fixed.entry, gone()])),
  );
  mount(http.api);
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(shown([fixed])).toEqual(['补回的分享']));
  await waitFor(() =>
    expect(item(ledgerNames.SHARE_CREDIT).contains(document.activeElement)).toBe(true),
  );
  await settle();
  expect(retryIn(item(ledgerNames.REBATE_CREDIT))).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-F1-12b-LEDGER#31] 行内重取后这一页的下一页游标变了：后面已加载的页去掉，再往下加载用新游标，不漏行也不重复', async () => {
  const fixed = row('补回的分享', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 });
  const pushed = row('被挤到下一页', '+¥1.03', { amount_fen: 103 });
  const later = row('原第二页', '+¥1.04', { amount_fen: 104 });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return reply(list([gone({ ledger_type: 'SHARE_CREDIT' }), pushed.entry], 'c1'));
    if (n === 2) return reply(list([later.entry]));
    if (n === 3) return reply(list([fixed.entry], 'c9'));
    return reply(list([pushed.entry, later.entry]));
  });
  mount(http.api);
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  reachBottom(figure(pushed.text));
  await waitFor(() => expect(shown([later])).toEqual(['原第二页']));
  await settle();
  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(shown([fixed])).toEqual(['补回的分享']));
  await settle();
  expect(http.requests).toHaveLength(3);
  expect(shown([fixed, pushed, later])).toEqual(['补回的分享']);

  reachBottom(figure(fixed.text));
  await waitFor(() => expect(http.requests).toHaveLength(4));
  expectQuery(http.requests[3]!, 'c9');
  await waitFor(() =>
    expect(shown([fixed, pushed, later])).toEqual(['补回的分享', '被挤到下一页', '原第二页']),
  );
});

it('[AC-F1-12b-LEDGER#32] 行内重取期间下拉刷新：等重取结束后只刷新一次', async () => {
  const pending = Promise.withResolvers<Response>();
  const first = row('第一页自购', '+¥1.01', { amount_fen: 101 });
  const fixed = row('补回的分享', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 });
  const fresh = row('刷新后', '+¥2.01', { amount_fen: 201 });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return reply(list([first.entry], 'c1'));
    if (n === 2) return reply(list([gone({ ledger_type: 'SHARE_CREDIT' })]));
    if (n === 3) return pending.promise;
    return reply(list([fresh.entry]));
  });
  mount(http.api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  reachBottom(figure(first.text));
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  await settle();
  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(http.requests).toHaveLength(3));
  expectQuery(http.requests[2]!, 'c1');
  pullDown(figure(first.text));
  pullDown(figure(first.text));
  await settle();
  expect(http.requests, '重取没结束时不发刷新').toHaveLength(3);

  await act(async () => {
    pending.resolve(reply(list([fixed.entry])));
  });
  await waitFor(() => expect(shown([first, fixed, fresh])).toEqual(['刷新后']));
  await settle();
  expect(http.requests).toHaveLength(4);
  expectQuery(http.requests[3]!);
});

it('[AC-F1-12b-LEDGER#33] 金额全缺但有关联订单的行照样能点进订单，和【重试】互不触发', async () => {
  const http = ledgerServer(() => reply(list([gone({ ledger_type: 'SHARE_CREDIT' })])));
  mount(http.api);
  await screen.findByText(ledgerNames.SHARE_CREDIT);
  await press(entry(new RegExp(ledgerNames.SHARE_CREDIT)));
  await settle();
  const opened = [{ route: 'OrderDetail', params: { order_id: orderId } }];
  expect(http.navigation().map((request) => request.params)).toEqual(opened);
  expect(http.requests, '点行不重取').toHaveLength(1);

  await press(retryIn(item(ledgerNames.SHARE_CREDIT)));
  await waitFor(() => expect(http.requests).toHaveLength(2));
  await settle();
  expect(
    http.navigation().map((request) => request.params),
    '点【重试】不跳转',
  ).toEqual(opened);
});
