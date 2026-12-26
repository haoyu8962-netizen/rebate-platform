import { expect, it } from 'vitest';
import {
  beijingDateTime,
  beijingYesterday,
  formatCount,
  isConsoleRoute,
  problemsOf,
  queueTags,
  sortTodo,
  toView,
  type DashboardStatus,
  type TodoCard,
} from './model.ts';

// BR-TEXT-25: breakdown names are compared with the console dictionary's default file itself.
const loaded = import.meta.glob<{ readonly texts: Readonly<Record<string, string>> }>(
  '../../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);
const dictionary: Readonly<Record<string, string>> = Object.values(loaded)[0]?.texts ?? {};

const answer = () => ({
  todo: [
    { key: 'withdraw_review_pending', count: 1200, route: '/withdrawals?status=pending' },
    {
      key: 'claim_review_pending',
      count: 3,
      route: '/orders/claims',
      oldest_at: null,
      breakdown: [
        { key: 'manual_review', count: 3 },
        { key: 'later', count: 0 },
      ],
    },
    { key: 'not_yet_known', count: 1, route: '/x' },
    { key: 'recon_diff_open', count: 1, route: 'https://example.com/recon' },
  ],
  yesterday: {
    date: '2026-10-11',
    links: 1,
    orders: 2,
    est_rebate_fen: 100,
    new_users: 3,
    as_of: '2026-10-11T22:00:00Z',
  },
});

it('[F1-14a] formats counts, Beijing times and rejects routes leaving the console', () => {
  expect(formatCount(1234567)).toBe('1,234,567');
  expect(formatCount(0)).toBe('0');
  expect(beijingDateTime('2026-09-30T16:07:00Z')).toBe('2026-10-01 00:07');
  expect(beijingDateTime('not a date')).toBe('not a date');
  expect(isConsoleRoute('/risk/appeals?status=pending')).toBe(true);
  for (const route of ['//evil.example', 'https://evil.example', 'relative', '/a\\b', 1])
    expect(isConsoleRoute(route)).toBe(false);
});

it('[F1-14a] keeps known cards in order, ignores unknown keys and unsafe routes, formats money', () => {
  const view = toView(answer());
  const { todo: cards } = view;
  expect(cards.map((card) => card.key)).toEqual([
    'withdraw_review_pending',
    'claim_review_pending',
  ]);
  expect(cards[0]!.detail).toBeUndefined();
  expect(dictionary['admin_dict.claim_status.manual_review']).toBeTruthy();
  expect(cards[1]!.detail).toBe(`${dictionary['admin_dict.claim_status.manual_review']} 3`);
  expect(view.yesterday?.rebate).toBe('¥1.00');
  expect(view.yesterday?.date).toBe('2026-10-11');
  expect(view.yesterday?.asOf).toBe('2026-10-12 06:00');
  expect(view.status).toBeUndefined();
});

it('[F1-14a] rejects malformed answers and non-integer amounts', () => {
  expect(() => toView(null)).toThrow();
  expect(() => toView({ todo: [] })).toThrow();
  expect(() => toView({ todo: [], yesterday: 'none' })).toThrow();
  expect(() => toView({ ...answer(), yesterday: { date: '2026-10-11' } })).toThrow();
  const fractional = answer();
  fractional.yesterday.est_rebate_fen = 1.5;
  expect(() => toView(fractional)).toThrow();
  expect(() => toView({ ...answer(), status: { payout_queue_paused: 'no' } })).toThrow();
});

it('[CT-24zzk] a null yesterday (no aggregate row yet) is a valid answer with no overview', () => {
  const { todo: cards, yesterday } = toView({ ...answer(), yesterday: null });
  expect(yesterday).toBeNull();
  expect(cards).toHaveLength(2);
});

it('[CT-24zzk] yesterday is the +08:00 accounting day before the instant', () => {
  // 2026-10-12 00:30 in Beijing, still 10-11 in UTC.
  expect(beijingYesterday(Date.parse('2026-10-11T16:30:00Z'))).toBe('2026-10-11');
  expect(beijingYesterday(Date.parse('2026-10-11T15:59:59Z'))).toBe('2026-10-10');
  expect(beijingYesterday(Date.parse('2026-03-01T00:00:00Z'))).toBe('2026-02-28');
});

const card = (key: TodoCard['key'], count: number): TodoCard => ({
  key,
  count,
  route: `/${key}`,
  detail: undefined,
});

it('[AC-ADMUX-A-1-UNIT#1] 待办按负责人定的先后排序，表外的排在表内之后，0 件的稳定移到最后', () => {
  const sorted = sortTodo([
    card('withdraw_review_pending', 0),
    card('claim_review_pending', 35),
    card('settle_bill_pending', 1),
    card('recon_diff_open', 0),
    card('appeal_pending', 2),
    card('agent_report_overdue', 0),
    card('beneficiary_held_overdue', 4),
    card('union_auth_expiring', 1),
  ]);
  expect(sorted.map((card) => `${card.key}:${card.count}`)).toEqual([
    'settle_bill_pending:1',
    'claim_review_pending:35',
    'union_auth_expiring:1',
    'appeal_pending:2',
    'beneficiary_held_overdue:4',
    'withdraw_review_pending:0',
    'recon_diff_open:0',
    'agent_report_overdue:0',
  ]);
  // toView answers in the same working order (the server sends enum order).
  const { todo: ordered } = toView({
    todo: [
      { key: 'claim_review_pending', count: 3, route: '/orders/claims' },
      { key: 'recon_diff_open', count: 1, route: '/recon' },
      { key: 'withdraw_review_pending', count: 0, route: '/withdrawals' },
    ],
    yesterday: null,
  });
  expect(ordered.map((card) => card.key)).toEqual([
    'recon_diff_open',
    'claim_review_pending',
    'withdraw_review_pending',
  ]);
});

const status = (over: Partial<DashboardStatus> = {}): DashboardStatus => ({
  payout_queue_paused: false,
  payout_channel_paused: [],
  settle_auto_enabled: true,
  balance_w_expired: false,
  ...over,
});

it('[AC-ADMUI-SH3-UNIT#3] 有通道暂停时队列不写「正常」，暂停的通道逐个写出', () => {
  expect(queueTags(status())).toEqual([
    { text: '正常，未暂停', color: 'success' },
    { text: '通道暂停 无', color: 'default' },
  ]);
  expect(queueTags(status({ payout_channel_paused: ['alipay', 'bank_card'] }))).toEqual([
    { text: '队列未暂停', color: 'default' },
    { text: '支付宝、银行卡通道已暂停', color: 'warning' },
  ]);
  expect(queueTags(status({ payout_queue_paused: true }))[0]).toEqual({
    text: '已暂停',
    color: 'warning',
  });
});

it('[AC-ADMUI-SH3-UNIT#4] 异常逐条列出；余额未接入不算过期，没有系统状态就没有异常', () => {
  expect(problemsOf(undefined)).toEqual([]);
  expect(problemsOf(status({ balance_w_expired: null }))).toEqual([]);
  expect(
    problemsOf(
      status({
        payout_queue_paused: true,
        payout_channel_paused: ['alipay', 'bank_card'],
        balance_w_expired: true,
      }),
    ),
  ).toEqual([
    '打款队列已暂停',
    '支付宝通道已暂停',
    '银行卡通道已暂停',
    '企业支付宝余额已过期，打款前须重新录入',
  ]);
});
