// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  click,
  fillDay,
  main,
  nextPageNear,
  settled,
  textbox,
} from '../../admin-fund-ledger/helpers.ts';
import { choose } from '../../admin-settle-bills/helpers.ts';
import { fill } from '../../admin-settle-bills-write/helpers.ts';
import { ENTRY, LIST, TODAY, created, many, service, success, type Service } from './fixtures.ts';
import { button, checkWrite, enter, form, open, refreshed, submit } from './flows.ts';

it.each([
  [1, '0.07', 7, '¥0.07'],
  [2, '1.13', 113, '¥1.13'],
  [3, '19.99', 1999, '¥19.99'],
  [4, '1234.56', 123456, '¥1,234.56'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 录入 %s 元按 %i 整数分提交，默认企业支付宝，不传空备注、录入人和方式',
  { timeout: 60_000 },
  async (_, amount, fen, display) => {
    const api = service([]);
    await enter(api);
    const root = await open('录入');
    await form(root, amount);
    await settled(api.server);
    expect(root.textContent).toContain('录入后立即入账，不能修改；录错只能整笔红冲后重新录入。');
    expect(root.textContent).toContain(
      '将录入 京东 2026-10-07 的回款 ' + display + '，记入企业支付宝。',
    );
    const body = { ...ENTRY, amount_fen: fen };
    api.server.once('POST', LIST, () => {
      api.state.rows = [created(body)];
      return success(created(body));
    });
    expect(api.writes()).toEqual([]);
    await submit(root, '录入');
    await refreshed(api);
    checkWrite(api, '录入', body);
    expect(main().textContent).toContain('已录入联盟回款 ' + display);
    expect(within(main()).queryAllByRole('cell', { name: display })).toHaveLength(1);
  },
);

it(
  '[AC-F1-10m-RCPT#5] 改选企业对公银行账户时提交 CASH_BANK，恰好 500 字的备注随回款提交',
  { timeout: 60_000 },
  async () => {
    const api = service([]);
    await enter(api);
    const root = await open('录入');
    await form(root);
    const bank = within(root).queryAllByRole('radio', { name: '企业对公银行账户' });
    if (bank.length > 0) await click(bank[0]!);
    else await choose(root, /到账账户/, /企业对公银行账户/);
    const note = '单'.repeat(500);
    await fill(textbox(root, /备注/), note);
    await settled(api.server);
    const body = { ...ENTRY, cash_account: 'CASH_BANK', note } as const;
    const summary = '将录入 京东 2026-10-07 的回款 ¥1.13，记入企业对公银行账户。';
    expect(root.textContent).toContain(summary);
    api.server.once('POST', LIST, () => success(created(body)));
    await submit(root, '录入');
    checkWrite(api, '录入', body);
  },
);

it(
  '[AC-F1-10m-RCPT#6] UTC 仍为 6 日，北京已过零点，7 日原样提交，全空白备注省略',
  { timeout: 60_000 },
  async () => {
    const api = service([]);
    await enter(api, '2026-10-06T16:00:00Z');
    const root = await open('录入');
    await form(root, '1.13', '2026-10-07');
    await fill(textbox(root, /备注/), '  　 ');
    await settled(api.server);
    api.server.once('POST', LIST, () => success(created(ENTRY)));
    await submit(root, '录入');
    checkWrite(api, '录入');
  },
);

async function invalid(api: Service, root: HTMLElement, message: string): Promise<void> {
  await settled(api.server);
  await click(button(root, '确认录入'));
  await waitFor(() => expect(root.textContent).toContain(message));
  await settled(api.server);
  expect(api.writes()).toEqual([]);
}

const BAD_AMOUNT = '请输入大于 0 的数，最多两位小数，不带逗号';

it.each([
  [7, '0', BAD_AMOUNT],
  [8, '-1.13', BAD_AMOUNT],
  [9, '0.071', BAD_AMOUNT],
  [10, '1,234.56', BAD_AMOUNT],
  [11, '+1.13', BAD_AMOUNT],
  [12, '', '请输入回款金额'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 金额为「%s」时提示修改且不提交',
  { timeout: 60_000 },
  async (_, amount, message) => {
    const api = service([]);
    await enter(api);
    const root = await open('录入');
    await form(root, amount);
    await invalid(api, root, message);
  },
);

it.each([
  [13, '2026-10-07', '回款日期不能晚于今天'],
  [14, '2026-02-30', '请选择正确的回款日期'],
  [15, '', '请选择回款日期'],
] as const)(
  '[AC-F1-10m-RCPT#%i] 北京 6 日 23:59:59 输入「%s」时提示日期错误且不提交',
  { timeout: 60_000 },
  async (_, day, message) => {
    const api = service([]);
    await enter(api, '2026-10-06T15:59:59Z');
    const root = await open('录入');
    await choose(root, /平台/, /京东/);
    await fill(textbox(root, /回款日期/), day);
    await fill(textbox(root, /回款金额/), '1.13');
    await invalid(api, root, message);
  },
);

it('[AC-F1-10m-RCPT#16] 未选平台时不提前查重、不提交', { timeout: 60_000 }, async () => {
  const api = service([]);
  await enter(api);
  const before = api.reads().length;
  const root = await open('录入');
  expect(root.textContent).toContain('选择平台后列出近 30 天已录入的回款，供核对是否重复。');
  await fillDay(textbox(root, /回款日期/), TODAY);
  await fill(textbox(root, /回款金额/), '1.13');
  await invalid(api, root, '请选择平台');
  expect(api.reads()).toHaveLength(before);
});

it('[AC-F1-10m-RCPT#17] 备注超过 500 字时不提交', { timeout: 60_000 }, async () => {
  const api = service([]);
  await enter(api);
  const root = await open('录入');
  await form(root);
  await fill(textbox(root, /备注/), '单'.repeat(501));
  await invalid(api, root, '备注最多 500 字');
});

it('[AC-F1-10m-RCPT#18] 在第二页录入成功后从第一页重读列表', { timeout: 60_000 }, async () => {
  const api = service(many(201, 'taobao'));
  await enter(api);
  await nextPageNear(button(main(), '录入联盟回款'));
  await settled(api.server);
  expect(api.reads().at(-1)?.query.page).toBe('2');
  const root = await open('录入');
  await form(root);
  await settled(api.server);
  api.server.once('POST', LIST, () => {
    api.state.rows.unshift(created(ENTRY));
    return success(created(ENTRY));
  });
  await submit(root, '录入');
  await refreshed(api);
  checkWrite(api, '录入');
  const last = api.reads().at(-1)!.query;
  expect(last.page ?? '1').toBe('1');
  expect(last).not.toHaveProperty('platform');
  expect(within(main()).queryAllByRole('cell', { name: '¥1.13' })).toHaveLength(1);
});
