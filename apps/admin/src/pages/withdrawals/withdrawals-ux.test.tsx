// 后台体验（2026-12-16）提现审核页：列表记忆的地址取值（X-1）、附加态与驳回原因的中文名（X-3）、
// 审核通过与批量通过确认框的实付合计（C-4）、
// 单张审核结果未知后的幂等键（F1-08ci）与框内提示，列表与打款队列的派生取值。
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { addFen, formatYuanAdmin, parseFen } from '@couli/money';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import { BatchApprove } from './BatchApprove.tsx';
import {
  EMPTY_DRAFT,
  blockersOf,
  holdKindLabel,
  marksOf,
  netTotal,
  placeFromValues,
  placeValues,
  riskValue,
  waitedDays,
  type PayoutOverview,
  type WithdrawalDetail,
  type WithdrawalRow,
} from './model.ts';
import { ReviewActions } from './ReviewActions.tsx';

vi.setConfig({ testTimeout: 15_000 });

const custom = vi.fn();
vi.mock('@refinedev/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@refinedev/core')>()),
  useDataProvider: () => () => ({ custom }),
}));

beforeEach(() => {
  // antd reads breakpoints through matchMedia, which jsdom does not provide.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  custom.mockReset();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const t = withdrawalsTexts;
const USER = 'c1000001-0000-4000-8000-000000000001';

/** Only the fields the dialogs and marks read. */
const row = (id: string, changes: Partial<WithdrawalRow> = {}): WithdrawalRow =>
  ({
    withdrawal_id: id,
    out_biz_no: `W2026102900010${id}`,
    status: 'PENDING_REVIEW',
    amount_fen: 50000,
    fee_fen: 0,
    tax_fen: 0,
    net_fen: 50000,
    payout_channel: 'alipay',
    user: { user_id: USER, phone_masked: '138****5678' },
    blocked_reason: null,
    hold_reason: null,
    needs_manual: false,
    auto_decision: null,
    ...changes,
  }) as WithdrawalRow;

it('[AC-ADMUX-X-1-UNIT#1] 地址取值：合法值全部还原，非法值（大小写不同、未知枚举、坏日期、坏页码）丢掉', () => {
  const place = placeFromValues({
    display_status: 'pending_review',
    status: 'PENDING_REVIEW',
    review_mode: 'manual',
    channel: 'alipay',
    risk_flag: 'first_withdrawal',
    out_biz_no: 'W20261029000101',
    user_id: USER,
    date_from: '2026-10-01',
    date_to: '2026-10-31',
    page: '3',
  });
  expect(place).toEqual({
    tab: 'pendingReview',
    page: 3,
    draft: {
      status: 'PENDING_REVIEW',
      reviewMode: 'manual',
      channel: 'alipay',
      riskFlag: 'first_withdrawal',
      outBizNo: 'W20261029000101',
      userId: USER,
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
    },
  });
  expect(
    placeFromValues({
      display_status: 'PENDING_REVIEW',
      status: 'pending_review',
      review_mode: 'Manual',
      channel: 'paypal',
      risk_flag: 'nope',
      out_biz_no: 'W-1',
      user_id: 'not-a-uuid',
      date_from: '2026-02-30',
      page: '0',
    }),
  ).toEqual({ tab: 'all', page: 1, draft: EMPTY_DRAFT });
  // A range that does not hold is dropped as a whole.
  expect(placeFromValues({ date_from: '2026-10-31', date_to: '2026-10-01' }).draft).toEqual(
    EMPTY_DRAFT,
  );
});

it('[AC-ADMUX-X-1-UNIT#2] 地址写值：默认值（全部、无筛选、第 1 页）不写；写出的值读回来是同一处', () => {
  expect(placeValues({ tab: 'all', draft: EMPTY_DRAFT, page: 1 })).toEqual({
    display_status: undefined,
    status: undefined,
    review_mode: undefined,
    channel: undefined,
    risk_flag: undefined,
    out_biz_no: undefined,
    user_id: undefined,
    date_from: undefined,
    date_to: undefined,
    page: undefined,
  });
  for (const tab of ['all', 'pendingReview', 'rejected', 'manual', 'auto'] as const) {
    const place = {
      tab,
      draft: { ...EMPTY_DRAFT, channel: 'bank_card' as const, outBizNo: ' W1 ' },
      page: 2,
    };
    const values = placeValues(place);
    expect(values.out_biz_no).toBe('W1');
    const back = Object.fromEntries(
      Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    expect(placeFromValues(back)).toEqual({ ...place, draft: { ...place.draft, outBizNo: 'W1' } });
  }
});

it('[AC-ADMUX-X-3-UNIT#1] 附加态：暂停与退回待执行显示中文原因，缺字典键仍显示编码；执行受阻保留编码（受保护用例逐字比对）', () => {
  expect(
    marksOf(
      row('1', {
        blocked_reason: 'NEGATIVE_BALANCE',
        hold_reason: 'daily_cap',
        auto_decision: { execute_blocked: 'queue_paused' } as WithdrawalRow['auto_decision'],
      }),
    ),
  ).toEqual([
    { text: '暂停（用户余额为负）' },
    { text: '执行受阻：queue_paused', hint: '打款队列已暂停' },
    { text: '退回待执行：单日上限' },
  ]);
  expect(marksOf(row('2', { hold_reason: 'brand_new_reason' as never }))).toEqual([
    { text: '退回待执行：brand_new_reason' },
  ]);
});

it('冻结记录的原因显示字典中文名，缺字典键仍显示编码', () => {
  expect(holdKindLabel('recon_diff')).toBe('对账差异');
  expect(holdKindLabel('no_such_kind')).toBe('no_such_kind');
});

it('[AC-ADMUX-C-4-UNIT#1] 批量通过确认框：表格合计行「将通过 N 张，合计实付」只算不受阻的单，受阻的写明跳过张数；列不变', () => {
  const rows = [
    row('1', { net_fen: 49000 }),
    row('2', { net_fen: 100, blocked_reason: 'NEGATIVE_BALANCE' }),
    row('3', { net_fen: 12345 }),
  ];
  render(<BatchApprove rows={rows} primary onFinished={() => {}} onBusyChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: t.batchApprove.entry }));
  const dialog = screen.getByRole('dialog');
  const total = formatYuanAdmin(addFen(parseFen(49000), parseFen(12345)));
  expect(within(dialog).getByText(t.batchApprove.willSummary(2, total, 1))).toBeTruthy();
  expect(t.batchApprove.willSummary(2, total, 1)).toBe(`将通过 2 张，合计实付 ${total}；跳过 1 张`);
  expect(
    within(dialog)
      .getAllByRole('columnheader')
      .map((node) => node.textContent),
  ).toEqual(['提现单号', '用户', '金额', '本次处理']);
  expect(custom).not.toHaveBeenCalled();
});

it('[AC-ADMUX-C-4-UNIT#3] 所选全部受阻：写明没有可以通过的单，【确认通过】仍可点', () => {
  const rows = [row('1', { blocked_reason: 'NEGATIVE_BALANCE' })];
  render(<BatchApprove rows={rows} primary onFinished={() => {}} onBusyChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: t.batchApprove.entry }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(t.batchApprove.allBlocked)).toBeTruthy();
  expect(dialog.getByRole('button', { name: t.batchApprove.submit })).toHaveProperty(
    'disabled',
    false,
  );
});

it('[AC-ADMUX-C-4-UNIT#2] 审核通过确认框多列实付金额与收款方式；驳回框不加', () => {
  const access: AccessControl = {
    isSuper: false,
    can: (point) => point === 'withdraw.review',
    stepUpTier: () => 'totp',
  };
  const item = {
    ...row('1', { net_fen: 48766 }),
    payout_method: 'bank_card',
    holds: [],
  } as unknown as WithdrawalDetail;
  render(<ReviewActions item={item} access={access} onChanged={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: t.review.approve }));
  const approve = screen.getByRole('dialog');
  expect(approve.textContent).toContain(`${t.review.net}${formatYuanAdmin(parseFen(48766))}`);
  expect(approve.textContent).toContain(`${t.review.channel}${t.channels.bank_card}`);
  fireEvent.click(within(approve).getByRole('button', { name: t.review.cancel }));
  cleanup();
  render(<ReviewActions item={item} access={access} onChanged={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: t.review.reject }));
  const reject = screen.getByRole('dialog');
  expect(reject.textContent).not.toContain(t.review.net);
  expect(reject.textContent).not.toContain(t.review.channel);
  expect(custom).not.toHaveBeenCalled();
});

it('[AC-ADMUI-MO-UNIT#1] 合计实付按分相加；已等待天数按整天、不足一天或没有首次转账时间不显示', () => {
  expect(netTotal([row('1', { net_fen: 49000 }), row('2', { net_fen: 5 })])).toBe('¥490.05');
  expect(netTotal([])).toBe('¥0.00');
  const now = Date.parse('2026-11-14T10:00:00+08:00');
  expect(waitedDays('2026-11-11T10:00:00+08:00', now)).toBe(3);
  expect(waitedDays('2026-11-13T10:00:01+08:00', now)).toBeUndefined();
  expect(waitedDays(null, now)).toBeUndefined();
});

it('[AC-ADMUI-MO-UNIT#2] 风险标签的实际值：命中、比例、没有值、计算失败的标签名', () => {
  expect(riskValue({ code: 'first_withdrawal', value: true, threshold: null })).toBe('命中');
  expect(riskValue({ code: 'invalid_ratio_60d', value: 3150, threshold: 3000 })).toBe('31.50%');
  expect(riskValue({ code: 'withdraw_vs_received', value: null, threshold: 10000 })).toBe('—');
  expect(
    riskValue({
      code: 'risk_calc_failed',
      value: ['first_withdrawal', 'recon_diff'],
      threshold: null,
    }),
  ).toBe('首次提现、有对账差错');
});

it('[AC-ADMUI-MO-UNIT#3] 打款队列提醒：一切正常时没有；开关、队列、限额、余额各自成立时才写', () => {
  const overview = (
    changes: Partial<PayoutOverview>,
    alipay: Partial<PayoutOverview['channels'][number]> = {},
  ): PayoutOverview => ({
    payout_enabled: true,
    queue_paused: false,
    watermark_usable_bp: 9000,
    single_cap_fen: 500000,
    daily_cap_fen: 5000000,
    daily_sent_fen: 0,
    as_of: '2026-11-14T10:00:00+08:00',
    channels: [
      {
        channel: 'alipay',
        enabled: true,
        paused: false,
        watermark: {
          available_fen: 3000000,
          measured_at: '2026-11-14T09:00:00+08:00',
          entered_by: 'a1',
          entered_by_name: 'ops',
        },
        forecast_withdrawal_fen: 100,
        water_level: 'normal',
        ...alipay,
      },
    ],
    ...changes,
  });
  const b = t.payouts.blockers;
  expect(blockersOf(overview({}))).toEqual([]);
  expect(blockersOf(overview({ payout_enabled: false, queue_paused: true }))).toEqual([
    b.payoutOff,
    b.queuePaused,
  ]);
  expect(blockersOf(overview({ daily_sent_fen: 5000000 }))).toEqual([b.dailyCap]);
  expect(blockersOf(overview({}, { watermark: null, water_level: null }))).toEqual([b.unentered]);
  expect(blockersOf(overview({}, { water_level: null }))).toEqual([b.stale]);
  expect(blockersOf(overview({}, { water_level: 'low' }))).toEqual([b.low]);
});

it.each([
  { name: '断网', kind: 'network' as const, code: 0, httpStatus: 0, unknown: true },
  { name: '明确拒绝', kind: 'api' as const, code: 10403, httpStatus: 403, unknown: false },
])(
  '[AC-ADMUI-MO-UNIT#4] 单张通过$name：原因写在确认框里，只有结果未定时说明可能已经生效',
  async ({ kind, code, httpStatus, unknown }) => {
    const access: AccessControl = {
      isSuper: false,
      can: (point) => point === 'withdraw.review',
      stepUpTier: () => 'totp',
    };
    const item = { ...row('1'), payout_method: 'alipay', holds: [] } as unknown as WithdrawalDetail;
    custom.mockRejectedValueOnce(
      new AdminApiError({ kind, code, msg: '', data: null, httpStatus }),
    );
    render(<ReviewActions item={item} access={access} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: t.review.approve }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: t.review.approveSubmit }));
    const alert = await dialog.findByRole('alert');
    expect(alert.textContent).toContain(unknown ? t.review.network : t.review.forbidden);
    expect(alert.textContent?.includes(t.unknownOutcome)).toBe(unknown);
  },
);

it('[AC-F1-08ci-UNIT#1] 单张通过：结果未知后原样重提（关掉确认框再打开也一样）沿用原幂等键与请求体；服务端明确拒绝后再提换新键', async () => {
  const access: AccessControl = {
    isSuper: false,
    can: (point) => point === 'withdraw.review',
    stepUpTier: () => 'totp',
  };
  const item = {
    ...row('1'),
    payout_method: 'alipay',
    holds: [],
  } as unknown as WithdrawalDetail;
  const lost = new AdminApiError({ kind: 'network', code: 0, msg: '', data: null, httpStatus: 0 });
  const refused = new AdminApiError({
    kind: 'api',
    code: 10403,
    msg: '',
    data: null,
    httpStatus: 403,
  });
  custom
    .mockRejectedValueOnce(lost)
    .mockRejectedValueOnce(refused)
    .mockResolvedValueOnce({
      data: { items: [{ withdrawal_id: '1', result: 'approved', reason: null }] },
    });
  const changed = vi.fn();
  render(<ReviewActions item={item} access={access} onChanged={changed} />);
  fireEvent.click(screen.getByRole('button', { name: t.review.approve }));
  const submit = () =>
    within(screen.getByRole('dialog')).getByRole('button', { name: t.review.approveSubmit });
  for (const times of [1, 2, 3]) {
    await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
    fireEvent.click(submit());
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
    if (times === 1) {
      const dialog = within(screen.getByRole('dialog'));
      await waitFor(() => expect(submit()).toHaveProperty('disabled', false));
      fireEvent.click(dialog.getByRole('button', { name: t.review.cancel }));
      fireEvent.click(screen.getByRole('button', { name: t.review.approve, hidden: true }));
    }
  }
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const sent = custom.mock.calls.map(
    ([request]) =>
      request as { readonly payload: unknown; readonly meta: { readonly idempotencyKey: string } },
  );
  const keys = sent.map((request) => request.meta.idempotencyKey);
  expect(keys[0]).toMatch(/\S/);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  for (const request of sent) expect(request.payload).toEqual({ withdrawal_ids: ['1'] });
});

it('[AC-F1-08ci-UNIT#2] 通过的结果未知时，驳回被明确拒绝不清掉通过的原幂等键：再提通过仍沿用原键与请求体', async () => {
  const access: AccessControl = {
    isSuper: false,
    can: (point) => point === 'withdraw.review',
    stepUpTier: () => 'totp',
  };
  const item = {
    ...row('1'),
    payout_method: 'alipay',
    holds: [],
  } as unknown as WithdrawalDetail;
  custom
    .mockRejectedValueOnce(
      new AdminApiError({ kind: 'network', code: 0, msg: '', data: null, httpStatus: 0 }),
    )
    .mockRejectedValueOnce(
      new AdminApiError({
        kind: 'api',
        code: 20001,
        msg: '',
        data: { fields: ['withdrawal_id'], reason: 'reject_query_required' },
        httpStatus: 400,
      }),
    )
    .mockResolvedValueOnce({
      data: { items: [{ withdrawal_id: '1', result: 'approved', reason: null }] },
    });
  const changed = vi.fn();
  render(<ReviewActions item={item} access={access} onChanged={changed} />);
  const dialog = () => within(screen.getByRole('dialog'));
  const act = async (open: string, submit: string, times: number) => {
    fireEvent.click(screen.getByRole('button', { name: open, hidden: true }));
    if (open === t.review.reject) fireEvent.click(dialog().getAllByRole('radio')[0]!);
    fireEvent.click(dialog().getByRole('button', { name: submit }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
  };
  const close = async () => {
    const cancel = () => dialog().getByRole('button', { name: t.review.cancel });
    await waitFor(() => expect(cancel()).toHaveProperty('disabled', false));
    fireEvent.click(cancel());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  await act(t.review.approve, t.review.approveSubmit, 1);
  await close();
  await act(t.review.reject, t.review.rejectSubmit, 2);
  await close();
  await act(t.review.approve, t.review.approveSubmit, 3);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const [first, rejected, again] = custom.mock.calls.map(
    ([request]) =>
      request as {
        readonly url: string;
        readonly payload: unknown;
        readonly meta: { readonly idempotencyKey: string };
      },
  );
  expect(rejected!.url).toContain('/reject');
  expect(rejected!.meta.idempotencyKey).not.toBe(first!.meta.idempotencyKey);
  expect(again!.url).toBe(first!.url);
  expect(again!.meta.idempotencyKey).toBe(first!.meta.idempotencyKey);
  expect(again!.payload).toEqual(first!.payload);
});
