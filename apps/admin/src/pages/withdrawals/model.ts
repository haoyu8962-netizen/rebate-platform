// 提现审核页的数据辅助：提现状态 / 审核方式 / 转人工原因 / 风险标签的后台字典名（BR-TEXT-25，缺键
// 显示编码）、后台金额（BR-TEXT-10，经 @couli/money，只用整数分）、北京时间、筛选条件到
// listAdminWithdrawals 查询参数（CT-24y）、错误分类。这里不放文案。
import { addFen, formatYuanAdmin, mulDivFloor, parseFen } from '@couli/money';
import {
  payout_method,
  withdrawal_review_mode,
  withdrawal_status,
  type Schema,
} from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { withdrawalsTexts as t } from '../../texts/withdrawals.ts';

export type WithdrawalRow = Schema<'AdminWithdrawalListItem'>;
export type WithdrawalDetail = Schema<'AdminWithdrawalDetail'>;
export type WithdrawalPage = Schema<'AdminWithdrawalPage'>;
export type WithdrawalStatus = Schema<'WithdrawalStatus'>;
export type ReviewMode = Schema<'WithdrawalReviewMode'>;
export type PayoutChannel = Schema<'AdminPayoutChannelCode'>;
export type RiskFlagCode = Schema<'AdminWithdrawalRiskFlagCode'>;

export const LIST_URL = '/admin/v1/withdrawals';
export const itemUrl = (id: string): string => `${LIST_URL}/${encodeURIComponent(id)}`;
/** The console route of a withdrawal's detail. */
export const detailRoute = (id: string): string => `/withdrawals/${encodeURIComponent(id)}`;

/** page_size of the list (contract ≤ 200). */
export const PAGE_SIZE = 20;

export const STATUSES: readonly WithdrawalStatus[] = withdrawal_status;
export const REVIEW_MODES: readonly ReviewMode[] = withdrawal_review_mode;
export const CHANNELS: readonly PayoutChannel[] = payout_method;
/** The codes of AdminWithdrawalRiskFlagCode (contract order). */
export const RISK_FLAGS: readonly RiskFlagCode[] = [
  'first_withdrawal',
  'credited_today',
  'same_device_multi_account',
  'invalid_ratio_60d',
  'high_commission_ratio_60d',
  'withdraw_vs_received',
  'had_negative',
  'recon_diff',
  'blacklist_hit',
  'payee_prev_other_user',
  'risk_calc_failed',
];

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。
function dictLabel(enumName: string, code: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}

/** admin_dict.withdrawal_status.<code>, else the code. */
export const statusLabel = (code: string): string => dictLabel('withdrawal_status', code);
/** The name of 等待自动打款 for a row the system will retry by itself (BR-WDR-30), else undefined. */
export const waitingLabel = (row: Pick<WithdrawalRow, 'display_status'>): string | undefined =>
  row.display_status === 'waiting_auto_payout'
    ? dictLabel('admin_withdrawal_display_status', row.display_status)
    : undefined;
/** admin_dict.withdrawals.review_mode.<code>, else the code. */
export const reviewModeLabel = (code: string): string => dictLabel('withdrawals.review_mode', code);
/** admin_dict.withdrawals.risk_flags.<code>, else the code. */
export const riskLabel = (code: string): string => dictLabel('withdrawals.risk_flags', code);
/**
 * An unmet condition of auto_decision.failed_conditions: `risk_flag:<code>` by the risk flag's
 * name, otherwise admin_dict.withdrawals.auto_decision.failed_conditions.<code>; else the code.
 */
export function conditionLabel(code: string): string {
  const risk = /^risk_flag:(.+)$/.exec(code);
  if (risk !== null) return riskLabel(risk[1]!);
  return dictLabel('withdrawals.auto_decision.failed_conditions', code);
}
/** admin_dict.withdraw_reject_reason.<code>, else the code. */
export const rejectReasonLabel = (code: string): string =>
  dictLabel('withdraw_reject_reason', code);
/** admin_dict.withdrawal_blocked_reason.<code>, else the code. */
export const blockedReasonLabel = (code: string): string =>
  dictLabel('withdrawal_blocked_reason', code);
/** admin_dict.withdrawal_hold_reason.<code>, else the code. */
export const holdReasonLabel = (code: string): string => dictLabel('withdrawal_hold_reason', code);
/** admin_dict.withdraw_hold_kind.<code>, else the code. */
export const holdKindLabel = (code: string): string => dictLabel('withdraw_hold_kind', code);
/** The payout channel's name (no admin_dict row), else the code. */
export const channelLabel = (code: string): string => t.channels[code] ?? code;
/** A name from `names`, else the code. */
export const nameOr = (names: Readonly<Record<string, string>>, code: string): string =>
  names[code] ?? code;

/** Status tags of a withdrawal. */
export const WITHDRAWAL_STATUS = {
  PENDING_REVIEW: { label: statusLabel('PENDING_REVIEW'), color: 'warning' },
  APPROVED: { label: statusLabel('APPROVED'), color: 'warning' },
  REJECTED: { label: statusLabel('REJECTED'), color: 'default' },
  PAYING: { label: statusLabel('PAYING'), color: 'processing' },
  PAID_API: { label: statusLabel('PAID_API'), color: 'success' },
  PAID_MANUAL: { label: statusLabel('PAID_MANUAL'), color: 'success' },
  FAILED: { label: statusLabel('FAILED'), color: 'error' },
} as const satisfies StatusMapping & Record<WithdrawalStatus, unknown>;
/** The tag colour of a status, for the pages that render their own tag. */
export const statusColor = (code: WithdrawalStatus): string => WITHDRAWAL_STATUS[code].color;

/** Admin amount (BR-TEXT-10: ¥, thousands, two decimals, minus sign kept). */
export function money(fen: number): string {
  return formatYuanAdmin(parseFen(fen));
}

/** Sum of the net amounts of `rows` (integer fen through @couli/money). */
export function netTotal(rows: readonly Pick<WithdrawalRow, 'net_fen'>[]): string {
  let total = parseFen(0);
  for (const row of rows) total = addFen(total, parseFen(row.net_fen));
  return formatYuanAdmin(total);
}

/** The whole percent of `cap_fen` already sent, 0–100 (floored); undefined without a cap. */
export function sentPercent(sent_fen: number, cap_fen: number): number | undefined {
  const sent = parseFen(sent_fen);
  const cap = parseFen(cap_fen);
  if (cap <= 0n) return undefined;
  if (sent <= 0n) return 0;
  return sent >= cap ? 100 : Number(mulDivFloor(sent, 100n, cap));
}

/** A ratio in bp as a percentage with two decimals (integer arithmetic only). */
export function percentOf(bp: number | null): string {
  if (bp === null) return t.dash;
  return `${Math.trunc(bp / 100)}.${String(bp % 100).padStart(2, '0')}%`;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const two = (value: number): string => String(value).padStart(2, '0');

/** YYYY-MM-DD HH:mm:ss in Beijing; null shows the dash, unreadable input is shown as is. */
export function beijingTime(iso: string | null): string {
  if (iso === null) return t.dash;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms + BEIJING_OFFSET_MS);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
}

/** The status tabs (规格 §2: 全部 / 待审 / 驳回 / 手动 / 自动) and the condition each adds. */
export type StatusTab = 'all' | 'pendingReview' | 'rejected' | 'manual' | 'auto';
export const STATUS_TABS: readonly StatusTab[] = [
  'all',
  'pendingReview',
  'rejected',
  'manual',
  'auto',
];

/**
 * The quick filters of CT-24y listAdminWithdrawals (BR-WDR-08 细则): 待审 = display_status
 * pending_review, 驳回 = rejected, 手动 = paid_manual (PAID_MANUAL), 自动 = PAID_API (either
 * paid_auto_system or paid_auto_review, sent as status=PAID_API). review_mode is only the
 * 审核方式 filter's.
 */
function tabQuery(tab: StatusTab, status: WithdrawalStatus | undefined): Record<string, string> {
  if (tab === 'pendingReview') return { display_status: 'pending_review' };
  if (tab === 'rejected') return { display_status: 'rejected' };
  if (tab === 'manual') return { display_status: 'paid_manual' };
  if (tab === 'auto') {
    // The 状态 filter ANDs with the tab: another status than PAID_API keeps that status and
    // adds a PAID_API-only display status, so the server answers the (empty) intersection.
    if (status === undefined || status === 'PAID_API') return { status: 'PAID_API' };
    return { display_status: 'paid_auto_system' };
  }
  return {};
}

/** Applied list conditions (what the last 【查询】 sent). */
export interface Filters {
  readonly status?: WithdrawalStatus;
  readonly reviewMode?: ReviewMode;
  readonly channel?: PayoutChannel;
  readonly riskFlag?: RiskFlagCode;
  readonly outBizNo?: string;
  readonly userId?: string;
  /** created_from / created_to (ISO 8601 with +08:00; created_to exclusive). */
  readonly createdFrom?: string;
  readonly createdTo?: string;
}

/** Draft of the filter form (strings as typed). */
export interface Draft {
  readonly status: WithdrawalStatus | undefined;
  readonly reviewMode: ReviewMode | undefined;
  readonly channel: PayoutChannel | undefined;
  readonly riskFlag: RiskFlagCode | undefined;
  readonly outBizNo: string;
  readonly userId: string;
  readonly dateFrom: string;
  readonly dateTo: string;
}

export const EMPTY_DRAFT: Draft = {
  status: undefined,
  reviewMode: undefined,
  channel: undefined,
  riskFlag: undefined,
  outBizNo: '',
  userId: '',
  dateFrom: '',
  dateTo: '',
};

/**
 * The starting draft of a page opened at `search` (a workbench card opens /withdrawals?status=…,
 * 【去处理提现单】 of 批准核销 opens /withdrawals?user_id=…): its `status` when it is a
 * WithdrawalStatus (exact case) and its `user_id` (trimmed) when it is a UUID; nothing else of the
 * address is taken.
 */
export function draftFromSearch(search: string): Draft {
  const params = new URLSearchParams(search);
  const value = params.get('status');
  const status = STATUSES.find((item) => item === value);
  const userId = (params.get('user_id') ?? '').trim();
  return {
    ...EMPTY_DRAFT,
    ...(status === undefined ? {} : { status }),
    ...(UUID.test(userId) ? { userId } : {}),
  };
}

export const sameDraft = (a: Draft, b: Draft): boolean =>
  (Object.keys(a) as (keyof Draft)[]).every((name) => a[name] === b[name]);

export interface DraftErrors {
  readonly outBizNo?: string;
  readonly userId?: string;
  readonly dateFrom?: string;
  readonly dateTo?: string;
}

const OUT_BIZ_NO = /^[A-Za-z0-9]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar date YYYY-MM-DD as [y, m, d], else undefined. */
function dateParts(text: string): [number, number, number] | undefined {
  const found = DATE.exec(text);
  if (found === null) return undefined;
  const [y, m, d] = [Number(found[1]), Number(found[2]), Number(found[3])];
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d)
    return undefined;
  return [y, m, d];
}
/** Start of the Beijing day `days` after [y, m, d], as ISO 8601 with +08:00. */
function beijingStart([y, m, d]: [number, number, number], days: number): string {
  const day = new Date(Date.UTC(y, m - 1, d + days));
  return `${day.getUTCFullYear()}-${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}T00:00:00+08:00`;
}

/**
 * Checks the draft before sending (number and id patterns, dates, from ≤ to, as the server does)
 * and turns it into conditions: the application dates cover whole Beijing days (created_to is the
 * start of the day after the end date, exclusive).
 */
export function checkDraft(draft: Draft): { filters: Filters } | { errors: DraftErrors } {
  const outBizNo = draft.outBizNo.trim();
  const userId = draft.userId.trim();
  const fromText = draft.dateFrom.trim();
  const toText = draft.dateTo.trim();
  const from = fromText === '' ? undefined : dateParts(fromText);
  const to = toText === '' ? undefined : dateParts(toText);
  const errors: { -readonly [K in keyof DraftErrors]: DraftErrors[K] } = {};
  if (outBizNo !== '' && !OUT_BIZ_NO.test(outBizNo)) errors.outBizNo = t.filter.outBizNoInvalid;
  if (userId !== '' && !UUID.test(userId)) errors.userId = t.filter.userIdInvalid;
  if (fromText !== '' && from === undefined) errors.dateFrom = t.filter.dateInvalid;
  if (toText !== '' && to === undefined) errors.dateTo = t.filter.dateInvalid;
  if (from !== undefined && to !== undefined && fromText > toText) {
    errors.dateFrom = t.filter.dateRange;
    errors.dateTo = t.filter.dateRange;
  }
  if (Object.keys(errors).length > 0) return { errors };
  return {
    filters: {
      ...(draft.status === undefined ? {} : { status: draft.status }),
      ...(draft.reviewMode === undefined ? {} : { reviewMode: draft.reviewMode }),
      ...(draft.channel === undefined ? {} : { channel: draft.channel }),
      ...(draft.riskFlag === undefined ? {} : { riskFlag: draft.riskFlag }),
      ...(outBizNo === '' ? {} : { outBizNo }),
      ...(userId === '' ? {} : { userId: userId.toLowerCase() }),
      ...(from === undefined ? {} : { createdFrom: beijingStart(from, 0) }),
      ...(to === undefined ? {} : { createdTo: beijingStart(to, 1) }),
    },
  };
}

// ---- 列表记忆（后台体验 X-1） ------------------------------------------------------------------

/**
 * The review list's own address parameters (list query names): its status tab, the applied
 * filters and the page. A new entry (typed address, workbench card, 【去处理提现单】) only takes
 * status and user_id; going back to or reloading an entry the page wrote takes them all.
 */
export const LIST_KEYS: readonly string[] = [
  'display_status',
  'status',
  'review_mode',
  'channel',
  'risk_flag',
  'out_biz_no',
  'user_id',
  'date_from',
  'date_to',
  'page',
];
export const LIST_ENTRY_KEYS: readonly string[] = ['status', 'user_id'];

/** The status tab in the address (「全部」 is the default and is not written). */
const TAB_PARAMS: Readonly<Record<StatusTab, string | undefined>> = {
  all: undefined,
  pendingReview: 'pending_review',
  rejected: 'rejected',
  manual: 'paid_manual',
  auto: 'paid_api',
};

/** Where the review list stands: its status tab, applied filters and page. */
export interface ListPlace {
  readonly tab: StatusTab;
  readonly draft: Draft;
  readonly page: number;
}

const PAGE_PARAM = /^[1-9]\d{0,5}$/;

/**
 * The place of a list opened with `values` (the address parameters the page read). Each value is
 * taken only when it is valid (an enum value in its exact case, a number, id or date of the
 * filter's own pattern); anything else is left out. status and user_id are taken as
 * draftFromSearch takes them.
 */
export function placeFromValues(values: Readonly<Record<string, string>>): ListPlace {
  const pick = <T extends string>(items: readonly T[], value: string | undefined) =>
    items.find((item) => item === value);
  const text = (value: string | undefined, pattern: RegExp): string => {
    const trimmed = (value ?? '').trim();
    return pattern.test(trimmed) ? trimmed : '';
  };
  const date = (value: string | undefined): string => {
    const trimmed = (value ?? '').trim();
    return dateParts(trimmed) === undefined ? '' : trimmed;
  };
  let draft: Draft = {
    status: pick(STATUSES, values['status']),
    reviewMode: pick(REVIEW_MODES, values['review_mode']),
    channel: pick(CHANNELS, values['channel']),
    riskFlag: pick(RISK_FLAGS, values['risk_flag']),
    outBizNo: text(values['out_biz_no'], OUT_BIZ_NO),
    userId: text(values['user_id'], UUID),
    dateFrom: date(values['date_from']),
    dateTo: date(values['date_to']),
  };
  // A range that does not hold (from after to) is dropped as a whole.
  if ('errors' in checkDraft(draft)) draft = { ...draft, dateFrom: '', dateTo: '' };
  const tab =
    STATUS_TABS.find((key) => key !== 'all' && TAB_PARAMS[key] === values['display_status']) ??
    'all';
  const page = PAGE_PARAM.test(values['page'] ?? '') ? Number(values['page']) : 1;
  return { tab, draft, page };
}

/** The address values of a place (defaults left out: 「全部」, no filter, page 1). */
export function placeValues(place: ListPlace): Record<string, string | undefined> {
  const { draft } = place;
  const trimmed = (value: string): string | undefined => value.trim() || undefined;
  return {
    display_status: TAB_PARAMS[place.tab],
    status: draft.status,
    review_mode: draft.reviewMode,
    channel: draft.channel,
    risk_flag: draft.riskFlag,
    out_biz_no: trimmed(draft.outBizNo),
    user_id: trimmed(draft.userId),
    date_from: trimmed(draft.dateFrom),
    date_to: trimmed(draft.dateTo),
    page: place.page === 1 ? undefined : String(place.page),
  };
}

/**
 * Query parameters of listAdminWithdrawals for a page: the status tab's quick filter AND the
 * applied filters (all conditions combine with AND on the server).
 */
export function listQuery(
  tab: StatusTab,
  filters: Filters,
  page: number,
): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...tabQuery(tab, filters.status),
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.reviewMode === undefined ? {} : { review_mode: filters.reviewMode }),
    ...(filters.channel === undefined ? {} : { payout_channel: filters.channel }),
    ...(filters.riskFlag === undefined ? {} : { risk_flag: filters.riskFlag }),
    ...(filters.outBizNo === undefined ? {} : { out_biz_no: filters.outBizNo }),
    ...(filters.userId === undefined ? {} : { user_id: filters.userId }),
    ...(filters.createdFrom === undefined ? {} : { created_from: filters.createdFrom }),
    ...(filters.createdTo === undefined ? {} : { created_to: filters.createdTo }),
  };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** Whether the account may read withdrawals (withdraw.review or fund.view, CT-24y). */
export const canRead = (access: { can(permission: string): boolean }): boolean =>
  access.can('withdraw.review') || access.can('fund.view');

/** POST adminBatchApproveWithdrawals (the detail sends just its own withdrawal). */
export const APPROVE_URL = `${LIST_URL}/batch-approve`;
/** POST adminRejectWithdrawal. */
export const rejectUrl = (id: string): string => `${itemUrl(id)}/reject`;
export const STEP_UP_URL = '/admin/v1/auth/step-up';
/** The permission point of 【审核通过】【驳回】 (a super admin holds every point). */
export const REVIEW_PERMISSION = 'withdraw.review';
/** AdminWithdrawalRejectRequest.note maxLength (Unicode code points). */
export const REJECT_NOTE_MAX = 500;

export type RejectReason = Schema<'AdminWithdrawalRejectRequest'>['reason_code'];
/** The five reasons a person can choose (contract order); NEGATIVE_BALANCE is the system's. */
export const REJECT_REASONS: readonly RejectReason[] = [
  'RISK_SUSPECT',
  'ORDER_ABNORMAL',
  'PAYEE_INFO_INVALID',
  'USER_REQUEST',
  'OTHER',
];

/** 【审核通过】 only from PENDING_REVIEW (W2). */
export const canApprove = (status: WithdrawalStatus): boolean => status === 'PENDING_REVIEW';
/** 【驳回】 from PENDING_REVIEW or APPROVED (W3). */
export const canReject = (status: WithdrawalStatus): boolean =>
  status === 'PENDING_REVIEW' || status === 'APPROVED';

interface UserDictionary {
  readonly texts: Readonly<Record<string, string>>;
}

// 随包的用户字典（contracts/texts.default.json，BR-TEXT-08 withdraw_reject_reason）：驳回原因的
// 用户文案只读 withdraw_reject_reason.<编码>.title；缺键时只显示原因码中文名，不写死用户文案。
const userLoaded = import.meta.glob<UserDictionary>('../../../../../contracts/texts.default.json', {
  eager: true,
  import: 'default',
});
const userDictionary: Readonly<Record<string, string>> = Object.values(userLoaded)[0]?.texts ?? {};

function userText(key: string): string | undefined {
  const value = Object.hasOwn(userDictionary, key) ? userDictionary[key] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The member's text of a reject reason: withdraw_reject_reason.<code>.title, else its console
 * dictionary name (admin_dict.withdraw_reject_reason.<code>), else the code.
 */
export function rejectReasonText(code: string): string {
  return userText(`withdraw_reject_reason.${code}.title`) ?? rejectReasonLabel(code);
}

/** A new Idempotency-Key for one review operation (kept across a 10003 re-verification). */
export function newRequestKey(): string {
  return globalThis.crypto.randomUUID();
}

/** data.fields of a 20001, else []. */
export function fieldsOf(cause: unknown): readonly unknown[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields as unknown[];
  return [];
}

/** data.reason of an error, else undefined. */
export function reasonOf(cause: unknown): string | undefined {
  if (!(cause instanceof AdminApiError)) return undefined;
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'reason' in data)
    return typeof data.reason === 'string' ? data.reason : undefined;
  return undefined;
}

/** 结果未知转人工的单：【立即查询】与【人工处置】共用的权限点（totp 档 step-up）。 */
export const EXECUTE_PERMISSION = 'payout.execute';

export const queryUrl = (id: string): string => `${itemUrl(id)}/query`;
export const resolveUrl = (id: string): string => `${itemUrl(id)}/resolve`;

/** The longest proof_text, in Unicode code points (contract maxLength). */
export const PROOF_MAX = 4000;
const ORDER_ID_MAX = 64;

/** Only a PAYING withdrawal past T+24h (needs_manual) takes the query and the disposal. */
export const canHandleUnknown = (item: {
  readonly status: WithdrawalStatus;
  readonly needs_manual: boolean;
}): boolean => item.status === 'PAYING' && item.needs_manual;

/** channel_order_id: 1 to 64 code points, no whitespace or NUL (compared exactly, not trimmed). */
export function checkOrderId(value: string): boolean {
  const count = Array.from(value).length;
  return count >= 1 && count <= ORDER_ID_MAX && /^[^\s\u0000]+$/u.test(value);
}

const BEIJING_INPUT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

/**
 * A typed Beijing time `YYYY-MM-DD HH:mm:ss` (surrounding blanks ignored) as ISO 8601 with
 * +08:00; undefined when the shape or the calendar value is not valid.
 */
export function parseBeijingTime(value: string): string | undefined {
  const text = value.trim();
  const match = BEIJING_INPUT.exec(text);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
    return undefined;
  return `${text.slice(0, 10)}T${text.slice(11)}+08:00`;
}

// ---- 打款队列 / 结果待确认（F1-08ba，只读） ------------------------------------------------------

export type PayoutOverview = Schema<'AdminPayoutOverview'>;
export type PayoutOverviewChannel = Schema<'AdminPayoutOverviewChannel'>;
export type UnknownPayoutItem = Schema<'AdminUnknownPayoutItem'>;
export type UnknownPayoutPage = Schema<'AdminUnknownPayoutPage'>;
export type PayoutAttempt = WithdrawalDetail['payout_attempts'][number];

/** GET adminGetPayoutOverview (payout.execute or fund.view, no parameters). */
export const OVERVIEW_URL = '/admin/v1/payout-overview';
/** GET adminListUnknownPayouts (payout.execute, page / page_size). */
export const UNKNOWN_URL = '/admin/v1/unknown-payouts';

/** The read-only payout tabs are there for fund.view or payout.execute (a super admin holds both). */
export const canSeePayouts = (access: { can(permission: string): boolean }): boolean =>
  access.can('fund.view') || access.can(EXECUTE_PERMISSION);

/** admin_dict.admin_fund_water_level.<code>, else the code. */
export const waterLevelLabel = (code: string): string => dictLabel('admin_fund_water_level', code);

/** The queue tabs: 全部 (待执行 and 打款中), 打款中 (PAYING), 待执行 (APPROVED). */
export type QueueTab = 'all' | 'paying' | 'approved';
export const QUEUE_TABS: readonly QueueTab[] = ['all', 'paying', 'approved'];

/** The statuses one queue tab reads (listAdminWithdrawals takes one status per read). */
export function queueStatuses(tab: QueueTab): readonly WithdrawalStatus[] {
  if (tab === 'paying') return ['PAYING'];
  if (tab === 'approved') return ['APPROVED'];
  return ['APPROVED', 'PAYING'];
}

/** Query of one queue read: the contract's paging and status only. */
export const queueQuery = (
  status: WithdrawalStatus,
  page: number,
): Record<string, string | number> => ({
  page,
  page_size: PAGE_SIZE,
  status,
});

const timeOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

/** Rows newest applied first (the merged 全部 of two reads). */
export function newestFirst(rows: readonly WithdrawalRow[]): WithdrawalRow[] {
  return [...rows].sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at));
}

/** Attempts oldest first. */
export function oldestFirst(attempts: readonly PayoutAttempt[]): PayoutAttempt[] {
  return [...attempts].sort((a, b) => timeOf(a.at) - timeOf(b.at));
}

export interface Mark {
  readonly text: string;
  /** Shown on hover: the Chinese name when `text` carries a code. */
  readonly hint?: string;
}

/** The marks shown beside a row's status (「暂停」, 执行受阻, needs_manual, hold_reason). */
export function marksOf(row: WithdrawalRow): Mark[] {
  const marks: Mark[] = [];
  if (row.blocked_reason !== null)
    marks.push({ text: t.paused(blockedReasonLabel(row.blocked_reason)) });
  const blocked = row.auto_decision?.execute_blocked ?? null;
  if (blocked !== null) {
    const hint = t.executeBlockedNames[blocked];
    marks.push({ text: t.executeBlocked(blocked), ...(hint === undefined ? {} : { hint }) });
  }
  if (row.needs_manual) marks.push({ text: t.needsManual });
  if (row.hold_reason !== null)
    marks.push({ text: t.holdReason(holdReasonLabel(row.hold_reason)) });
  return marks;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Whole days since `iso` at `now` (epoch ms); undefined for none, unreadable or under a day. */
export function waitedDays(iso: string | null, now: number): number | undefined {
  const ms = iso === null ? NaN : Date.parse(iso);
  const days = Math.floor((now - ms) / DAY_MS);
  return days >= 1 ? days : undefined;
}

/** Whether the account may open a user's detail (user.list or user.lookup). */
export const canOpenUser = (access: { can(permission: string): boolean }): boolean =>
  access.can('user.list') || access.can('user.lookup');
/** The console address of a user's detail. */
export const userTarget = (userId: string): { pathname: string; search: string } => ({
  pathname: '/users',
  search: `?${new URLSearchParams({ user_id: userId })}`,
});

// ---- 打款队列【执行所选】（F1-08bb） -------------------------------------------------------------

/** POST adminCreatePayoutBatch (payout.execute, totp step-up, Idempotency-Key). */
export const PAYOUT_BATCHES_URL = '/admin/v1/payout-batches';
export type PayoutBatchRequest = Schema<'AdminPayoutBatchCreateRequest'>;
export type PayoutBatchResult = Schema<'AdminPayoutBatchResult'>;
export type PayoutBatchLeftItem = Schema<'AdminPayoutBatchLeftItem'>;

/** Only an APPROVED withdrawal (待执行) can be ticked, whatever batch it is on. */
export const canExecute = (row: WithdrawalRow): boolean => row.status === 'APPROVED';

const IN_FLIGHT = 40901;

/**
 * The server has settled a refusal of this operation (an HTTP 4xx business error other than
 * 40901): the same key would only get the same refusal, so the key may be dropped. A network
 * error, 40901, 5xx or anything else leaves the result unknown: false.
 */
export function isSettledRejection(cause: unknown): boolean {
  return (
    cause instanceof AdminApiError &&
    cause.kind === 'api' &&
    cause.code !== IN_FLIGHT &&
    cause.httpStatus >= 400 &&
    cause.httpStatus < 500
  );
}

/** Signed out, no permission, key bound to another body, too frequent. */
const SAYS_NOTHING: ReadonlySet<number> = new Set([10001, 10403, 20901, 42901]);

/**
 * Whether the answer to a resent submission settles it: a refusal judged before the idempotent
 * replay leaves the result of the earlier send as unknown as it was.
 */
export function settlesEarlier(cause: unknown): boolean {
  return (
    isSettledRejection(cause) && !(cause instanceof AdminApiError && SAYS_NOTHING.has(cause.code))
  );
}

// ---- 打款队列【录入企业支付宝余额】【录入运营账户余额】（F1-08bc） -------------------------------

/** POST adminCreatePayoutWatermark (fund.cash_entry, totp step-up, Idempotency-Key). */
export const WATERMARKS_URL = '/admin/v1/payout-watermarks';
/** The permission point of the balance entries (a super admin holds every point). */
export const CASH_ENTRY_PERMISSION = 'fund.cash_entry';
export type WatermarkChannel = Schema<'AdminPayoutWatermarkChannel'>;
export type WatermarkRequest = Schema<'AdminPayoutWatermarkCreateRequest'>;
/** AdminPayoutWatermarkCreateRequest.note maxLength (Unicode code points). */
export const WATERMARK_NOTE_MAX = 500;

// ---- 打款队列【暂停队列】【解除暂停】【解除通道暂停】（F1-08bd） ---------------------------------

/** GET adminListKillSwitches / PUT adminUpdateKillSwitch (totp step-up, CAS expected_version). */
export const KILL_SWITCHES_URL = '/admin/v1/kill-switches';
export const killSwitchUrl = (key: string): string =>
  `${KILL_SWITCHES_URL}/${encodeURIComponent(key)}`;
/** Either point may change payout.queue_paused and payout.channel_paused.* (super holds both). */
export const SWITCH_PERMISSIONS: readonly string[] = ['switch.payout', 'switch.all'];
/** AdminConfigReason maxLength (Unicode code points, sent as typed). */
export const SWITCH_REASON_MAX = 200;
/** The largest page_size of adminListKillSwitches. */
export const SWITCH_PAGE_SIZE = 200;
export const QUEUE_PAUSED_KEY = 'payout.queue_paused';
export const channelPausedKey = (channel: string): string => `payout.channel_paused.${channel}`;
export type KillSwitch = Schema<'AdminKillSwitch'>;
export type KillSwitchPage = Schema<'AdminKillSwitchPage'>;
export type KillSwitchUpdate = Schema<'AdminKillSwitchUpdateRequest'>;

// ---- 审核列表【批量手动打款】（F1-08al） ---------------------------------------------------------

/** POST adminBatchManualPaid (payout.manual_entry, totp step-up, Idempotency-Key). */
export const MANUAL_PAID_URL = `${LIST_URL}/batch-manual-paid`;
/** The permission point of 【批量手动打款】 (a super admin holds every point). */
export const MANUAL_ENTRY_PERMISSION = 'payout.manual_entry';
/** Only an APPROVED withdrawal (W8 starts there, BR-WDR-16) can be recorded as paid offline. */
export const canRecordPaid = (status: WithdrawalStatus): boolean => status === 'APPROVED';
/** W8 is not open to a WeChat withdrawal (BR-WDR-33 ⑧): it is only marked as skipped. */
export const manualPaidClosed = (row: WithdrawalRow): boolean => row.payout_channel === 'wechat';

const ISO_INPUT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/;

/**
 * A typed paid time: Beijing `YYYY-MM-DD HH:mm:ss`, or ISO 8601 with Z or an explicit offset
 * (surrounding blanks ignored). Gives the instant (epoch ms) and the ISO 8601 text to send, or
 * undefined when the shape or the calendar value is not valid. Nothing is filled in for the user.
 */
export function parsePaidAt(
  value: string,
): { readonly at: number; readonly iso: string } | undefined {
  const beijing = parseBeijingTime(value);
  if (beijing !== undefined) return { at: Date.parse(beijing), iso: beijing };
  const text = value.trim();
  const match = ISO_INPUT.exec(text);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  if (match[9] !== undefined && (Number(match[9]) > 23 || Number(match[10]) > 59)) return undefined;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
    return undefined;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  return { at, iso: new Date(at).toISOString() };
}

/** Descriptions with four columns; antd fills every breakpoint left out with its own default (3). */
export const FOUR_COLUMNS = { xs: 1, sm: 1, md: 2, lg: 2, xl: 4, xxl: 4 } as const;

type RiskFlag = WithdrawalDetail['risk_flags'][number];

/** The measured value of a risk flag: a hit, a share, or the flags that could not be computed. */
export function riskValue(flag: RiskFlag): string {
  if (typeof flag.value === 'boolean') return flag.value ? t.detail.riskHit : t.detail.riskMiss;
  if (Array.isArray(flag.value)) return t.joinList(flag.value.map((code) => riskLabel(code)));
  return percentOf(flag.value as number | null);
}

/** What stops or endangers a payout now, in plain sentences (empty: nothing does). */
export function blockersOf(overview: PayoutOverview): string[] {
  const alipay = overview.channels.find((channel) => channel.channel === 'alipay');
  const b = t.payouts.blockers;
  return [
    ...(overview.payout_enabled ? [] : [b.payoutOff]),
    ...(overview.queue_paused ? [b.queuePaused] : []),
    ...(overview.daily_sent_fen >= overview.daily_cap_fen ? [b.dailyCap] : []),
    ...(alipay === undefined || alipay.watermark !== null ? [] : [b.unentered]),
    // The conclusion is null with a balance entered: that balance is too old to be used.
    ...(alipay?.watermark != null && alipay.water_level === null ? [b.stale] : []),
    ...(alipay?.water_level === 'low' ? [b.low] : []),
  ];
}
