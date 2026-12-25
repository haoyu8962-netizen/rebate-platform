// 月结账单页的数据辅助：账单状态、批次状态、结算方式、批次类型、明细类型与结果的后台字典名
// （BR-TEXT-25，缺键显示编码）与标签颜色、后台金额（BR-TEXT-10，经 @couli/money，只用整数分）、
// 北京时间、筛选条件到查询参数、错误分类。这里不放文案。
import { addFen, formatYuanAdmin, parseFen } from '@couli/money';
import { admin_settle_bill_status, settle_batch_item_type, type Schema } from '@couli/contracts-ts';
import type { StatusColor } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { settleBillsTexts as t } from '../../texts/settle-bills.ts';

export type SettleBill = Schema<'AdminSettleBill'>;
export type SettleBillDetail = Schema<'AdminSettleBillDetail'>;
export type SettleBatch = Schema<'AdminSettleBatch'>;
export type SettleBatchItem = Schema<'AdminSettleBatchItem'>;
export type SettleBillStatus = Schema<'AdminSettleBillStatus'>;
export type SettleBatchStatus = Schema<'AdminSettleBatchStatus'>;
export type SettleBatchItemType = Schema<'AdminSettleBatchItemType'>;
export type SettleBatchItemResultFilter = Schema<'AdminSettleBatchItemResultFilterValue'>;

export const LIST_URL = '/admin/v1/settle-bills';
export const billUrl = (billId: string): string => `${LIST_URL}/${encodeURIComponent(billId)}`;
export const itemsUrl = (batchId: string): string =>
  `/admin/v1/settle-batches/${encodeURIComponent(batchId)}/items`;

/** page_size of the bill list and of the batch items (contract ≤ 200). */
export const PAGE_SIZE = 20;

export const BILL_STATUSES: readonly SettleBillStatus[] = admin_settle_bill_status;
export const ITEM_TYPES: readonly SettleBatchItemType[] = settle_batch_item_type;
/** The result filter: the three results, or pending = not executed yet (result null). */
export const ITEM_RESULTS: readonly SettleBatchItemResultFilter[] = [
  'credited',
  'skipped',
  'deferred',
  'pending',
];

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。
function dictLabel(enumName: string, code: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}

/** admin_dict.settle_bill.status.<code>, else the code. */
export const billStatusLabel = (code: string): string => dictLabel('settle_bill.status', code);
/** admin_dict.settle_batch.status.<code>, else the code. */
export const batchStatusLabel = (code: string): string => dictLabel('settle_batch.status', code);
/** admin_dict.settle_mode.<code>, else the code. */
export const settleModeLabel = (code: string): string => dictLabel('settle_mode', code);
/** admin_dict.settle_batch.kind.<code>, else the code. */
export const batchKindLabel = (code: string): string => dictLabel('settle_batch.kind', code);
/** admin_dict.settle_batch_item.item_type.<code>, else the code. */
export const itemTypeLabel = (code: string): string =>
  dictLabel('settle_batch_item.item_type', code);
/** admin_dict.settle_batch_item.result.<code> (pending = not executed), else the code. */
export const itemResultLabel = (code: string): string =>
  dictLabel('settle_batch_item.result', code);

interface StatusTone {
  readonly label: string;
  readonly color: StatusColor;
}

export const BILL_STATUS = {
  generating: { label: billStatusLabel('generating'), color: 'processing' },
  issued: { label: billStatusLabel('issued'), color: 'warning' },
  scheduled: { label: billStatusLabel('scheduled'), color: 'processing' },
  settling: { label: billStatusLabel('settling'), color: 'processing' },
  settled: { label: billStatusLabel('settled'), color: 'success' },
} satisfies Record<SettleBillStatus, StatusTone>;

export const BATCH_STATUS = {
  DRAFT: { label: batchStatusLabel('DRAFT'), color: 'warning' },
  CONFIRMED: { label: batchStatusLabel('CONFIRMED'), color: 'processing' },
  EXECUTING: { label: batchStatusLabel('EXECUTING'), color: 'processing' },
  PARTIAL: { label: batchStatusLabel('PARTIAL'), color: 'warning' },
  DONE: { label: batchStatusLabel('DONE'), color: 'success' },
  CANCELLED: { label: batchStatusLabel('CANCELLED'), color: 'default' },
} satisfies Record<SettleBatchStatus, StatusTone>;

/** Results of a batch item; `pending`: not executed yet (result null). */
export const ITEM_RESULT = {
  credited: { label: itemResultLabel('credited'), color: 'success' },
  skipped: { label: itemResultLabel('skipped'), color: 'default' },
  deferred: { label: itemResultLabel('deferred'), color: 'warning' },
  pending: { label: itemResultLabel('pending'), color: 'processing' },
} satisfies Record<SettleBatchItemResultFilter, StatusTone>;

/** admin_dict.beneficiary_role.<code>, else the code. */
export const roleLabel = (code: string): string => dictLabel('beneficiary_role', code);
/** admin_dict.platform.<code>, else the code. */
export function platformLabel(code: string): string {
  return dictLabel('platform', code);
}

/** An amount of the contract as fen; null stays null. */
export const fenOf = (fen: number | null): bigint | null => (fen === null ? null : parseFen(fen));

/** Admin amount (BR-TEXT-10: ¥, thousands, two decimals, minus sign kept); null shows the dash. */
export function money(fen: number | null): string {
  return fen === null ? componentsTexts.placeholder : formatYuanAdmin(parseFen(fen));
}

/**
 * 入账金额 of a batch item: a sub-order row never carries one (the contract keeps amount_fen null
 * there, the credit is on the beneficiary rows), so it reads 不适用; else the amount or 未入账.
 */
export function itemAmountText(row: Pick<SettleBatchItem, 'item_type' | 'amount_fen'>): string {
  if (row.item_type === 'order') return t.items.noBeneficiary;
  return row.amount_fen === null ? t.items.noAmount : money(row.amount_fen);
}

/** A count as given; null (still generating) shows the dash. */
export function count(value: number | null): string {
  return value === null ? componentsTexts.placeholder : String(value);
}

type PlatformNumbers = Readonly<Record<string, number>> | null;

/** One platform of a bill; a number the bill does not give for it is null. */
export interface PlatformRow {
  readonly platform: string;
  readonly orders: number | null;
  readonly commissionFen: number | null;
}

/** The per-platform split of a bill (empty while generating). */
export function platformRows(
  bill: Pick<SettleBill, 'platform_order_counts' | 'platform_settle_commission_totals'>,
): PlatformRow[] {
  const orders: PlatformNumbers = bill.platform_order_counts;
  const commissions: PlatformNumbers = bill.platform_settle_commission_totals;
  const platforms = new Set([...Object.keys(orders ?? {}), ...Object.keys(commissions ?? {})]);
  return [...platforms].map((platform) => ({
    platform,
    orders: orders?.[platform] ?? null,
    commissionFen: commissions?.[platform] ?? null,
  }));
}

/** Sub-orders of every platform; null while generating. */
export function orderTotal(values: PlatformNumbers): number | null {
  return values === null ? null : Object.values(values).reduce((sum, value) => sum + value, 0);
}

/** The amounts of every platform in fen; null while generating. */
export function fenTotal(values: PlatformNumbers): bigint | null {
  if (values === null) return null;
  return Object.values(values).reduce((sum, value) => addFen(sum, parseFen(value)), 0n);
}

/** Sub-orders of `batches` together. */
export const batchOrderTotal = (batches: readonly SettleBatch[]): number =>
  batches.reduce((sum, batch) => sum + batch.order_count, 0);

/** How far the sub-orders of a batch are; undefined while it waits for confirmation. */
export function batchProgress(batch: SettleBatch): string | undefined {
  if (batch.status === 'DRAFT' || batch.status === 'CANCELLED') return undefined;
  const { credited, skipped, pending } = batch.item_counts.order;
  return t.detail.progress(credited, skipped, pending);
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

/** 时:分:秒 of instant `ms` in Beijing (the time part of beijingTime). */
export function beijingClockTime(ms: number): string {
  return beijingTime(new Date(ms).toISOString()).slice(-8);
}

/** Applied list conditions (what the last 【查询】 sent). */
export interface Filters {
  readonly billFrom?: string;
  readonly billTo?: string;
  readonly status?: SettleBillStatus;
  /** 「待确认」 on: awaiting_confirm=true (CT-24zzj); off leaves the parameter out. */
  readonly awaitingConfirm?: true;
}

/** Draft of the filter form (months as typed). */
export interface Draft {
  readonly billFrom: string;
  readonly billTo: string;
  readonly status: SettleBillStatus | undefined;
  readonly awaitingConfirm: boolean;
}

export const EMPTY_DRAFT: Draft = {
  billFrom: '',
  billTo: '',
  status: undefined,
  awaitingConfirm: false,
};

/** The address parameter of the 「待确认」 filter (workbench card settle_bill_pending, D10-1402). */
export const AWAITING_PARAM = 'awaiting_confirm';

/** 「待确认」 is on in the address (?awaiting_confirm=true). */
export const awaitingInSearch = (search: string): boolean =>
  new URLSearchParams(search).get(AWAITING_PARAM) === 'true';

/** The address search with awaiting_confirm=true set (on) or removed (off), others kept. */
export function searchWithAwaiting(search: string, on: boolean): string {
  const params = new URLSearchParams(search);
  if (on) params.set(AWAITING_PARAM, 'true');
  else params.delete(AWAITING_PARAM);
  const next = params.toString();
  return next === '' ? '' : `?${next}`;
}

const MONTH = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

export interface DraftErrors {
  readonly billFrom?: string;
  readonly billTo?: string;
}

/** Checks the draft before sending (YYYY-MM, from ≤ to, as the server does). */
export function checkDraft(draft: Draft): { filters: Filters } | { errors: DraftErrors } {
  const from = draft.billFrom.trim();
  const to = draft.billTo.trim();
  const errors: { billFrom?: string; billTo?: string } = {};
  if (from !== '' && !MONTH.test(from)) errors.billFrom = t.filter.monthInvalid;
  if (to !== '' && !MONTH.test(to)) errors.billTo = t.filter.monthInvalid;
  if (errors.billFrom === undefined && errors.billTo === undefined && from !== '' && to !== '')
    if (from > to) {
      errors.billFrom = t.filter.monthRange;
      errors.billTo = t.filter.monthRange;
    }
  if (errors.billFrom !== undefined || errors.billTo !== undefined) return { errors };
  return {
    filters: {
      ...(from === '' ? {} : { billFrom: from }),
      ...(to === '' ? {} : { billTo: to }),
      ...(draft.status === undefined ? {} : { status: draft.status }),
      ...(draft.awaitingConfirm ? { awaitingConfirm: true as const } : {}),
    },
  };
}

/**
 * The conditions and page a list address gives (后台体验 X-1): invalid values are left out; months
 * that do not pass checkDraft drop every condition but 「待确认」.
 */
export function listStart(values: Readonly<Record<string, string>>): {
  readonly draft: Draft;
  readonly filters: Filters;
  readonly page: number;
} {
  const status = BILL_STATUSES.find((item) => item === values['status']);
  const draft: Draft = {
    billFrom: values['bill_from'] ?? '',
    billTo: values['bill_to'] ?? '',
    status,
    awaitingConfirm: values[AWAITING_PARAM] === 'true',
  };
  const checked = checkDraft(draft);
  if ('errors' in checked) {
    const awaiting = draft.awaitingConfirm;
    return {
      draft: { ...EMPTY_DRAFT, awaitingConfirm: awaiting },
      filters: awaiting ? { awaitingConfirm: true } : {},
      page: 1,
    };
  }
  const page = Number(values['page']);
  return { draft, filters: checked.filters, page: Number.isInteger(page) && page > 1 ? page : 1 };
}

/** The draft gives other conditions than the applied ones (an unusable draft does too). */
export function draftDiffers(draft: Draft, applied: Filters): boolean {
  const checked = checkDraft(draft);
  if ('errors' in checked) return true;
  const { filters } = checked;
  return (
    filters.billFrom !== applied.billFrom ||
    filters.billTo !== applied.billTo ||
    filters.status !== applied.status ||
    filters.awaitingConfirm !== applied.awaitingConfirm
  );
}

/** Query parameters of listAdminSettleBills for a page under `filters`. */
export function listQuery(filters: Filters, page: number): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.billFrom === undefined ? {} : { bill_from: filters.billFrom }),
    ...(filters.billTo === undefined ? {} : { bill_to: filters.billTo }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.awaitingConfirm === true ? { [AWAITING_PARAM]: 'true' } : {}),
  };
}

/** Applied batch item conditions. */
export interface ItemFilters {
  readonly itemType?: SettleBatchItemType;
  readonly result?: SettleBatchItemResultFilter;
}

/** Query parameters of listAdminSettleBatchItems for a page under `filters`. */
export function itemsQuery(filters: ItemFilters, page: number): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.itemType === undefined ? {} : { item_type: filters.itemType }),
    ...(filters.result === undefined ? {} : { result: filters.result }),
  };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

// ---- writes (F1-08db, CT-24zd) -------------------------------------------------------------

export const confirmUrl = (billId: string): string => `${billUrl(billId)}/confirm`;
export const supplementUrl = (billId: string): string => `${billUrl(billId)}/supplement-batches`;
export type BatchWrite = 'cancel-schedule' | 'reject' | 'resume';
export const batchWriteUrl = (batchId: string, action: BatchWrite): string =>
  `/admin/v1/settle-batches/${encodeURIComponent(batchId)}/${action}`;

/**
 * F1-08cy: after a successful write the page waits for the bill read of sequence `waiting` (or a
 * later one). A read of sequence `seq` that comes back ends the wait only when it is that read or
 * a later one; an older read coming back late leaves it as it is.
 */
export function refreshWaitAfter(waiting: number | undefined, seq: number): number | undefined {
  return waiting !== undefined && seq >= waiting ? undefined : waiting;
}

export type ConfirmRequest = Schema<'AdminSettleBillConfirmRequest'>;
export type SupplementResult = Schema<'AdminSettleSupplement'>;
export type PlatformCode = Schema<'AdminSettleSupplementRequest'>['platform'];

/** The DRAFT batches of the bill, every round included (BR-FUND-04 ⑥, D10-444). */
export const draftBatches = (bill: SettleBillDetail): SettleBatch[] =>
  (bill.batches as SettleBatch[]).filter((batch) => batch.status === 'DRAFT');

/** expected_batches of a confirmation: every DRAFT batch with its row_version. */
export function expectedBatches(bill: SettleBillDetail): ConfirmRequest['expected_batches'] {
  return draftBatches(bill).map((batch) => ({
    batch_id: batch.batch_id,
    expected_row_version: batch.row_version,
  }));
}

/** Only a CONFIRMED batch set to SCHEDULED that has not started can be cancelled (SB3). */
export const canCancelSchedule = (batch: SettleBatch): boolean =>
  batch.status === 'CONFIRMED' && batch.settle_mode === 'SCHEDULED' && batch.started_at === null;

/** The platforms a supplement launch may name: those of the bill-day result. */
export const billPlatforms = (bill: SettleBillDetail): PlatformCode[] =>
  Object.keys(bill.platform_order_counts ?? {}) as PlatformCode[];

/** A supplement launch is offered once the bill is out and no batch waits (pending_draft). */
export const canLaunchSupplement = (bill: SettleBillDetail): boolean =>
  bill.status !== 'generating' &&
  billPlatforms(bill).length > 0 &&
  !bill.batches.some((batch) => batch.status === 'DRAFT');

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A datetime-local value read as Beijing wall-clock time, as an ISO date-time with +08:00. */
export function beijingIso(local: string): string | undefined {
  const match = LOCAL_TIME.exec(local.trim());
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second ?? '00'}+08:00`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

/** A new Idempotency-Key for one supplement dialog. */
export function newRequestKey(): string {
  return globalThis.crypto.randomUUID();
}

/** data.fields of a 20001. */
export function fieldsOf(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields.filter((field): field is string => typeof field === 'string');
  return [];
}

/** data.reason of an error. */
export function reasonOf(cause: unknown): string | undefined {
  if (!(cause instanceof AdminApiError)) return undefined;
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'reason' in data)
    return typeof data.reason === 'string' ? data.reason : undefined;
  return undefined;
}
