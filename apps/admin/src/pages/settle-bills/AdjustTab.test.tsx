// 「结算补差」页签：权限显隐、整批批准 / 驳回的请求体与幂等键、以重新读到的整批候选为准、部分失败（5xx）后
// 同键重试、冲突、生成候选。整页挂载，只替换网络。这几个写操作按契约不做二次验证。
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import {
  accessOf,
  button,
  buttons,
  choose,
  click,
  createServer,
  dialogClosed,
  dialogOpen,
  mount,
  ok,
  openTab,
  pageOf,
  refused,
  stubMatchMedia,
  type,
  type TestServer,
} from '../fund-ledger/testkit.tsx';
import { adjustStatusLabel, adjustStatusParts, type SettleAdjustment } from './adjust.ts';
import { SettleBillsPage } from './SettleBillsPage.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，整条流程可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

const t = settleBillsTexts.adjust;
const w = fundLedgerTexts.write;
const BILLS = '/admin/v1/settle-bills';
const LIST = '/admin/v1/settle-adjustments';
const RUNS = '/admin/v1/settle-adjust-runs';
const BATCH = 'd0000000-0000-4000-8000-00000000ba01';
const APPROVE = `/admin/v1/settle-adjust-batches/${BATCH}/approve`;
const REJECT = `/admin/v1/settle-adjust-batches/${BATCH}/reject`;
const NOW = Date.parse('2026-12-10T02:00:00Z');
const ENTRY = {
  approve: t.actionOf(t.approveEntry, BATCH),
  reject: t.actionOf(t.rejectEntry, BATCH),
};

const orderId = (n: number): string =>
  `d0000000-0000-4000-8000-0000000d${String(n).padStart(4, '0')}`;
function candidate(
  n: number,
  order: number,
  change: Partial<SettleAdjustment> = {},
): SettleAdjustment {
  return {
    id: `d0000000-0000-4000-8000-0000000e${String(n).padStart(4, '0')}`,
    batch_id: BATCH,
    order_id: orderId(order),
    user: { user_id: 'd0000000-0000-4000-8000-00000000f001', phone_masked: '138****0000' },
    role: 'self',
    settle_seq: 2,
    diff_fen: 150,
    status: 'pending',
    rights_waiting: false,
    reason: null,
    approver_id: null,
    decided_at: null,
    created_at: '2026-12-09T02:00:00+08:00',
    ...change,
  };
}
const ROWS = [
  candidate(1, 1),
  candidate(2, 1, { user: null, role: null, diff_fen: -30 }),
  candidate(3, 2, { rights_waiting: true, diff_fen: 1000 }),
];

beforeEach(stubMatchMedia);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const serverWith = (
  rows: readonly SettleAdjustment[],
  writes: Parameters<typeof createServer>[1] = [],
) => createServer({ [BILLS]: ok(pageOf([])), [LIST]: ok(pageOf(rows)) }, writes);

async function openAdjust(server: TestServer, ...points: string[]): Promise<void> {
  await mount(server, <SettleBillsPage access={accessOf(...points)} clock={{ now: () => NOW }} />);
  await openTab(settleBillsTexts.tabs.adjust);
  await waitFor(() => expect(server.reads(LIST)).toHaveLength(1));
}
/** 【批准】 / 【驳回】 of the first row of the batch, once its candidates are read. */
async function openDecision(decision: 'approve' | 'reject'): Promise<HTMLElement> {
  await waitFor(() => expect(buttons(ENTRY[decision]).length).toBeGreaterThan(0));
  await click(buttons(ENTRY[decision])[0]!);
  return dialogOpen(decision === 'approve' ? t.decide.approveTitle : t.decide.rejectTitle);
}
const enabled = (name: string, modal: HTMLElement) =>
  waitFor(() => expect(button(name, modal).disabled).toBe(false));

it('[F1-10m-FUND-UNIT#12] 权限：只有 settle.bill 没有「结算补差」页签；只有 fund.view 能看、没有写入口；没打开页签时不读候选', async () => {
  const plain = serverWith(ROWS);
  await mount(plain, <SettleBillsPage access={accessOf('settle.bill')} />);
  await waitFor(() => expect(plain.reads(BILLS)).toHaveLength(1));
  expect(document.querySelectorAll('[role="tab"]')).toHaveLength(0);
  expect(plain.reads(LIST)).toEqual([]);
  cleanup();

  const viewer = serverWith(ROWS);
  await openAdjust(viewer, 'fund.view');
  await waitFor(() => expect(document.body.textContent).toContain('¥10.00'));
  for (const name of [ENTRY.approve, ENTRY.reject, t.runEntry]) expect(buttons(name)).toEqual([]);
});

it('[F1-10m-FUND-UNIT#13] 批准：先读完整批待处理候选（两页）再给出数量与参考差额；请求体为空对象，结果按子订单分类显示', async () => {
  const many = Array.from({ length: 201 }, (_, index) => candidate(index + 10, index + 10));
  const server = createServer(
    {
      [BILLS]: ok(pageOf([])),
      [LIST]: (request) =>
        request.query['batch_id'] === undefined
          ? ok(pageOf(ROWS))(request)
          : ok(pageOf(request.query['page'] === '1' ? many.slice(0, 200) : many.slice(200), 201))(
              request,
            ),
    },
    [
      ok({
        batch_id: BATCH,
        results: [
          { order_id: orderId(10), outcome: 'approved', credited_fen: 29 },
          { order_id: orderId(11), outcome: 'approved', credited_fen: 115 },
          { order_id: orderId(12), outcome: 'approved_zero', credited_fen: 0 },
          { order_id: orderId(13), outcome: 'voided_stale_seq', credited_fen: 0 },
        ],
      }),
    ],
  );
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await enabled(t.decide.approve, modal);
  expect(
    server
      .reads(LIST)
      .slice(1)
      .map((item) => item.query),
  ).toEqual([
    { page: '1', page_size: '200', status: 'pending', batch_id: BATCH },
    { page: '2', page_size: '200', status: 'pending', batch_id: BATCH },
  ]);
  expect(modal.textContent).toContain(t.decide.scopeOf(201, 201));
  expect(modal.textContent).toContain('¥301.50');
  await click(button(t.decide.approve, modal));
  await dialogClosed(t.decide.approveTitle);
  const [sent] = server.writes();
  expect(sent).toMatchObject({ path: APPROVE, body: '{}', stepUp: null });
  expect(sent!.key).toMatch(/^[0-9a-f-]{36}$/);
  for (const line of [t.approved.credited(2, '¥1.44'), t.approved.zero(1), t.approved.staleSeq(1)])
    expect(document.body.textContent).toContain(line);
  await waitFor(() => expect(server.reads(LIST)).toHaveLength(4));
});

it('[F1-10m-FUND-UNIT#14] 对话框汇总受益人与平台差额、提示等待中的维权；整批候选没读到时不能批准', async () => {
  let readable = true;
  const server = createServer({
    [BILLS]: ok(pageOf([])),
    [LIST]: (request) =>
      readable || request.query['batch_id'] === undefined
        ? ok(pageOf(ROWS))(request)
        : refused(50001, 500)(request),
  });
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await enabled(t.decide.approve, modal);
  expect(modal.textContent).toContain(t.decide.scopeOf(2, 3));
  expect(modal.textContent).toContain('¥11.50');
  expect(modal.textContent).toContain('-¥0.30');
  expect(modal.textContent).toContain(t.decide.waiting(1));
  await click(button(w.cancel, modal));
  await dialogClosed(t.decide.approveTitle);

  readable = false;
  const again = await openDecision('approve');
  await waitFor(() => expect(buttons('重试', again)).toHaveLength(1));
  expect(button(t.decide.approve, again).disabled).toBe(true);
  expect(server.writes()).toEqual([]);
});

it('[F1-10m-FUND-UNIT#15] 批准途中部分失败（5xx）：结果未知、不自动重发；【重试】同键同体，此前已处理的单独列出', async () => {
  const server = serverWith(ROWS, [
    refused(50001, 500),
    ok({
      batch_id: BATCH,
      results: [
        { order_id: orderId(1), outcome: 'already_decided', credited_fen: 0 },
        { order_id: orderId(2), outcome: 'approved', credited_fen: 1000 },
      ],
    }),
  ]);
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await enabled(t.decide.approve, modal);
  await click(button(t.decide.approve, modal));
  await waitFor(() => expect(modal.textContent).toContain(w.unknown));
  expect(server.writes()).toHaveLength(1);
  expect(buttons(t.decide.approve, modal)).toEqual([]);
  await click(button(w.retry, modal));
  await dialogClosed(t.decide.approveTitle);
  const [first, second] = server.writes();
  expect(second!.key).toBe(first!.key);
  expect(second!.body).toBe(first!.body);
  expect(document.body.textContent).toContain(t.approved.earlier(1));
  expect(document.body.textContent).toContain(t.approved.credited(1, '¥10.00'));
});

it('[F1-10m-FUND-UNIT#16] 驳回：原因必填、按码点计 200 字，照填写的原样发送', async () => {
  const server = serverWith(ROWS, [ok({ batch_id: BATCH, rejected_count: 3 })]);
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('reject');
  await enabled(t.decide.reject, modal);
  await click(button(t.decide.reject, modal));
  expect(modal.textContent).toContain(t.decide.reasonRequired);
  await type(modal, t.decide.reason, '𠮷'.repeat(201));
  await click(button(t.decide.reject, modal));
  expect(modal.textContent).toContain(t.decide.reasonLong);
  expect(server.writes()).toEqual([]);
  const reason = ` ${'𠮷'.repeat(198)} `;
  await type(modal, t.decide.reason, reason);
  await click(button(t.decide.reject, modal));
  await dialogClosed(t.decide.rejectTitle);
  const [sent] = server.writes();
  expect(sent!.path).toBe(REJECT);
  expect(JSON.parse(sent!.body!)).toEqual({ reason });
});

it('[F1-10m-FUND-UNIT#17] 批次已被别人处理（20902）：关闭对话框、说明原因并重读列表，不再提交', async () => {
  const server = serverWith(ROWS, [refused(20902, 409, { resource: 'settle_adjust_batch' })]);
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await enabled(t.decide.approve, modal);
  const before = server.reads(LIST).length;
  await click(button(t.decide.approve, modal));
  await dialogClosed(t.decide.approveTitle);
  expect(document.body.textContent).toContain(t.stale);
  await waitFor(() => expect(server.reads(LIST)).toHaveLength(before + 1));
  expect(server.writes()).toHaveLength(1);
});

it('[F1-10m-FUND-UNIT#18] 生成补差候选：账单日不能晚于北京时间今天；请求体只有平台与账单日，受理后说明稍后刷新', async () => {
  const server = serverWith([], [ok({ result: 'submitted' })]);
  await openAdjust(server, 'fund.settle_adjust');
  await click(button(t.runEntry));
  const modal = await dialogOpen(t.run.title);
  await choose(modal, t.run.platform, '淘宝');
  await type(modal, t.run.day, '2026-12-11');
  await click(button(t.run.submit, modal));
  expect(modal.textContent).toContain(t.run.dayLate);
  expect(server.writes()).toEqual([]);
  await type(modal, t.run.day, '2026-11-20');
  await click(button(t.run.submit, modal));
  await dialogClosed(t.run.title);
  const [sent] = server.writes();
  expect(sent!.path).toBe(RUNS);
  expect(JSON.parse(sent!.body!)).toEqual({ platform: 'taobao', bill_date: '2026-11-20' });
  expect(sent!.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(document.body.textContent).toContain(t.submitted);
});

it('[F1-10m-REVIEW-UNIT#9] 翻页期间候选变少、读到的条数与总数对不上：按读取失败处理，不能批准', async () => {
  const many = Array.from({ length: 201 }, (_, index) => candidate(index + 10, index + 10));
  const server = createServer({
    [BILLS]: ok(pageOf([])),
    [LIST]: (request) =>
      request.query['batch_id'] === undefined
        ? ok(pageOf(ROWS))(request)
        : ok(
            pageOf(request.query['page'] === '1' ? many.slice(0, 200) : many.slice(199, 200), 201),
          )(request),
  });
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await waitFor(() => expect(server.reads(LIST)).toHaveLength(3));
  await waitFor(() => expect(modal.textContent).not.toContain(t.decide.reading));
  expect(buttons(t.decide.approve).every((one) => one.disabled)).toBe(true);
});

it('[F1-10m-REVIEW-UNIT#10] 翻页期间前一页的候选作废、最后一条顶进已读过的页：条数碰巧等于新的总数，仍按读取失败处理', async () => {
  const many = Array.from({ length: 200 }, (_, index) => candidate(index + 10, index + 10));
  const server = createServer({
    [BILLS]: ok(pageOf([])),
    [LIST]: (request) => {
      if (request.query['batch_id'] === undefined) return ok(pageOf(ROWS))(request);
      // 第一页时共 201 条；读第二页前作废了一条，第 201 条已移进第一页，第二页是空的。
      return ok(request.query['page'] === '1' ? pageOf(many, 201) : pageOf([], 200))(request);
    },
  });
  await openAdjust(server, 'fund.settle_adjust');
  const modal = await openDecision('approve');
  await waitFor(() => expect(buttons('重试', modal)).toHaveLength(1));
  expect(button(t.decide.approve, modal).disabled).toBe(true);
  expect(server.writes()).toEqual([]);
});

it('[F1-10m-REVIEW-UNIT#16] 已作废的候选：标签只写状态，括号里的原因另起一行，不压到右边一列', async () => {
  const server = serverWith([candidate(1, 1, { status: 'voided_stale_seq' })]);
  await openAdjust(server, 'settle.bill', 'fund.view');
  const { label, detail } = adjustStatusParts('voided_stale_seq');
  expect(`${label}（${detail}）`).toBe(adjustStatusLabel('voided_stale_seq'));
  await waitFor(() => expect(document.querySelector('td .ant-tag')?.textContent).toBe(label));
  expect(screen.getByText(detail!)).toBeTruthy();
});
