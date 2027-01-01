// 提现审核与打款队列的写入弹窗：上一次提交结果未知后，再试被先行拒绝、读开关失败或取消动态码，
// 「可能已经生效」都留着；填了内容点 × 先问；单日限额进度的整数百分比。
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import { BatchApprove } from './BatchApprove.tsx';
import { DetailPayoutActions, leavesUnknown } from './DetailPayoutActions.tsx';
import { ManualPaid } from './ManualPaid.tsx';
import { PayoutExecute } from './PayoutExecute.tsx';
import { PauseEntry } from './PayoutPause.tsx';
import { PayoutQueuePanel } from './PayoutTabs.tsx';
import { WatermarkEntry } from './PayoutWatermark.tsx';
import { ReviewActions } from './ReviewActions.tsx';
import { UnknownPayoutActions } from './UnknownPayoutActions.tsx';
import {
  OVERVIEW_URL,
  sentPercent,
  settlesEarlier,
  type PayoutOverview,
  type WithdrawalDetail,
  type WithdrawalRow,
} from './model.ts';

vi.setConfig({ testTimeout: 20_000 });

const custom = vi.fn();
vi.mock('@refinedev/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@refinedev/core')>()),
  useDataProvider: () => () => ({ custom }),
}));
// The verification itself is not under test: one button passes it, one cancels it.
vi.mock('../../components/step-up/index.ts', () => ({
  StepUpModal: (props: {
    open: boolean;
    onVerified: (token: string) => void;
    onClose: () => void;
  }): ReactElement | null =>
    props.open ? (
      <>
        <button onClick={() => props.onVerified('token')}>pass</button>
        <button onClick={props.onClose}>drop</button>
      </>
    ) : null,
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
const discard = componentsTexts.discard;
/** antd puts a space between the two characters. */
const DROP = new RegExp(`^${[...discard.ok].join('\\s*')}$`);
const noop = (): void => {};
const clock = { now: () => Date.parse('2026-11-14T10:00:00+08:00') };
const access: AccessControl = { isSuper: true, can: () => true, stepUpTier: () => 'totp' };
const row = (changes: Partial<WithdrawalDetail> = {}): WithdrawalDetail =>
  ({
    withdrawal_id: '1',
    out_biz_no: 'W20261029000101',
    status: 'PENDING_REVIEW',
    amount_fen: 50000,
    net_fen: 50000,
    payout_channel: 'alipay',
    payout_method: 'alipay',
    user: { user_id: 'c1000001-0000-4000-8000-000000000001', phone_masked: null },
    blocked_reason: null,
    needs_manual: false,
    auto_decision: null,
    holds: [],
    payout_attempts: [],
    ...changes,
  }) as unknown as WithdrawalDetail;
const rows = [row({ status: 'APPROVED' })] as readonly WithdrawalRow[];
const overview = {
  payout_enabled: true,
  queue_paused: false,
  single_cap_fen: 500000,
  daily_cap_fen: 5000000,
  daily_sent_fen: 0,
  as_of: '2026-11-14T10:00:00+08:00',
  channels: [],
} as unknown as PayoutOverview;

const lost = () =>
  new AdminApiError({ kind: 'network', code: 0, msg: '', data: null, httpStatus: 0 });
const refused = (code: number, httpStatus = 400, data: unknown = null) =>
  new AdminApiError({ kind: 'api', code, msg: '', data: data as never, httpStatus });
const limited = (retryAfterSeconds: number) =>
  new AdminApiError({
    kind: 'api',
    code: 42901,
    msg: '',
    data: null,
    httpStatus: 429,
    retryAfterSeconds,
  });

/** Without motion: jsdom never ends a leave animation. */
const wrapped = (node: ReactElement) => (
  <ConfigProvider theme={{ token: { motion: false } }}>{node}</ConfigProvider>
);
const show = (node: ReactElement) => render(wrapped(node));
const dialog = () => within(screen.getByRole('dialog'));
const press = (name: string) =>
  fireEvent.click(dialog().getByRole('button', { name, hidden: true }));
const pass = () => fireEvent.click(screen.getByText('pass'));
const type = (label: string, value: string) =>
  fireEvent.change(dialog().getByLabelText(label), { target: { value } });
const shown = (text: string) => dialog().queryAllByText(text).length;

it('[AC-ADMUI-FIX-money-out#1] 单日已打款进度：整数分向下取整的百分比，超过限额为 100，没有限额不显示', () => {
  expect(sentPercent(0, 5000000)).toBe(0);
  expect(sentPercent(4999999, 5000000)).toBe(99);
  expect(sentPercent(1, 3)).toBe(33);
  expect(sentPercent(5000000, 5000000)).toBe(100);
  expect(sentPercent(9000000, 5000000)).toBe(100);
  expect(sentPercent(9007199254740990, 9007199254740991)).toBe(99);
  expect(sentPercent(-1, 5000000)).toBe(0);
  expect(sentPercent(100, 0)).toBeUndefined();
});

it('[AC-ADMUI-FIX-money-out#16] 今日已发出达到单日限额：进度条满格，但不显示成「成功」', async () => {
  const cap = overview.daily_cap_fen;
  custom.mockImplementation(({ url }: { url: string }) =>
    Promise.resolve({
      data: url === OVERVIEW_URL ? { ...overview, daily_sent_fen: cap } : { items: [], total: 0 },
    }),
  );
  show(
    <MemoryRouter>
      <PayoutQueuePanel canList={false} canExecute={false} canEnter={false} canSwitch={false} />
    </MemoryRouter>,
  );
  const bar = await screen.findByRole('progressbar', { name: t.payouts.dailyProgress });
  expect(bar.getAttribute('aria-valuenow')).toBe('100');
  expect(bar.className).toContain('ant-progress-status-normal');
  expect(screen.getByText(t.payouts.blockers.dailyCap)).toBeTruthy();
});

it('[AC-ADMUI-FIX-money-out#2] 结果未知之后哪些回答算确定：无权限、键冲突、过于频繁、会话失效与未定的失败都不算', () => {
  for (const code of [10001, 10403, 20901, 42901])
    expect(settlesEarlier(refused(code)), String(code)).toBe(false);
  expect(settlesEarlier(lost())).toBe(false);
  expect(settlesEarlier(refused(50001, 500))).toBe(false);
  expect(settlesEarlier(refused(20001))).toBe(true);
  expect(settlesEarlier(refused(20902))).toBe(true);
});

const switches = (value: boolean) => ({
  data: {
    items: [{ key: 'payout.queue_paused', value, default: false, version: 7 }],
    total: 1,
    page: 1,
    page_size: 100,
  },
});
const pause = (onClose = noop) =>
  show(<PauseEntry action={{ kind: 'resume' }} onClose={onClose} onChanged={noop} />);

it('[AC-ADMUI-FIX-money-out#3] 解除暂停：写入结果未知后，取消动态码或读开关失败，都留着「可能已经生效」并写出读取失败的原因', async () => {
  custom.mockResolvedValueOnce(switches(true)).mockRejectedValueOnce(lost());
  pause();
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(shown(t.unknownOutcome)).toBe(1));
  expect(shown(t.pause.network)).toBe(1);

  press(t.pause.submits.resume);
  fireEvent.click(screen.getByText('drop'));
  expect(shown(t.earlierUnknown)).toBe(1);

  custom.mockRejectedValueOnce(refused(50001, 500));
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(shown(t.pause.failed)).toBe(1));
  expect(shown(t.earlierUnknown)).toBe(1);
  expect(custom).toHaveBeenCalledTimes(3);

  // Read again, not at the target: the earlier write did not take effect; a refusal stands alone.
  custom.mockResolvedValueOnce(switches(true)).mockRejectedValueOnce(refused(10403, 403));
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(shown(t.pause.forbidden)).toBe(1));
  expect(shown(t.earlierUnknown)).toBe(0);
});

it('[AC-ADMUI-FIX-money-out#4] 解除暂停：没有发出过写入时，读开关失败只是普通失败', async () => {
  custom.mockRejectedValueOnce(refused(50001, 500));
  pause();
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(shown(t.pause.failed)).toBe(1));
  expect(shown(t.earlierUnknown) + shown(t.unknownOutcome)).toBe(0);
});

it('[AC-ADMUI-FIX-money-out#17] 解除暂停：写入回了 200 但应答读不成时，写明可能已经生效；再试读到已是目标值就按已生效提示', async () => {
  const garbled = new AdminApiError({
    kind: 'parse',
    code: -2,
    msg: '',
    data: null,
    httpStatus: 200,
  });
  custom.mockResolvedValueOnce(switches(true)).mockRejectedValueOnce(garbled);
  const onClose = vi.fn();
  pause(onClose);
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(shown(t.unknownOutcome)).toBe(1));
  expect(shown(t.pause.unreadable)).toBe(1);
  expect(shown(t.pause.failed)).toBe(0);

  custom.mockResolvedValueOnce(switches(false));
  press(t.pause.submits.resume);
  pass();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(custom).toHaveBeenCalledTimes(3);
});

interface Sibling {
  readonly name: string;
  readonly node: ReactElement;
  /** Opens the dialog and fills it. */
  readonly open: () => void;
  readonly submit: string;
  readonly verifies: boolean;
  readonly forbidden: string;
}
const siblings: readonly Sibling[] = [
  {
    name: '执行所选',
    node: <PayoutExecute rows={rows} overview={overview} onFinished={noop} onBusyChange={noop} />,
    open: () => fireEvent.click(screen.getByRole('button', { name: t.execute.entry })),
    submit: t.execute.submit,
    verifies: true,
    forbidden: t.execute.forbidden,
  },
  {
    name: '批量通过',
    node: <BatchApprove rows={rows} primary onFinished={noop} onBusyChange={noop} />,
    open: () => fireEvent.click(screen.getByRole('button', { name: t.batchApprove.entry })),
    submit: t.batchApprove.submit,
    verifies: false,
    forbidden: t.review.forbidden,
  },
  {
    name: '驳回',
    node: <ReviewActions item={row()} access={access} onChanged={noop} />,
    open: () => {
      fireEvent.click(screen.getByRole('button', { name: t.review.reject }));
      fireEvent.click(dialog().getAllByRole('radio')[0]!);
      type(t.review.noteLabel, 'note');
    },
    submit: t.review.rejectSubmit,
    verifies: false,
    forbidden: t.review.forbidden,
  },
  {
    name: '人工处置',
    node: (
      <UnknownPayoutActions
        item={row({ status: 'PAYING', needs_manual: true })}
        access={access}
        onChanged={noop}
      />
    ),
    open: () => {
      fireEvent.click(screen.getByRole('button', { name: t.unknown.resolve }));
      fireEvent.click(dialog().getAllByRole('radio')[1]!);
      type(t.unknown.proofLabel, 'proof');
    },
    submit: t.unknown.submit,
    verifies: true,
    forbidden: t.unknown.forbidden,
  },
  {
    name: '录入余额',
    node: <WatermarkEntry channel="alipay" overview={overview} onClose={noop} onEntered={noop} />,
    open: () => {
      type(t.watermark.available, '1.00');
      type(t.watermark.measuredAt, '2026-11-14 09:55:00');
    },
    submit: t.watermark.submit,
    verifies: true,
    forbidden: t.watermark.forbidden,
  },
];

async function openAndSend({ node, open, submit, verifies }: (typeof siblings)[number]) {
  show(node);
  open();
  return async (times: number) => {
    await waitFor(() =>
      expect(dialog().getByRole('button', { name: submit })).toHaveProperty('disabled', false),
    );
    press(submit);
    if (verifies) pass();
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
  };
}

it.each(siblings)(
  '[AC-ADMUI-FIX-money-out#5] $name：结果未知后原样再提，得到确定的拒绝：「可能已经生效」不再显示',
  async (sibling) => {
    custom.mockRejectedValueOnce(lost()).mockRejectedValueOnce(refused(20001));
    const send = await openAndSend(sibling);
    await send(1);
    await waitFor(() => expect(shown(t.unknownOutcome)).toBe(1));
    await send(2);
    await waitFor(() => expect(shown(t.unknownOutcome)).toBe(0));
    expect(shown(t.earlierUnknown)).toBe(0);
  },
);

it.each(siblings)(
  '[AC-ADMUI-FIX-money-out#14] $name：结果未知后被拒为无权限，原因与「可能已经生效」一起显示；换了请求号再被拒，说明不了前一次，提示还在',
  async (sibling) => {
    custom
      .mockRejectedValueOnce(lost())
      .mockRejectedValueOnce(refused(10403, 403))
      .mockRejectedValueOnce(refused(20001));
    const send = await openAndSend(sibling);
    await send(1);
    await waitFor(() => expect(shown(t.unknownOutcome)).toBe(1));
    await send(2);
    await waitFor(() => expect(shown(sibling.forbidden)).toBe(1));
    expect(shown(t.earlierUnknown)).toBe(1);
    await send(3);
    await waitFor(() => expect(shown(sibling.forbidden)).toBe(0));
    expect(shown(t.earlierUnknown)).toBe(1);
  },
);

it('[AC-ADMUI-FIX-money-out#13] 录入余额：微信那笔结果未知，之后支付宝录入成功，微信的「可能已经生效」还在', async () => {
  custom.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: {} });
  const entry = (channel: 'alipay' | 'wechat') => (
    <WatermarkEntry channel={channel} overview={overview} onClose={noop} onEntered={noop} />
  );
  const view = show(entry('wechat'));
  const send = async (times: number) => {
    type(t.watermark.available, '1.00');
    type(t.watermark.measuredAt, '2026-11-14 09:55:00');
    press(t.watermark.submit);
    pass();
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
  };
  await send(1);
  await waitFor(() => expect(shown(t.unknownOutcome)).toBe(1));
  view.rerender(wrapped(entry('alipay')));
  expect(shown(t.earlierUnknown)).toBe(0);
  await send(2);
  await waitFor(() => expect(screen.queryByText(t.watermark.done)).not.toBeNull());
  view.rerender(wrapped(entry('wechat')));
  await waitFor(() => expect(shown(t.earlierUnknown)).toBe(1));
});

const escape = () =>
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 });

it('[AC-ADMUI-FIX-money-out#6] 批量手动打款：没填时【取消】直接关；填了先问，【继续填写】留着，【放弃】才关，Esc 不关', async () => {
  show(<ManualPaid rows={rows} clock={clock} primary onFinished={noop} onBusyChange={noop} />);
  const open = () => fireEvent.click(screen.getByRole('button', { name: t.manualPaid.entry }));
  open();
  press(t.manualPaid.cancel);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  open();
  type(t.manualPaid.serial, 'S-1');
  escape();
  press(t.manualPaid.cancel);
  fireEvent.click(await screen.findByRole('button', { name: discard.keep }));
  expect(dialog().getByLabelText(t.manualPaid.serial)).toHaveProperty('value', 'S-1');
  press('Close');
  fireEvent.click(await screen.findByRole('button', { name: DROP }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(custom).not.toHaveBeenCalled();
});

it('[AC-ADMUI-FIX-money-out#7] 手动成功：填了点 × 先问，【取消】照旧直接关', async () => {
  show(
    <DetailPayoutActions
      item={row({ status: 'APPROVED' })}
      access={access}
      clock={clock}
      onChanged={noop}
    />,
  );
  const open = () => fireEvent.click(screen.getByRole('button', { name: t.detailPayout.manual }));
  open();
  type(t.manualPaid.serial, 'S-1');
  press('Close');
  expect(await screen.findByText(discard.title)).toBeTruthy();
  expect(screen.queryByRole('dialog')).not.toBeNull();
  press(t.manualPaid.cancel);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(custom).not.toHaveBeenCalled();
});

it('[AC-ADMUI-FIX-money-out#8] 驳回：只选了原因也算已填，Esc 不关、点 × 先问', async () => {
  show(<ReviewActions item={row()} access={access} onChanged={noop} />);
  fireEvent.click(screen.getByRole('button', { name: t.review.reject }));
  fireEvent.click(dialog().getAllByRole('radio')[0]!);
  escape();
  press('Close');
  fireEvent.click(await screen.findByRole('button', { name: DROP }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(custom).not.toHaveBeenCalled();
});

it('[AC-ADMUI-FIX-money-out#18] 驳回：结果未知后原因与备注锁住，原样重提沿用原键；没有权限不算确定，明确拒绝才解锁', async () => {
  show(<ReviewActions item={row()} access={access} onChanged={noop} />);
  fireEvent.click(screen.getByRole('button', { name: t.review.reject }));
  fireEvent.click(dialog().getAllByRole('radio')[0]!);
  const inputs = () =>
    [...dialog().getAllByRole('radio'), dialog().getByRole('textbox')].map(
      (node) => (node as HTMLInputElement).disabled,
    );
  const answers: [AdminApiError, boolean][] = [
    [lost(), true],
    [refused(10403, 403), true],
    [refused(20001, 400), false],
  ];
  for (const [index, [answer, locked]] of answers.entries()) {
    custom.mockRejectedValueOnce(answer);
    press(t.review.rejectSubmit);
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(index + 1));
    await waitFor(() =>
      expect(dialog().getByRole('button', { name: t.review.rejectSubmit })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    expect(new Set(inputs())).toEqual(new Set([locked]));
  }
  const sent = custom.mock.calls.map(
    ([request]) => request as { payload: unknown; meta: { idempotencyKey: string } },
  );
  expect(sent[1]!.payload).toEqual(sent[0]!.payload);
  expect(sent[1]!.meta.idempotencyKey).toBe(sent[0]!.meta.idempotencyKey);
});

it('[AC-ADMUI-FIX-money-out#19] 录入余额：结果未知后三项都锁住，原样重提沿用原键；没有权限不算确定，明确拒绝才解锁；关掉重开可以重填', async () => {
  const entry = (channel?: 'alipay') => (
    <WatermarkEntry channel={channel} overview={overview} onClose={noop} onEntered={noop} />
  );
  const view = show(entry('alipay'));
  type(t.watermark.available, '1.00');
  type(t.watermark.measuredAt, '2026-11-14 09:55:00');
  const inputs = () =>
    dialog()
      .getAllByRole('textbox')
      .map((node) => (node as HTMLInputElement).disabled);
  const send = async (answer: AdminApiError, locked: boolean) => {
    const times = custom.mock.calls.length + 1;
    custom.mockRejectedValueOnce(answer);
    press(t.watermark.submit);
    pass();
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
    await waitFor(() =>
      expect(dialog().getByRole('button', { name: t.watermark.submit })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    expect(inputs()).toEqual([locked, locked, locked]);
    return custom.mock.calls.at(-1)?.[0] as { payload: unknown; meta: { idempotencyKey: string } };
  };
  const first = await send(refused(50001, 500), true);
  const again = await send(refused(40901, 409), true);
  expect(again.payload).toEqual(first.payload);
  expect(again.meta.idempotencyKey).toBe(first.meta.idempotencyKey);
  await send(refused(10403, 403), true);
  await send(refused(20001), false);

  await send(lost(), true);
  press(t.watermark.cancel);
  view.rerender(wrapped(entry()));
  view.rerender(wrapped(entry('alipay')));
  expect(shown(t.earlierUnknown)).toBe(1);
  expect(inputs()).toEqual([false, false, false]);
});

const MANUAL_ENTRIES: readonly (readonly [string, () => ReactElement, string])[] = [
  [
    '批量手动打款',
    () => <ManualPaid rows={rows} clock={clock} primary onFinished={noop} onBusyChange={noop} />,
    t.manualPaid.entry,
  ],
  [
    '手动成功',
    () => (
      <DetailPayoutActions
        item={row({ status: 'APPROVED' })}
        access={access}
        clock={clock}
        onChanged={noop}
      />
    ),
    t.detailPayout.manual,
  ],
];

it.each(MANUAL_ENTRIES)(
  '%s：不验证、不带凭证，连点只发一次；10003 是普通失败，内容没变再提交沿用原键；结果未知后收到则仍锁住、原键原文',
  async (_, node, entry) => {
    show(node());
    fireEvent.click(screen.getByRole('button', { name: entry }));
    type(t.manualPaid.serial, 'S-1');
    type(t.manualPaid.paidAt, '2026-11-14 09:55:00');
    type(t.manualPaid.paidFen, '500.00');
    const serial = () => dialog().getByLabelText(t.manualPaid.serial) as HTMLInputElement;
    const sent = (index: number) =>
      custom.mock.calls[index]?.[0] as { payload: unknown; meta: { idempotencyKey: string } };

    custom.mockRejectedValueOnce(refused(10003, 403));
    press(t.manualPaid.submit);
    press(t.manualPaid.submit);
    await waitFor(() => expect(shown(t.manualPaid.failed)).toBe(1));
    expect(serial().disabled).toBe(false);
    expect(custom).toHaveBeenCalledTimes(1);
    expect(sent(0).meta).toEqual({ idempotencyKey: expect.any(String) as string });

    custom.mockRejectedValueOnce(lost());
    press(t.manualPaid.submit);
    await waitFor(() => expect(shown(t.manualPaid.unknownTitle)).toBe(1));
    // Nothing changed since the 10003: the same key and the very same body.
    expect(sent(1).payload).toBe(sent(0).payload);
    expect(sent(1).meta).toEqual(sent(0).meta);

    custom.mockRejectedValueOnce(refused(10003, 403));
    press(t.manualPaid.retry);
    await waitFor(() => expect(shown(t.manualPaid.failed)).toBe(1));
    expect(shown(t.manualPaid.unknownTitle)).toBe(1);
    expect(serial().disabled).toBe(true);

    custom.mockResolvedValueOnce({ data: { items: [{ withdrawal_id: '1', result: 'paid' }] } });
    press(t.manualPaid.retry);
    await waitFor(() => expect(shown(t.manualPaid.paid)).toBe(1));
    expect(custom).toHaveBeenCalledTimes(4);
    for (const index of [2, 3]) {
      expect(sent(index).payload).toEqual(sent(1).payload);
      expect(sent(index).meta).toEqual(sent(1).meta);
    }
    expect(screen.queryByText('pass')).toBeNull();
  },
);

it.each(MANUAL_ENTRIES)(
  '%s：结果未知后重试被限频（42901），仍锁住、原键原文，按 Retry-After 暂停【重试】',
  async (_, node, entry) => {
    show(node());
    fireEvent.click(screen.getByRole('button', { name: entry }));
    type(t.manualPaid.serial, 'S-1');
    type(t.manualPaid.paidAt, '2026-11-14 09:55:00');
    type(t.manualPaid.paidFen, '500.00');
    const sent = (index: number) =>
      custom.mock.calls[index]?.[0] as { payload: unknown; meta: { idempotencyKey: string } };
    const retry = () =>
      dialog().getByRole('button', { name: t.manualPaid.retry }) as HTMLButtonElement;

    custom.mockRejectedValueOnce(lost());
    press(t.manualPaid.submit);
    await waitFor(() => expect(shown(t.manualPaid.unknownTitle)).toBe(1));

    custom.mockRejectedValueOnce(limited(1));
    press(t.manualPaid.retry);
    await waitFor(() => expect(shown(t.retryLimited)).toBe(1));
    expect(shown(t.manualPaid.unknownTitle)).toBe(1);
    expect((dialog().getByLabelText(t.manualPaid.serial) as HTMLInputElement).disabled).toBe(true);
    expect(retry().disabled).toBe(true);
    press(t.manualPaid.retry);
    expect(custom).toHaveBeenCalledTimes(2);

    await waitFor(() => expect(retry().disabled).toBe(false), { timeout: 5000 });
    custom.mockResolvedValueOnce({ data: { items: [{ withdrawal_id: '1', result: 'paid' }] } });
    press(t.manualPaid.retry);
    await waitFor(() => expect(shown(t.manualPaid.paid)).toBe(1));
    expect(custom).toHaveBeenCalledTimes(3);
    for (const index of [1, 2]) {
      expect(sent(index).payload).toEqual(sent(0).payload);
      expect(sent(index).meta).toEqual(sent(0).meta);
    }
  },
);

it('结果未知后哪些回答不说明上次提交：无权限、没有验证手机号、过于频繁；其余确定拒绝不算', () => {
  for (const code of [10403, 42901]) expect(leavesUnknown(refused(code)), String(code)).toBe(true);
  for (const code of [20001, 20902]) expect(leavesUnknown(refused(code)), String(code)).toBe(false);
});

it.each(MANUAL_ENTRIES)(
  '%s：10003 之后改了内容换新键；其他确定拒绝、关闭重开之后内容相同也换新键',
  async (_, node, entry) => {
    show(node());
    const fill = (serial: string) => {
      fireEvent.click(screen.getByRole('button', { name: entry }));
      type(t.manualPaid.serial, serial);
      type(t.manualPaid.paidAt, '2026-11-14 09:55:00');
      type(t.manualPaid.paidFen, '500.00');
    };
    const send = async (answer: AdminApiError) => {
      const times = custom.mock.calls.length + 1;
      custom.mockRejectedValueOnce(answer);
      press(t.manualPaid.submit);
      await waitFor(() => expect(custom).toHaveBeenCalledTimes(times));
      await waitFor(() =>
        expect(dialog().getByLabelText(t.manualPaid.serial)).toHaveProperty('disabled', false),
      );
      return custom.mock.calls.at(-1)?.[0] as {
        payload: { items: { channel_order_id: string }[] };
        meta: { idempotencyKey: string };
      };
    };

    fill('S-1');
    const first = await send(refused(10003, 403));
    type(t.manualPaid.serial, 'S-2');
    const changed = await send(refused(10003, 403));
    expect(changed.payload.items[0]?.channel_order_id).toBe('S-2');

    // The changed submission is the one kept now; a 20001 gives it up.
    const again = await send(refused(20001));
    expect(again.payload).toBe(changed.payload);
    expect(again.meta).toEqual(changed.meta);
    const afterRefusal = await send(refused(10003, 403));
    expect(afterRefusal.payload).toEqual(changed.payload);

    press('Close');
    fireEvent.click(await screen.findByRole('button', { name: DROP }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fill('S-2');
    const reopened = await send(refused(10003, 403));
    expect(reopened.payload).toEqual(changed.payload);

    const keys = [first, changed, afterRefusal, reopened].map(({ meta }) => meta.idempotencyKey);
    expect(new Set(keys).size).toBe(4);
  },
);
