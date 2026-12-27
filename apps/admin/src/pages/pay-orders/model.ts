// 支付单页的数据辅助：支付单状态、渠道、业务类型、退款状态与原因码、渠道请求类型与结果、异常收款
// 状态、R4 差错类型与状态的后台字典名（BR-TEXT-25，缺键显示编码）、后台金额（BR-TEXT-10，经
// @couli/money，只用整数分）、北京时间、筛选条件到查询参数、错误分类；F1-13b 加原路退款的可退金额
// （BR-PAY-06 ③，bigint 分，经 @couli/money）、元输入到分、写接口地址与幂等键。这里不放文案。
import {
  addFen,
  fenToJsonNumber,
  formatYuanAdmin,
  parseFen,
  subFen,
  yuanStrToFen,
} from '@couli/money';
import {
  errorCodes,
  pay_channel,
  pay_order_status,
  pay_refund_reason,
  pay_refund_status,
  pay_refund_target_type,
  recon_diff_status,
  type Schema,
} from '@couli/contracts-ts';
import type { StatusColor } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { dictName } from '../../providers/dict/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { payOrdersTexts as t } from '../../texts/pay-orders.ts';

export type PayOrder = Schema<'AdminPayOrder'>;
export type PayOrderDetail = Schema<'AdminPayOrderDetail'>;
export type PayRefund = Schema<'AdminPayRefund'>;
export type QueryAttempt = Schema<'AdminPayQueryAttempt'>;
export type PayAnomaly = Schema<'AdminPayAnomaly'>;
export type PayReconDiff = Schema<'AdminPayReconDiff'>;
export type PayOrderStatus = Schema<'AdminPayOrderStatus'>;
export type PayChannel = Schema<'AdminPayChannel'>;
export type PayReconDiffType = Schema<'AdminPayReconDiffType'>;
export type ReconDiffStatus = Schema<'AdminReconDiffStatus'>;
export type PayRefundReason = Schema<'AdminPayRefundReason'>;
export type PayRefundStatus = Schema<'AdminPayRefundStatus'>;
export type PayRefundTargetType = Schema<'AdminPayRefundTargetType'>;
export type PayRefundCreateRequest = Schema<'AdminPayRefundCreateRequest'>;
export type PayOrderResolveRequest = Schema<'AdminPayOrderResolveRequest'>;
export type PayOrderResolveResult = Schema<'AdminPayOrderResolveResult'>;

export const ORDERS_URL = '/admin/v1/pay-orders';
export const ANOMALIES_URL = '/admin/v1/pay-anomalies';
export const DIFFS_URL = '/admin/v1/pay-recon-diffs';
/** GET listAdminPayRefunds. */
export const REFUNDS_URL = '/admin/v1/pay-refunds';
/** GET getAdminPayRefund. */
export const refundUrl = (payRefundId: string): string =>
  `${REFUNDS_URL}/${encodeURIComponent(payRefundId)}`;
export const orderUrl = (payOrderId: string): string =>
  `${ORDERS_URL}/${encodeURIComponent(payOrderId)}`;

/** POST createAdminPayRefund. */
export const orderRefundUrl = (payOrderId: string): string => `${orderUrl(payOrderId)}/refunds`;
/** POST resolveAdminPayOrder. */
export const orderResolveUrl = (payOrderId: string): string => `${orderUrl(payOrderId)}/resolve`;
/** POST createAdminPayAnomalyRefund. */
export const anomalyRefundUrl = (payAnomalyId: string): string =>
  `${ANOMALIES_URL}/${encodeURIComponent(payAnomalyId)}/refunds`;

/** The fixed body of 【立即查询】 (contract: only these values). */
export const RESOLVE_BODY: PayOrderResolveRequest = {
  expected_status: 'PENDING',
  action: 'query_and_settle',
};

/** pay_refund_reason, in its contract order. */
export const REFUND_REASONS: readonly PayRefundReason[] = pay_refund_reason;
/** pay_refund_status and pay_refund_target_type, in their contract order. */
export const REFUND_STATUSES: readonly PayRefundStatus[] = pay_refund_status;
export const REFUND_TARGETS: readonly PayRefundTargetType[] = pay_refund_target_type;
/** note of AdminPayRefundCreateRequest: at most 200 characters. */
export const REFUND_NOTE_MAX = 200;

/** page_size of the four lists (contract ≤ 200). */
export const PAGE_SIZE = 20;

export const ORDER_STATUSES: readonly PayOrderStatus[] = pay_order_status;
export const CHANNELS: readonly PayChannel[] = pay_channel;
/** The two R4 types (AdminPayReconDiffType). */
export const DIFF_TYPES: readonly PayReconDiffType[] = ['pay_mismatch', 'pay_anomaly'];
export const DIFF_STATUSES: readonly ReconDiffStatus[] = recon_diff_status;

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。
function dictLabel(enumName: string, code: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}

/** admin_dict.pay_order_status.<code>, else the code. */
export const orderStatusLabel = (code: string): string => dictLabel('pay_order_status', code);
/** admin_dict.pay_channel.<code>, else the code. */
export const channelLabel = (code: string): string => dictLabel('pay_channel', code);
/** admin_dict.pay_biz_type.<code> (no rows yet), else the code. */
export const bizTypeLabel = (code: string): string => dictLabel('pay_biz_type', code);
/** admin_dict.pay_refund_status.<code>, else the code. */
export const refundStatusLabel = (code: string): string => dictLabel('pay_refund_status', code);
/** admin_dict.pay_refund_reason.<code>, else the code. */
export const refundReasonLabel = (code: string): string => dictLabel('pay_refund_reason', code);
/** admin_dict.pay_refund_target_type.<code>, else the code. */
export const refundTargetLabel = (code: string): string =>
  dictLabel('pay_refund_target_type', code);
/** admin_dict.pay_query_attempt_kind.<code>, else the code. */
export const attemptKindLabel = (code: string): string => dictLabel('pay_query_attempt_kind', code);
/** admin_dict.pay_query_attempt_result.<code>, else the code. */
export const attemptResultLabel = (code: string): string =>
  dictLabel('pay_query_attempt_result', code);
/** admin_dict.pay_anomaly_status.<code>, else the code. */
export const anomalyStatusLabel = (code: string): string => dictLabel('pay_anomaly_status', code);
/** admin_dict.recon_diff_type.<code>, else the code. */
export const diffTypeLabel = (code: string): string => dictLabel('recon_diff_type', code);
/** admin_dict.recon_diff_status.<code>, else the code. */
export const diffStatusLabel = (code: string): string => dictLabel('recon_diff_status', code);

interface StatusTone {
  readonly label: string;
  readonly color: StatusColor;
}
/** Tag of a pay order's status (后台界面标准 §8), as the three below. */
export const ORDER_STATUS = {
  PENDING: { label: orderStatusLabel('PENDING'), color: 'processing' },
  PAID: { label: orderStatusLabel('PAID'), color: 'success' },
  CLOSED: { label: orderStatusLabel('CLOSED'), color: 'default' },
} satisfies Record<PayOrderStatus, StatusTone>;
export const REFUND_STATUS = {
  PROCESSING: { label: refundStatusLabel('PROCESSING'), color: 'processing' },
  SUCCESS: { label: refundStatusLabel('SUCCESS'), color: 'success' },
  FAILED: { label: refundStatusLabel('FAILED'), color: 'error' },
} satisfies Record<PayRefund['status'], StatusTone>;
/** A plain string in the contract: any other value shows its code in the neutral colour. */
export const ANOMALY_STATUS: Readonly<Partial<Record<string, StatusTone>>> = {
  open: { label: anomalyStatusLabel('open'), color: 'warning' },
  refunded: { label: anomalyStatusLabel('refunded'), color: 'success' },
  closed: { label: anomalyStatusLabel('closed'), color: 'default' },
};

export const fenOf = (value: number): bigint => parseFen(value);

/** Admin amount (BR-TEXT-10: ¥, thousands, two decimals, minus sign kept). */
export function money(fen: number): string {
  return formatYuanAdmin(parseFen(fen));
}

/** A value as given; null or empty shows the dash. */
export function orDash(value: string | null | undefined): string {
  return value === null || value === undefined || value === ''
    ? componentsTexts.placeholder
    : value;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const two = (value: number): string => String(value).padStart(2, '0');

/** YYYY-MM-DD HH:mm:ss in Beijing; null shows the dash, unreadable input is shown as is. */
export function beijingTime(iso: string | null): string {
  if (iso === null) return componentsTexts.placeholder;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms + BEIJING_OFFSET_MS);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
}

/** The refund state derived from refunded_fen (the status itself never changes, BR-PAY-06 ③). */
export function refundState(row: PayOrder): 'none' | 'partly' | 'fully' {
  if (row.refunded_fen <= 0) return 'none';
  return row.refunded_fen >= row.amount_fen ? 'fully' : 'partly';
}

// ---- pay order filters -------------------------------------------------------------------

/** Applied pay order conditions (what the last 【查询】 sent). */
export interface OrderFilters {
  readonly status?: PayOrderStatus;
  readonly payChannel?: PayChannel;
  readonly needsManual?: boolean;
  readonly outTradeNo?: string;
  readonly userId?: string;
}

/** Draft of the pay order filter form. */
export interface OrderDraft {
  readonly status: PayOrderStatus | undefined;
  readonly payChannel: PayChannel | undefined;
  readonly needsManual: boolean | undefined;
  readonly outTradeNo: string;
  readonly userId: string;
}

export const EMPTY_ORDER_DRAFT: OrderDraft = {
  status: undefined,
  payChannel: undefined,
  needsManual: undefined,
  outTradeNo: '',
  userId: '',
};

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks the draft before sending (user_id is a whole id, as the server checks). */
export function checkOrderDraft(
  draft: OrderDraft,
): { filters: OrderFilters } | { userError: string } {
  const outTradeNo = draft.outTradeNo.trim().slice(0, 64);
  const userId = draft.userId.trim();
  if (userId !== '' && !UUID.test(userId)) return { userError: t.orders.filter.userInvalid };
  return {
    filters: {
      ...(draft.status === undefined ? {} : { status: draft.status }),
      ...(draft.payChannel === undefined ? {} : { payChannel: draft.payChannel }),
      ...(draft.needsManual === undefined ? {} : { needsManual: draft.needsManual }),
      ...(outTradeNo === '' ? {} : { outTradeNo }),
      ...(userId === '' ? {} : { userId }),
    },
  };
}

/** The draft would send something else than the applied `filters`. */
export function orderDraftDiffers(draft: OrderDraft, filters: OrderFilters): boolean {
  return (
    draft.status !== filters.status ||
    draft.payChannel !== filters.payChannel ||
    draft.needsManual !== filters.needsManual ||
    draft.outTradeNo.trim() !== (filters.outTradeNo ?? '') ||
    draft.userId.trim() !== (filters.userId ?? '')
  );
}

/** Filter parameters of listAdminPayOrders (paging is added by the read). */
export function orderParams(filters: OrderFilters): Record<string, string> {
  return {
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.payChannel === undefined ? {} : { pay_channel: filters.payChannel }),
    ...(filters.needsManual === undefined ? {} : { needs_manual: String(filters.needsManual) }),
    ...(filters.outTradeNo === undefined ? {} : { out_trade_no: filters.outTradeNo }),
    ...(filters.userId === undefined ? {} : { user_id: filters.userId }),
  };
}

// ---- anomaly and difference filters --------------------------------------------------------

export interface AnomalyFilters {
  readonly payChannel?: PayChannel;
}

/** Filter parameters of listAdminPayAnomalies (paging is added by the read). */
export function anomalyParams(filters: AnomalyFilters): Record<string, string> {
  return {
    ...(filters.payChannel === undefined ? {} : { pay_channel: filters.payChannel }),
  };
}

export interface DiffFilters {
  readonly type?: PayReconDiffType;
  readonly status?: ReconDiffStatus;
}

/** Filter parameters of listAdminPayReconDiffs (paging is added by the read). */
export function diffParams(filters: DiffFilters): Record<string, string> {
  return {
    ...(filters.type === undefined ? {} : { type: filters.type }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
  };
}

export interface RefundFilters {
  readonly status?: PayRefundStatus;
  readonly targetType?: PayRefundTargetType;
  readonly reason?: PayRefundReason;
}

/** Filter parameters of listAdminPayRefunds (paging is added by the read). */
export function refundParams(filters: RefundFilters): Record<string, string> {
  return {
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.targetType === undefined ? {} : { target_type: filters.targetType }),
    ...(filters.reason === undefined ? {} : { reason_code: filters.reason }),
  };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** data.fields of a 20001 answer (empty otherwise). */
export function rejectedFields(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError) || cause.code !== 20001) return [];
  const data: unknown = cause.data;
  if (typeof data !== 'object' || data === null) return [];
  const fields: unknown = (data as Record<string, unknown>)['fields'];
  return Array.isArray(fields)
    ? fields.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Business codes that settle nothing about a write (BR-PAY-06 细则「后台没有拿到明确答复时」):
 * 20901 the key was already sent with another body, 40901 the request is still being handled,
 * 50001 server error, 50401 a dependency timed out.
 */
const UNSETTLED_CODES: ReadonlySet<number> = new Set([20901, 40901, 50001, 50401]);

/**
 * The one test of this page for a write (a refund, 【立即查询】) that got no definite answer: it may
 * have taken effect. Unknown: the codes above; no answer (network, timeout); an answer that cannot
 * be read, code 0 without HTTP 200 included; HTTP 5xx whose code is not a registered one. Any other
 * business code means what 08 §13.11 says, whatever its HTTP status, and a request that was never
 * sent changed nothing.
 */
export function outcomeUnknown(cause: unknown): boolean {
  if (!(cause instanceof AdminApiError) || cause.kind !== 'api') return writeOutcomeUnknown(cause);
  return (
    UNSETTLED_CODES.has(cause.code) ||
    (cause.httpStatus >= 500 && !Object.hasOwn(errorCodes, cause.code))
  );
}

/** What one refund submit asked for: its accepted answer is the refund of exactly this. */
export interface RefundSent {
  readonly targetType: PayRefund['target_type'];
  readonly targetId: string;
  readonly amountFen: number;
}

const KNOWN_REFUND_STATUSES: ReadonlySet<unknown> = new Set(REFUND_STATUSES);

/**
 * The accepted answer of the refund `sent`: a refund with its id and number, a known status, and
 * the target and amount that were sent. Anything else is an answer that cannot be read.
 */
export function isRefundAnswer(data: unknown, sent: RefundSent): data is PayRefund {
  if (typeof data !== 'object' || data === null) return false;
  const refund = data as Record<string, unknown>;
  const named = (key: string) => typeof refund[key] === 'string' && refund[key] !== '';
  return (
    named('pay_refund_id') &&
    named('out_refund_no') &&
    KNOWN_REFUND_STATUSES.has(refund['status']) &&
    refund['target_type'] === sent.targetType &&
    refund['target_id'] === sent.targetId &&
    refund['amount_fen'] === sent.amountFen
  );
}

/**
 * The page of the result-unknown marker (components/unknown-marker) of one anomaly's refund
 * submits: one per anomaly, so it only speaks of that payment.
 */
export function anomalyMarkerPage(payAnomalyId: string): string {
  return `pay-anomalies/${payAnomalyId}`;
}

/** A new Idempotency-Key for one refund dialog (kept for every retry inside it). */
export function newRequestKey(): string {
  return globalThis.crypto.randomUUID();
}

// ---- refunds (BR-PAY-06) -------------------------------------------------------------------

/** The JSON integer of a fen amount (amount_fen of a request). */
export function fenToNumber(fen: bigint): number {
  return fenToJsonNumber(fen);
}

/** Admin amount of a bigint fen value. */
export function moneyOf(fen: bigint): string {
  return formatYuanAdmin(fen);
}

/**
 * Refundable fen of a pay order: amount − SUCCESS − PROCESSING refunds (FAILED ones hold
 * nothing, BR-PAY-06 ③). Never below zero.
 */
export function orderRefundable(order: PayOrder, refunds: readonly PayRefund[]): bigint {
  let used = 0n;
  for (const refund of refunds)
    if (refund.status === 'SUCCESS' || refund.status === 'PROCESSING')
      used = addFen(used, parseFen(refund.amount_fen));
  const left = subFen(parseFen(order.amount_fen), used);
  return left > 0n ? left : 0n;
}

/**
 * Refundable fen of an anomaly as its list row shows it: received − successfully refunded (the
 * row does not carry processing refunds; the server checks those). Never below zero.
 */
export function anomalyRefundable(row: PayAnomaly): bigint {
  const left = subFen(parseFen(row.amount_fen), parseFen(row.refunded_fen));
  return left > 0n ? left : 0n;
}

const YUAN_INPUT = /^[0-9]+(?:\.[0-9]{1,2})?$/;

/**
 * The typed yuan amount in fen: a plain positive number with at most two decimals (no sign, no
 * exponent, nothing below one fen); anything else is 'invalid', blank is 'empty'.
 */
export function parseRefundAmount(text: string): bigint | 'empty' | 'invalid' {
  const trimmed = text.trim();
  if (trimmed === '') return 'empty';
  if (!YUAN_INPUT.test(trimmed)) return 'invalid';
  try {
    const fen = yuanStrToFen(trimmed);
    return fen > 0n ? fen : 'invalid';
  } catch {
    return 'invalid';
  }
}

// ---- list address (后台体验 X-1) ------------------------------------------------------------

/** The tabs of the page; the first is the default (left out of the address). */
export const PAY_TABS = ['orders', 'anomalies', 'refund', 'recon'] as const;
export type PayTab = (typeof PAY_TABS)[number];

/** The tab an address names, else the first. */
export const tabFrom = (value: string | undefined): PayTab =>
  PAY_TABS.find((tab) => tab === value) ?? 'orders';

/** A page number from the address: a whole number above 1, else 1. */
export function pageFrom(value: string | undefined): number {
  const page = Number(value);
  return Number.isInteger(page) && page > 1 ? page : 1;
}

/** The page as written to the address: page 1 is the default and left out. */
export const pageParam = (page: number): string | undefined =>
  page === 1 ? undefined : String(page);

/** The address parameters of the 「支付单」 tab. */
export const ORDER_KEYS = [
  'status',
  'pay_channel',
  'needs_manual',
  'out_trade_no',
  'user_id',
  'page',
] as const;

/** The pay order conditions and page an address gives; a user that is not an id drops them all. */
export function orderStart(values: Readonly<Record<string, string>>): {
  readonly draft: OrderDraft;
  readonly filters: OrderFilters;
  readonly page: number;
} {
  const manual = values['needs_manual'];
  const draft: OrderDraft = {
    status: ORDER_STATUSES.find((item) => item === values['status']),
    payChannel: CHANNELS.find((item) => item === values['pay_channel']),
    needsManual: manual === 'true' ? true : manual === 'false' ? false : undefined,
    outTradeNo: values['out_trade_no'] ?? '',
    userId: values['user_id'] ?? '',
  };
  const checked = checkOrderDraft(draft);
  if ('userError' in checked) return { draft: EMPTY_ORDER_DRAFT, filters: {}, page: 1 };
  return { draft, filters: checked.filters, page: pageFrom(values['page']) };
}

/** The address parameters of the 「异常收款」 tab. */
export const ANOMALY_KEYS = ['anomaly_channel', 'anomaly_page'] as const;

/** The address parameters of the 「收款对账」 tab. */
export const DIFF_KEYS = ['diff_type', 'diff_status', 'diff_page'] as const;

/** The address parameters of the 「退款单」 tab. */
export const REFUND_KEYS = [
  'refund_status',
  'refund_target',
  'refund_reason',
  'refund_page',
] as const;
