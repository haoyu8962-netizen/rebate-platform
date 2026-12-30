// 「联盟回款」页签：权限显隐、录入的请求体与幂等键、结果未知后的同键同体重试、拒绝、红冲以重新读到的
// 金额为准。整页挂载，只替换网络。这几个写操作按契约不做二次验证，请求里不应出现动态码凭证。
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import { FundLedgerPage } from './FundLedgerPage.tsx';
import type { UnionReceipt } from './receipts.ts';
import {
  accessOf,
  button,
  buttons,
  choose,
  click,
  createServer,
  dialog,
  dialogClosed,
  dialogOpen,
  mount,
  networkDown,
  ok,
  openTab,
  pageOf,
  refused,
  stubMatchMedia,
  type,
  type TestServer,
} from './testkit.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

const t = fundLedgerTexts.receipts;
const w = fundLedgerTexts.write;
const SNAPSHOTS = '/admin/v1/asset-snapshots';
const RECEIPTS = '/admin/v1/union-receipts';
const NOW = Date.parse('2026-12-10T02:00:00Z');
const RECEIPT: UnionReceipt = {
  receipt_id: 'c0000000-0000-4000-8000-00000000a001',
  platform: 'jd',
  receipt_date: '2026-12-05',
  amount_fen: 123456,
  method: 'ADMIN_ENTRY',
  cash_account: 'CASH_ALIPAY',
  voucher_id: 'c0000000-0000-4000-8000-00000000b001',
  note: null,
  created_by: 'c0000000-0000-4000-8000-00000000c001',
  created_by_name: '测试财务',
  created_at: '2026-12-05T10:00:00+08:00',
  reversed_at: null,
  reversed_by: null,
  reversed_by_name: null,
  reversal_voucher_id: null,
};
const REVERSED: UnionReceipt = {
  ...RECEIPT,
  reversed_at: '2026-12-06T10:00:00+08:00',
  reversed_by_name: '测试主管',
};

beforeEach(stubMatchMedia);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

async function openReceipts(server: TestServer, ...points: string[]): Promise<void> {
  await mount(
    server,
    <FundLedgerPage access={accessOf('fund.view', ...points)} clock={{ now: () => NOW }} />,
  );
  await openTab(fundLedgerTexts.tabs.receipts);
  await waitFor(() => expect(server.reads(RECEIPTS)).toHaveLength(1));
}
const serverWith = (rows: readonly UnionReceipt[], writes: Parameters<typeof createServer>[1]) =>
  createServer({ [SNAPSHOTS]: ok(pageOf([])), [RECEIPTS]: ok(pageOf(rows)) }, writes);

/** Opens 【录入联盟回款】 and fills in 京东 2026-12-05 ¥1,234.56 (kept as typed). */
async function fillEntry(): Promise<HTMLElement> {
  await click(button(t.entry));
  const modal = await dialogOpen(t.create.title);
  await choose(modal, t.create.platform, '京东');
  await type(modal, t.create.date, '2026-12-05');
  await type(modal, t.create.amount, '1234.56');
  await waitFor(() => expect(button(t.create.submit, modal).disabled).toBe(false));
  return modal;
}

it('[F1-10m-FUND-UNIT#4] 只有 fund.view：能看回款，没有【录入联盟回款】和【红冲】；没打开页签时不读回款', async () => {
  const server = serverWith([RECEIPT], []);
  await mount(server, <FundLedgerPage access={accessOf('fund.view')} />);
  await waitFor(() => expect(server.reads(SNAPSHOTS)).toHaveLength(1));
  expect(server.reads(RECEIPTS)).toEqual([]);
  await openTab(fundLedgerTexts.tabs.receipts);
  await waitFor(() => expect(document.body.textContent).toContain('¥1,234.56'));
  expect(buttons(t.entry)).toEqual([]);
  expect(buttons(t.reverseOf(RECEIPT.receipt_id))).toEqual([]);
});

it('[F1-10m-FUND-UNIT#5] 录入：先列该平台近 30 天回款，疑似重复只提醒；请求体是整数分，带幂等键、不带动态码；成功后重读列表', async () => {
  const server = serverWith([RECEIPT], [ok({ receipt: RECEIPT })]);
  await openReceipts(server, 'fund.cash_entry');
  const modal = await fillEntry();
  expect(server.reads(RECEIPTS)[1]!.query).toMatchObject({
    platform: 'jd',
    date_from: '2026-11-11',
    date_to: '2026-12-10',
  });
  expect(modal.textContent).toContain(t.create.duplicate);
  expect(modal.textContent).toContain('¥1,234.56');
  await click(button(t.create.submit, modal));
  await dialogClosed(t.create.title);
  const [sent] = server.writes();
  expect(sent!.path).toBe(RECEIPTS);
  expect(JSON.parse(sent!.body!)).toEqual({
    platform: 'jd',
    receipt_date: '2026-12-05',
    amount_fen: 123456,
    cash_account: 'CASH_ALIPAY',
  });
  expect(sent!.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent!.stepUp).toBeNull();
  await waitFor(() => expect(server.reads(RECEIPTS)).toHaveLength(3));
});

it('[F1-10m-FUND-UNIT#6] 本地检查：晚于北京时间今天的日期、三位小数的金额不发请求；近 30 天回款没读到时不能提交', async () => {
  let readable = true;
  const server = createServer({
    [SNAPSHOTS]: ok(pageOf([])),
    [RECEIPTS]: (request) =>
      readable || request.query['platform'] === undefined
        ? ok(pageOf([]))(request)
        : refused(50001, 500)(request),
  });
  await openReceipts(server, 'fund.cash_entry');
  const modal = await fillEntry();
  await type(modal, t.create.date, '2026-12-11');
  await type(modal, t.create.amount, '1234.567');
  await click(button(t.create.submit, modal));
  expect(modal.textContent).toContain(t.create.dateLate);
  expect(modal.textContent).toContain(t.create.amountInvalid);
  readable = false;
  await choose(modal, t.create.platform, '淘宝');
  await waitFor(() => expect(buttons('重试', modal)).toHaveLength(1));
  expect(button(t.create.submit, modal).disabled).toBe(true);
  expect(server.writes()).toEqual([]);
});

it.each([
  { name: '网络中断', first: networkDown },
  { name: '5xx', first: refused(50001, 500) },
  { name: '40901 仍在处理', first: refused(40901, 409) },
])(
  '[F1-10m-FUND-UNIT#7] 录入收到$name：结果未知，内容锁定、不能关闭、不自动重发；【重试】同键同体',
  async ({ first }) => {
    const server = serverWith([], [first, ok({ receipt: RECEIPT })]);
    await openReceipts(server, 'fund.cash_entry');
    const modal = await fillEntry();
    await click(button(t.create.submit, modal));
    await waitFor(() => expect(modal.textContent).toContain(w.unknown));
    expect((within(modal).getByLabelText(t.create.amount) as HTMLInputElement).disabled).toBe(true);
    expect(buttons(t.create.submit, modal)).toEqual([]);
    expect(buttons(w.cancel, modal)).toEqual([]);
    expect(modal.querySelector('.ant-modal-close')).toBeNull();
    expect(server.writes()).toHaveLength(1);
    await click(button(w.retry, modal));
    await dialogClosed(t.create.title);
    const [sent, again] = server.writes();
    expect(again!.key).toBe(sent!.key);
    expect(again!.body).toBe(sent!.body);
  },
);

it('[F1-10m-FUND-UNIT#8] 结果未知后重试被 10403 挡下：说明原因，但仍算未知；【去列表核对】关闭并不带条件重读', async () => {
  const server = serverWith([], [networkDown, refused(10403, 403)]);
  await openReceipts(server, 'fund.cash_entry');
  const modal = await fillEntry();
  await click(button(t.create.submit, modal));
  await waitFor(() => expect(modal.textContent).toContain(w.unknown));
  await click(button(w.retry, modal));
  await waitFor(() => expect(modal.textContent).toContain(w.forbidden));
  expect(modal.textContent).toContain(w.unknown);
  const before = server.reads(RECEIPTS).length;
  await click(button(w.check, modal));
  await dialogClosed(t.create.title);
  await waitFor(() => expect(server.reads(RECEIPTS)).toHaveLength(before + 1));
  expect(server.reads(RECEIPTS).at(-1)!.query).toEqual({ page: '1', page_size: '20' });
  expect(document.body.textContent).toContain(w.checkNow);
  expect(server.writes()).toHaveLength(2);
});

it('[F1-10m-FUND-UNIT#9] 服务端拒绝（20001 到账账户）：写在字段下、对话框留着，改了可以再提交', async () => {
  const server = serverWith(
    [],
    [refused(20001, 422, { fields: ['cash_account'] }), ok({ receipt: RECEIPT })],
  );
  await openReceipts(server, 'fund.cash_entry');
  const modal = await fillEntry();
  await choose(modal, t.create.account, '企业对公银行账户');
  await click(button(t.create.submit, modal));
  await waitFor(() => expect(modal.textContent).toContain(t.create.accountRejected));
  expect(modal.textContent).not.toContain(w.unknown);
  await choose(modal, t.create.account, '企业支付宝');
  await click(button(t.create.submit, modal));
  await dialogClosed(t.create.title);
  expect(server.writes().map((item) => JSON.parse(item.body!).cash_account)).toEqual([
    'CASH_BANK',
    'CASH_ALIPAY',
  ]);
});

it('[F1-10m-FUND-UNIT#22] 已选好日期再手输不存在的日期：不按原来的日期提交，提示并清空；重新填好才发', async () => {
  const server = serverWith([], [ok({ receipt: RECEIPT })]);
  await openReceipts(server, 'fund.cash_entry');
  const modal = await fillEntry();
  await type(modal, t.create.date, '2026-02-30');
  await act(async () => {
    fireEvent.blur(within(modal).getByLabelText(t.create.date));
  });
  await click(button(t.create.submit, modal));
  expect(modal.textContent).toContain(t.create.dateInvalid);
  expect(within(modal).getByLabelText<HTMLInputElement>(t.create.date).value).toBe('');
  await click(button(t.create.submit, modal));
  expect(modal.textContent).toContain(t.create.dateRequired);
  expect(server.writes()).toEqual([]);
  await type(modal, t.create.date, '2026-12-05');
  await click(button(t.create.submit, modal));
  await dialogClosed(t.create.title);
  expect(server.writes().map((item) => JSON.parse(item.body!).receipt_date)).toEqual([
    '2026-12-05',
  ]);
});

it('[F1-10m-FUND-UNIT#10] 红冲：金额取打开后重新读到的那条，请求体只有去空白的原因；成功后重读列表', async () => {
  let amount = 123456;
  const server = createServer(
    {
      [SNAPSHOTS]: ok(pageOf([])),
      [RECEIPTS]: (request) => ok(pageOf([{ ...RECEIPT, amount_fen: amount }]))(request),
    },
    [ok({ receipt: REVERSED })],
  );
  await openReceipts(server, 'fund.cash_entry');
  await waitFor(() => expect(buttons(t.reverseOf(RECEIPT.receipt_id))).toHaveLength(1));
  amount = 654321;
  await click(button(t.reverseOf(RECEIPT.receipt_id)));
  const modal = await dialogOpen(t.reverse.title);
  await waitFor(() => expect(modal.textContent).toContain('¥6,543.21'));
  expect(modal.textContent).not.toContain('¥1,234.56');
  expect(server.reads(RECEIPTS)[1]!.query).toMatchObject({
    platform: 'jd',
    date_from: '2026-12-05',
    date_to: '2026-12-05',
  });
  await click(button(t.reverse.submit, modal));
  expect(modal.textContent).toContain(t.reverse.reasonRequired);
  expect(server.writes()).toEqual([]);
  await type(modal, t.reverse.reason, '  测试原因：重复录入 ');
  await click(button(t.reverse.submit, modal));
  await dialogClosed(t.reverse.title);
  const [sent] = server.writes();
  expect(sent!.path).toBe(`${RECEIPTS}/${RECEIPT.receipt_id}/reverse`);
  expect(JSON.parse(sent!.body!)).toEqual({ reason: '测试原因：重复录入' });
  expect(sent!.key).toMatch(/^[0-9a-f-]{36}$/);
  await waitFor(() => expect(server.reads(RECEIPTS)).toHaveLength(3));
});

it('[F1-10m-FUND-UNIT#11] 红冲冲突：20902 关闭对话框、说明已处理并重读；已红冲的行不能再点', async () => {
  let reversed = false;
  const server = createServer(
    {
      [SNAPSHOTS]: ok(pageOf([])),
      [RECEIPTS]: (request) => ok(pageOf([reversed ? REVERSED : RECEIPT]))(request),
    },
    [refused(20902, 409, { resource: 'union_receipt' })],
  );
  await openReceipts(server, 'fund.cash_entry');
  await waitFor(() => expect(buttons(t.reverseOf(RECEIPT.receipt_id))).toHaveLength(1));
  await click(button(t.reverseOf(RECEIPT.receipt_id)));
  const modal = await dialogOpen(t.reverse.title);
  await type(modal, t.reverse.reason, '测试原因');
  await waitFor(() => expect(button(t.reverse.submit, modal).disabled).toBe(false));
  reversed = true;
  await click(button(t.reverse.submit, modal));
  await dialogClosed(t.reverse.title);
  expect(document.body.textContent).toContain(t.stale);
  await waitFor(() => expect(document.body.textContent).toContain('测试主管'));
  expect(button(t.reverseOf(RECEIPT.receipt_id)).disabled).toBe(true);
  expect(dialog(t.reverse.title)).toBeUndefined();
});

it('[F1-10m-FUND-UNIT#21] 结果未知时离开页面（刷新、重新登录）：再进来先提示有一笔结果未知；重试拿到答复的不留提示', async () => {
  const prompt = withdrawalsTexts.unknownMarker.notice;
  const settled = serverWith([], [networkDown, ok({ receipt: RECEIPT })]);
  await openReceipts(settled, 'fund.cash_entry');
  let modal = await fillEntry();
  await click(button(t.create.submit, modal));
  await waitFor(() => expect(modal.textContent).toContain(w.unknown));
  await click(button(w.retry, modal));
  await dialogClosed(t.create.title);
  cleanup();
  await openReceipts(serverWith([], []), 'fund.cash_entry');
  expect(document.body.textContent).not.toContain(prompt);
  cleanup();

  await openReceipts(serverWith([], [networkDown]), 'fund.cash_entry');
  modal = await fillEntry();
  await click(button(t.create.submit, modal));
  await waitFor(() => expect(modal.textContent).toContain(w.unknown));
  cleanup();
  await openReceipts(serverWith([], []), 'fund.cash_entry');
  await waitFor(() => expect(document.body.textContent).toContain(prompt));
});

it('[F1-10m-REVIEW-UNIT#11] 对话框开着跨过北京时间零点：查重读到新的一天为止，读完前不提交，别人当天录入的会提醒', async () => {
  let now = Date.parse('2026-12-31T15:59:00Z');
  const today = { ...RECEIPT, receipt_date: '2027-01-01' };
  const server = createServer(
    {
      [SNAPSHOTS]: ok(pageOf([])),
      [RECEIPTS]: (request) =>
        ok(pageOf(request.query['date_to'] === '2027-01-01' ? [today] : []))(request),
    },
    [ok({ receipt: today })],
  );
  await mount(
    server,
    <FundLedgerPage access={accessOf('fund.view', 'fund.cash_entry')} clock={{ now: () => now }} />,
  );
  await openTab(fundLedgerTexts.tabs.receipts);
  await click(button(t.entry));
  const modal = await dialogOpen(t.create.title);
  await choose(modal, t.create.platform, '京东');
  await type(modal, t.create.date, '2026-12-31');
  await type(modal, t.create.amount, '1234.56');
  await waitFor(() => expect(button(t.create.submit, modal).disabled).toBe(false));
  expect(server.reads(RECEIPTS).at(-1)!.query['date_to']).toBe('2026-12-31');

  now = Date.parse('2026-12-31T16:02:00Z');
  await click(button(t.create.submit, modal));
  expect(server.writes()).toEqual([]);
  await waitFor(() => expect(server.reads(RECEIPTS).at(-1)!.query['date_to']).toBe('2027-01-01'));
  await type(modal, t.create.date, '2027-01-01');
  await waitFor(() => expect(modal.textContent).toContain(t.create.duplicate));
  await click(button(t.create.submit, modal));
  await dialogClosed(t.create.title);
  expect(server.writes()).toHaveLength(1);
});
