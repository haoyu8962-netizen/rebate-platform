// @vitest-environment jsdom
// F1-12b · 余额流水第 4 批：类型筛选的归类、单选与隐私，跳转失败提示和空态按钮。
// 依据 design/specs/app-ledger.md 第 2 节归类表与「一行归两类」「隐私」「读屏」、第 6 节「归类」「隐私」；
// 08 BR-FUND-15 / 16（类型、红冲沿用原类型）、BR-TEXT-19（名称、不可点、只到日）、BR-TEXT-11（纯日期不写「今天」）、BR-INV-17。
// 真实页面 + 真实 app API，只有原生桥与 HTTP 是假的（复用 ../h5-ledger 的夹具与挂载）。
// 已由 ../h5-ledger 覆盖、这里不重复：各类型的名称与正负号（LIST#4/#7/#8/#9）、「全部」不出现 ACCOUNT_CLOSED（LIST#5）。
import { act, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  emptyTitle,
  inviteHint,
  inviteName,
  ledgerNames,
  ledgerServer,
  list,
  orderId,
  paid,
  referralHint,
  reply,
} from '../h5-ledger/ledger-fixtures.ts';
import { LOADING, entry, mount, pullDown } from '../h5-ledger/ledger-helpers.ts';
import {
  BALANCE_TEXT,
  FILTERS,
  announced,
  button,
  choose,
  chip,
  copy,
  entriesOf,
  figure,
  filterGroup,
  goHome,
  item,
  money,
  press,
  refuseNavigation,
  row,
  selected,
  shown,
  squash,
  state,
  type FilterName,
  type Row,
} from './ledger-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

const noLink = { link_type: null, link_id: null } as const;

it('[AC-F1-12b-LEDGER#1] 每种流水类型只出现在归类表写的那几类里，红冲跟原类型走，来源不明的扣回与补差不归自购、分享、邀请', async () => {
  const rows: Row[] = [
    row('自购入账', '+¥1.01', { amount_fen: 101 }),
    row('自购红冲', '-¥2.01', { amount_fen: -201 }),
    row('分享入账', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 }),
    row('分享红冲', '-¥2.02', { ledger_type: 'SHARE_CREDIT', amount_fen: -202 }),
    row('直推', '+¥1.03', {
      ledger_type: 'REFERRAL_CREDIT',
      sub_type: 'DIRECT',
      masked: true,
      amount_fen: 103,
    }),
    row('间推', '+¥1.04', {
      ledger_type: 'REFERRAL_CREDIT',
      sub_type: 'INDIRECT',
      masked: true,
      amount_fen: 104,
    }),
    row('邀请奖励', '+¥1.05', {
      ledger_type: 'REWARD',
      sub_type: 'invite',
      amount_fen: 105,
      ...noLink,
    }),
    row('新人奖励', '+¥1.06', {
      ledger_type: 'REWARD',
      sub_type: 'newbie',
      amount_fen: 106,
      ...noLink,
    }),
    row('签到奖励', '+¥1.07', {
      ledger_type: 'REWARD',
      sub_type: 'checkin',
      amount_fen: 107,
      ...noLink,
    }),
    row('扣回', '-¥1.08', { ledger_type: 'CLAWBACK', sub_type: 'FULL', amount_fen: -108 }),
    row('补差', '+¥1.09', {
      ledger_type: 'SETTLE_ADJUST',
      sub_type: 'SETTLE_DIFF',
      amount_fen: 109,
    }),
    row('调账', '+¥1.11', {
      ledger_type: 'ADMIN_ADJUST',
      sub_type: 'OTHER',
      amount_fen: 111,
      ...noLink,
    }),
    row('核销', '+¥1.12', { ledger_type: 'BAD_DEBT_WRITEOFF', amount_fen: 112, ...noLink }),
    row('提现冻结', '-¥1.13', { ledger_type: 'WITHDRAW_FREEZE', amount_fen: -113, ...noLink }),
    row('提现退回', '+¥1.14', { ledger_type: 'WITHDRAW_RETURN', amount_fen: 114, ...noLink }),
    row('手续费', '-¥1.15', { ledger_type: 'WITHDRAW_FEE', amount_fen: -115, ...noLink }),
    row('个税', '-¥1.16', { ledger_type: 'TAX_WITHHOLD', amount_fen: -116, ...noLink }),
    { label: '提现到账', text: '¥98.76', entry: paid },
  ];
  const expected: Record<FilterName, string[]> = {
    全部: rows.map((one) => one.label),
    自购: ['自购入账', '自购红冲'],
    分享: ['分享入账', '分享红冲'],
    邀请: ['直推', '间推', '邀请奖励'],
    扣回与调整: ['扣回', '补差', '调账', '核销'],
    提现: ['提现冻结', '提现退回', '手续费', '个税', '提现到账'],
  };
  mount(ledgerServer(() => reply(list(entriesOf(rows)))).api);
  await screen.findByText(inviteHint, { exact: false });
  for (const name of FILTERS) {
    await choose(name);
    expect(shown(rows), `「${name}」`).toEqual(expected[name]);
  }
});

it('[AC-F1-12b-LEDGER#2] masked=true 的扣回、补差、调整在「邀请」和「扣回与调整」里都有，在「全部」里只出现一次', async () => {
  const both: Row[] = [
    row('扣回', '-¥3.01', { ledger_type: 'CLAWBACK', masked: true, amount_fen: -301 }),
    row('补差', '-¥3.02', {
      ledger_type: 'SETTLE_ADJUST',
      sub_type: 'SETTLE_DIFF',
      masked: true,
      amount_fen: -302,
    }),
    row('调整', '+¥3.03', {
      ledger_type: 'ADMIN_ADJUST',
      sub_type: 'RESTORE',
      masked: true,
      amount_fen: 303,
    }),
  ];
  const own = row('自购', '+¥1.01', { amount_fen: 101 });
  const rows = [own, ...both];
  mount(ledgerServer(() => reply(list(entriesOf(rows)))).api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  expect(selected()).toEqual(['全部']);
  expect(shown(rows)).toEqual(['自购', '扣回', '补差', '调整']);
  await choose('邀请');
  expect(shown(rows)).toEqual(['扣回', '补差', '调整']);
  await choose('扣回与调整');
  expect(shown(rows)).toEqual(['扣回', '补差', '调整']);
});

it('[AC-F1-12b-LEDGER#3] 注销放弃余额 ACCOUNT_CLOSED 在哪一类里都不出现，「扣回与调整」只有它时按没有结果显示', async () => {
  const closed = row('注销放弃余额', '-¥98.71', {
    ledger_type: 'ADMIN_ADJUST',
    sub_type: 'ACCOUNT_CLOSED',
    amount_fen: -9871,
    ...noLink,
  });
  const own = row('自购', '+¥1.01', { amount_fen: 101 });
  mount(ledgerServer(() => reply(list(entriesOf([own, closed])))).api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  for (const name of FILTERS) {
    await choose(name);
    expect(shown([own]), `「${name}」`).toEqual(name === '全部' || name === '自购' ? ['自购'] : []);
    expect(shown([closed]), `「${name}」`).toEqual([]);
    // 08 BR-TEXT-19 原因码表里它的名称，也不得出现。
    expect(document.body.textContent).not.toContain('注销放弃余额');
  }
  await choose('扣回与调整');
  expect(screen.getByText(copy.noMatch)).toBeTruthy();
});

it('[AC-F1-12b-LEDGER#4] 筛选是单选，默认「全部」，再点已选中的不取消；标签只写名称，页面不出现条数与合计', async () => {
  const rows = [
    row('自购', '+¥1.01', { amount_fen: 101 }),
    row('分享一', '+¥1.02', { ledger_type: 'SHARE_CREDIT', amount_fen: 102 }),
    row('分享二', '+¥2.03', { ledger_type: 'SHARE_CREDIT', amount_fen: 203 }),
  ];
  mount(ledgerServer(() => reply(list(entriesOf(rows)))).api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  // 六个标签按归类表的顺序，名称之外没有别的字（条数会露在这里）。
  expect(squash(filterGroup().textContent)).toBe(FILTERS.join(''));
  expect(selected()).toEqual(['全部']);
  await choose('分享');
  await press(chip('分享'));
  expect(selected()).toEqual(['分享']);
  expect(shown(rows)).toEqual(['分享一', '分享二']);
  // 页面上的金额只有这两行自己的金额和变动后余额，没有另算的合计。
  expect(money(document.body).sort()).toEqual(
    ['+¥1.02', BALANCE_TEXT, '+¥2.03', BALANCE_TEXT].sort(),
  );
  expect(squash(document.body.textContent)).not.toMatch(/合计|总计|共计|小计|共\d+|\d+[条笔]/);
});

it('[AC-F1-12b-LEDGER#5] 「邀请」里的行只有名称、说明、金额、日期和余额，和「全部」里一样、不可点，当天也写月-日，没有订单号、好友与层级', async () => {
  // 固定的「今天」是 2026-10-22（../h5-ledger/ledger-helpers.ts）；link 故意带着，页面不得用、不得露出。
  const today = '2026-10-22';
  const referral = {
    masked: true,
    accounting_date: today,
    link_type: 'order',
    link_id: orderId,
  } as const;
  const cases = [
    {
      name: ledgerNames.REFERRAL_CREDIT,
      hint: referralHint,
      row: row('直推', '+¥1.03', {
        ...referral,
        ledger_type: 'REFERRAL_CREDIT',
        sub_type: 'DIRECT',
        amount_fen: 103,
      }),
    },
    {
      name: ledgerNames.INDIRECT,
      hint: referralHint,
      row: row('间推', '+¥1.04', {
        ...referral,
        ledger_type: 'REFERRAL_CREDIT',
        sub_type: 'INDIRECT',
        amount_fen: 104,
      }),
    },
    {
      name: ledgerNames.CLAWBACK,
      hint: referralHint,
      row: row('扣回', '-¥3.01', {
        ...referral,
        ledger_type: 'CLAWBACK',
        sub_type: 'FULL',
        amount_fen: -301,
      }),
    },
    {
      name: ledgerNames.SETTLE_ADJUST,
      hint: referralHint,
      row: row('补差', '-¥3.02', {
        ...referral,
        ledger_type: 'SETTLE_ADJUST',
        sub_type: 'PRICE_COMPARE',
        amount_fen: -302,
      }),
    },
    {
      name: inviteName,
      hint: inviteHint,
      row: row('邀请奖励', '+¥1.05', {
        ledger_type: 'REWARD',
        sub_type: 'invite',
        accounting_date: today,
        amount_fen: 105,
        ...noLink,
      }),
    },
  ];
  const rows = cases.map((one) => one.row);
  mount(ledgerServer(() => reply(list(entriesOf(rows)))).api);
  await screen.findByText(inviteHint, { exact: false });
  const inAll = cases.map((one) => item(one.name).textContent);
  await choose('邀请');
  expect(shown(rows)).toEqual(['直推', '间推', '扣回', '补差', '邀请奖励']);
  expect(cases.map((one) => item(one.name).textContent)).toEqual(inAll);
  for (const one of cases) {
    const line = item(one.name);
    // 去掉允许出现的五样以后什么都不剩：多一个订单号、昵称、「今天」或时分都会留下来。
    let rest = squash(line.textContent);
    for (const part of [one.name, one.hint, one.row.text, `余额${BALANCE_TEXT}`, '10-22']) {
      expect(rest, `${one.row.label}：${part}`).toContain(part);
      rest = rest.replace(part, '');
    }
    expect(rest.replace(/[·｜|]/g, ''), one.row.label).toBe('');
    expect(line.querySelector('a, button, [role="button"], [role="link"]')).toBeNull();
  }
  // 读屏名、标题这类不在正文里的文字也不得露出层级、订单与好友信息。
  const labels = Array.from(document.body.querySelectorAll('*')).flatMap((element) =>
    ['aria-label', 'aria-description', 'title', 'alt'].map((name) => element.getAttribute(name)),
  );
  expect(`${labels.join(' ')} ${document.body.textContent ?? ''}`).not.toMatch(
    new RegExp(`直推|间推|二级|层级|下级|上级|昵称|订单号|尾号|DIRECT|INDIRECT|${orderId}`),
  );
});

it('[AC-F1-12b-LEDGER#7] 点了流水却没有打开详情：显示并播报跳转失败，切换筛选后消失', async () => {
  const own = row('自购', '+¥1.01', { amount_fen: 101 });
  const http = ledgerServer(() => reply(list([own.entry])));
  refuseNavigation();
  mount(http.api);
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  expect(screen.queryByText(copy.detailFailed)).toBeNull();
  await press(entry(/\+\s*¥\s*1\.01/));
  await screen.findByText(copy.detailFailed);
  expect(announced(copy.detailFailed)).toBe(true);
  await choose('自购');
  expect(figure(own.text)).toBeTruthy();
  expect(screen.queryByText(copy.detailFailed)).toBeNull();
});

it('[AC-F1-12b-LEDGER#24] 空态点【去首页逛逛】没有打开：显示并播报打开首页失败，按钮还在', async () => {
  const http = ledgerServer(() => reply(list([])));
  refuseNavigation();
  mount(http.api);
  await screen.findByText(emptyTitle);
  expect(screen.queryByText(copy.homeFailed)).toBeNull();
  await press(button(goHome));
  await screen.findByText(copy.homeFailed);
  expect(announced(copy.homeFailed)).toBe(true);
  expect(button(goHome)).toBeTruthy();
});

it('[AC-F1-12b-LEDGER#26] 类型筛选在骨架、整页失败和空态时不出现，取到第一页流水后出现', async () => {
  const first = Promise.withResolvers<Response>();
  const own = row('自购', '+¥1.01', { amount_fen: 101 });
  const http = ledgerServer((_url, n) => {
    if (n === 1) return first.promise;
    return n === 2 ? reply(list([own.entry])) : reply(list([]));
  });
  const view = mount(http.api);
  await waitFor(() => expect(http.requests).toHaveLength(1));
  expect(view.container.querySelector(LOADING)).not.toBeNull();
  expect(screen.queryByLabelText(copy.filterGroup), '骨架').toBeNull();
  await act(async () => {
    first.resolve(reply(null, 50001, 500));
  });
  await screen.findByRole('alert');
  expect(screen.queryByLabelText(copy.filterGroup), '整页失败').toBeNull();
  await press(button(state.retry));
  await screen.findByText(ledgerNames.REBATE_CREDIT);
  expect(screen.queryByLabelText(copy.filterGroup), '有流水').not.toBeNull();
  pullDown(figure(own.text));
  await screen.findByText(emptyTitle);
  expect(screen.queryByLabelText(copy.filterGroup), '空态').toBeNull();
});
