// 差错单页的数据辅助：R1–R3 的类型 / 来源 / 状态取值与后台字典名（BR-TEXT-25，字典缺键时类型名取
// texts/recon.ts，再缺显示编码）、黑名单差错单的订单与命中维度（F1-08ec）、详情抽屉的操作入口判定与
// 联盟对账不一致的订单关联拆分（F1-08ef）、【确认恢复】失败的分类（F1-08ef，D10-1731）、
// 后台金额（BR-TEXT-10，经 @couli/money，只用整数分）、北京时间、筛选条件到查询参数、错误分类。
// 这里不放文案。
import { formatYuanAdmin, parseFen } from '@couli/money';
import { recon_diff_status, type Schema } from '@couli/contracts-ts';
import type { StatusColor } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { PLATFORMS } from '../orders/model.ts';
import { reconTexts as t } from '../../texts/recon.ts';

export type ReconDiff = Schema<'AdminReconDiff'>;
export type ReconDiffDetail = Schema<'AdminReconDiffDetail'>;
export type ReconDiffType = Schema<'AdminReconDiffType'>;
export type ReconDiffSource = Schema<'AdminReconDiffSource'>;
export type ReconDiffStatus = Schema<'AdminReconDiffStatus'>;

/** page_size of the list (contract ≤ 200). */
export const PAGE_SIZE = 20;
/** Close reason: 1–200 characters after trimming (AdminReconDiffCloseRequest). */
export const REASON_MAX = 200;
/** Write-off note: optional, 1–200 characters after trimming (AdminReconDiffWriteOffRequest). */
export const NOTE_MAX = 200;
/**
 * Characters of a note or reason as the contract counts them: Unicode code points after trimming
 * (an extension-B character such as 𠮷 is one character, two UTF-16 units).
 */
export const noteLength = (note: string): number => Array.from(note.trim()).length;
/** The step-up endpoint (totp tier for payout.execute). */
export const STEP_UP_URL = '/admin/v1/auth/step-up';

/** The ten R1–R3 types (AdminReconDiffType; the R4 types stay on the pay-order page). */
export const TYPES: readonly ReconDiffType[] = [
  'union_mismatch',
  'channel_mismatch',
  'ledger_mismatch',
  'platform_restore',
  'month_end_unbalanced',
  'settle_amount_mismatch',
  'settle_missing',
  'appeal_restore',
  'estimate_changed_after_credit',
  'blacklist_after_credit',
];
export const SOURCES: readonly ReconDiffSource[] = ['R1', 'R2', 'R3'];
export const STATUSES: readonly ReconDiffStatus[] = recon_diff_status;

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。
function dictLabel(enumName: string, code: string, fallback: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : fallback;
}

/** An internal id; ref_id may also hold a month or a platform order number. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** admin_dict.recon_diff_type.<code>, else the code. */
export const typeLabel = (code: string): string => dictLabel('recon_diff_type', code, code);
/** admin_dict.recon_diffs.source.<code>, else the code. */
export const sourceLabel = (code: string): string => dictLabel('recon_diffs.source', code, code);
/** admin_dict.recon_diff_status.<code>, else the code. */
export const statusLabel = (code: string): string => dictLabel('recon_diff_status', code, code);

interface StatusTone {
  readonly label: string;
  readonly color: StatusColor;
}
/** Tag of a difference's status (后台界面标准 §8). */
export const DIFF_STATUS = {
  open: { label: statusLabel('open'), color: 'warning' },
  processing: { label: statusLabel('processing'), color: 'processing' },
  adjusted: { label: statusLabel('adjusted'), color: 'success' },
  written_off: { label: statusLabel('written_off'), color: 'success' },
  closed: { label: statusLabel('closed'), color: 'default' },
} satisfies Record<ReconDiffStatus, StatusTone>;

/** What ref_type names; the code of an unlisted one is for the hover title. */
export const refTypeLabel = (code: string): string =>
  Object.hasOwn(t.refTypes, code) ? (t.refTypes[code] ?? t.otherRef) : t.otherRef;

/** Only open / processing differences can be closed (closeAdminReconDiff). */
export const closable = (status: ReconDiffStatus): boolean =>
  status === 'open' || status === 'processing';

/**
 * 【核销】 (writeOffAdminReconDiff, W11 by the bill line): R2 differences still open / processing.
 * payout.execute is checked by the caller.
 */
export const writableOff = (item: { source: string; status: ReconDiffStatus }): boolean =>
  item.source === 'R2' && closable(item.status);

/** The difference type 【确认扣回】 applies to (CT-24zzf). */
export const BLACKLIST_TYPE = 'blacklist_after_credit';

/**
 * 【确认扣回】 (blacklistClawbackAdminReconDiff): blacklist_after_credit differences still open /
 * processing. order.blacklist_clawback is checked by the caller.
 */
export const clawable = (item: { type: string; status: ReconDiffStatus }): boolean =>
  item.type === BLACKLIST_TYPE && closable(item.status);

const BLACKLIST_MARK = '#BLACKLIST#';

/** The order_key part of a blacklist difference's ref_id (`{order_key}#BLACKLIST#{dimensions}`). */
export function blacklistOrderKey(ref: string): string {
  const at = ref.indexOf(BLACKLIST_MARK);
  return at < 0 ? ref : ref.slice(0, at);
}

/** The hit dimensions: resolution.dimensions, else the part of ref_id after `#BLACKLIST#`. */
export function blacklistDimensions(item: {
  ref_id: string;
  resolution?: unknown;
}): readonly string[] {
  const resolution = item.resolution;
  if (typeof resolution === 'object' && resolution !== null && !Array.isArray(resolution)) {
    const listed: unknown = (resolution as Record<string, unknown>)['dimensions'];
    if (Array.isArray(listed)) {
      const names = listed.filter((entry): entry is string => typeof entry === 'string');
      if (names.length > 0) return names;
    }
  }
  const at = item.ref_id.indexOf(BLACKLIST_MARK);
  if (at < 0) return [];
  return item.ref_id
    .slice(at + BLACKLIST_MARK.length)
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/** The order of an order-linked ref_id that carries more after a `#` (an event, dimensions). */
export function compoundOrderKey(item: { ref_type: string; ref_id: string }): string | undefined {
  const at = item.ref_type === 'order' ? item.ref_id.indexOf('#') : -1;
  return at > 0 ? item.ref_id.slice(0, at) : undefined;
}

/** Console name of a blacklist dimension, else the code. */
export const dimensionLabel = (code: string): string =>
  Object.hasOwn(t.dimensions, code) ? (t.dimensions[code] ?? code) : code;

/** The two data.reason values of a refused clawback (20001, data.fields=[recon_diff_id]). */
export const CLAWBACK_REASONS = [
  'blacklist_clawback_not_supported',
  'blacklist_clawback_disabled',
] as const;
export type ClawbackReason = (typeof CLAWBACK_REASONS)[number];

/** `data.reason` of a 20001 refusing the clawback, when it is one of the two known values. */
export function clawbackReason(cause: unknown): ClawbackReason | undefined {
  if (codeOf(cause) !== 20001) return undefined;
  const reason = dataOf(cause)?.['reason'];
  return CLAWBACK_REASONS.find((item) => item === reason);
}

/** The five data.reason values of the W11 guard (20001, data.fields=[recon_diff_id]). */
export const GUARD_REASONS = [
  'not_payer_side_case',
  'writeoff_disabled',
  'withdrawal_not_returned',
  'transfer_attempts_mismatch',
  'amount_mismatch',
] as const;
export type GuardReason = (typeof GUARD_REASONS)[number];

function dataOf(cause: unknown): Record<string, unknown> | undefined {
  if (!(cause instanceof AdminApiError)) return undefined;
  const data: unknown = cause.data;
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined;
}

/** `data.reason` of a 20001 from the W11 guard, when it is one of the five known values. */
export function guardReason(cause: unknown): GuardReason | undefined {
  if (codeOf(cause) !== 20001) return undefined;
  const reason = dataOf(cause)?.['reason'];
  return GUARD_REASONS.find((item) => item === reason);
}

/** `data.resource` of a 20902 (recon_diff / withdrawal), else undefined. */
export function conflictResource(cause: unknown): string | undefined {
  if (codeOf(cause) !== 20902) return undefined;
  const resource = dataOf(cause)?.['resource'];
  return typeof resource === 'string' ? resource : undefined;
}

/** Admin amount (BR-TEXT-10: ¥, thousands, two decimals, minus sign kept). */
export function money(fen: number): string {
  return formatYuanAdmin(parseFen(fen));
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

/** 时:分:秒 of instant `ms` on the Beijing clock (the time part of beijingTime). */
export function beijingClockTime(ms: number): string {
  return beijingTime(new Date(ms).toISOString()).slice(-8);
}

/** Applied list conditions (what the last 【查询】 sent). */
export interface Filters {
  readonly type?: ReconDiffType;
  readonly source?: ReconDiffSource;
  readonly status?: ReconDiffStatus;
  readonly periodFrom?: string;
  readonly periodTo?: string;
  readonly refId?: string;
}

/** Draft of the filter form (strings as typed). */
export interface Draft {
  readonly type: ReconDiffType | undefined;
  readonly source: ReconDiffSource | undefined;
  readonly status: ReconDiffStatus | undefined;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly refId: string;
}

export const EMPTY_DRAFT: Draft = {
  type: undefined,
  source: undefined,
  status: undefined,
  periodFrom: '',
  periodTo: '',
  refId: '',
};

/**
 * The starting draft of a page opened at `search` (a workbench card opens /recon?status=…): its
 * `status` when it is an AdminReconDiffStatus (exact case), else the empty draft; nothing else of
 * the address is taken.
 */
export function draftFromSearch(search: string): Draft {
  const value = new URLSearchParams(search).get('status');
  const status = STATUSES.find((item) => item === value);
  return status === undefined ? EMPTY_DRAFT : { ...EMPTY_DRAFT, status };
}

/** The draft would send something else than the applied `filters`. */
export function draftDiffers(draft: Draft, filters: Filters): boolean {
  return (
    draft.type !== filters.type ||
    draft.source !== filters.source ||
    draft.status !== filters.status ||
    draft.periodFrom.trim() !== (filters.periodFrom ?? '') ||
    draft.periodTo.trim() !== (filters.periodTo ?? '') ||
    draft.refId.trim() !== (filters.refId ?? '')
  );
}

const PERIOD = /^[0-9]{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?$/;

export interface DraftErrors {
  readonly periodFrom?: string;
  readonly periodTo?: string;
}

/** Checks the draft before sending (period pattern, from ≤ to as strings, as the server does). */
export function checkDraft(draft: Draft): { filters: Filters } | { errors: DraftErrors } {
  const from = draft.periodFrom.trim();
  const to = draft.periodTo.trim();
  const errors: { periodFrom?: string; periodTo?: string } = {};
  if (from !== '' && !PERIOD.test(from)) errors.periodFrom = t.filter.periodInvalid;
  if (to !== '' && !PERIOD.test(to)) errors.periodTo = t.filter.periodInvalid;
  if (errors.periodFrom === undefined && errors.periodTo === undefined && from !== '' && to !== '')
    if (from > to) {
      errors.periodFrom = t.filter.periodRange;
      errors.periodTo = t.filter.periodRange;
    }
  if (errors.periodFrom !== undefined || errors.periodTo !== undefined) return { errors };
  const ref = draft.refId.trim().slice(0, 64);
  return {
    filters: {
      ...(draft.type === undefined ? {} : { type: draft.type }),
      ...(draft.source === undefined ? {} : { source: draft.source }),
      ...(draft.status === undefined ? {} : { status: draft.status }),
      ...(from === '' ? {} : { periodFrom: from }),
      ...(to === '' ? {} : { periodTo: to }),
      ...(ref === '' ? {} : { refId: ref }),
    },
  };
}

// 后台体验 X-1：列表条件、页码与打开的抽屉写在地址里（参数名同 listAdminReconDiffs），返回、后退、
// 刷新后按地址还原。新进入（工作台卡片、手输地址）只读 status（ADDRESS_ENTRY_KEYS）。

/** The address parameters of the list (list-memory keys). */
export const ADDRESS_KEYS = [
  'status',
  'type',
  'source',
  'period_from',
  'period_to',
  'ref_id',
  'page',
  'detail',
] as const;
/** The parameters a new entry may set (a workbench card opens /recon?status=…). */
export const ADDRESS_ENTRY_KEYS = ['status'] as const;

/** What the page starts from when it comes back to an address it wrote. */
export interface AddressStart {
  readonly draft: Draft;
  readonly filters: Filters;
  readonly page: number;
  readonly detail?: string;
}

/**
 * The starting draft, applied filters, page and open difference of `values` (the list-memory
 * address values): a non-contract type / source / status is left out, a period that does not pass
 * checkDraft is left out, a page that is not a whole number ≥ 1 is page 1.
 */
export function addressStart(values: Readonly<Record<string, string>>): AddressStart {
  const type = TYPES.find((item) => item === values['type']);
  const source = SOURCES.find((item) => item === values['source']);
  const status = STATUSES.find((item) => item === values['status']);
  const base: Draft = {
    type,
    source,
    status,
    periodFrom: '',
    periodTo: '',
    refId: (values['ref_id'] ?? '').trim().slice(0, 64),
  };
  const withPeriods: Draft = {
    ...base,
    periodFrom: values['period_from'] ?? '',
    periodTo: values['period_to'] ?? '',
  };
  const checked = checkDraft(withPeriods);
  const draft = 'errors' in checked ? base : withPeriods;
  const result = checkDraft(draft);
  const filters = 'filters' in result ? result.filters : {};
  const pageText = values['page'] ?? '';
  const page = /^[1-9][0-9]{0,5}$/.test(pageText) ? Number(pageText) : 1;
  const detail = (values['detail'] ?? '').trim();
  return detail === '' ? { draft, filters, page } : { draft, filters, page, detail };
}

/** The address values of the applied `filters`, `page` and open difference (defaults left out). */
export function addressValues(
  filters: Filters,
  page: number,
  detail: string | undefined,
): Record<string, string | undefined> {
  return {
    status: filters.status,
    type: filters.type,
    source: filters.source,
    period_from: filters.periodFrom,
    period_to: filters.periodTo,
    ref_id: filters.refId,
    page: page === 1 ? undefined : String(page),
    detail,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The calendar day in Beijing (+08:00) an instant falls on, as a day number. */
const beijingDay = (ms: number): number => Math.floor((ms + 8 * 60 * 60 * 1000) / DAY_MS);

/**
 * 后台体验 D-5: calendar days (Beijing) a difference still open / processing has been waiting since
 * created_at (0 on its first day); undefined for a closed one or an unreadable time.
 */
export function waitingDays(
  item: { readonly status: ReconDiffStatus; readonly created_at: string },
  now: number,
): number | undefined {
  if (!closable(item.status)) return undefined;
  const created = Date.parse(item.created_at);
  if (Number.isNaN(created)) return undefined;
  return Math.max(0, beijingDay(now) - beijingDay(created));
}

/** Query parameters of listAdminReconDiffs for a page under `filters`. */
export function listQuery(filters: Filters, page: number): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.type === undefined ? {} : { type: filters.type }),
    ...(filters.source === undefined ? {} : { source: filters.source }),
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.periodFrom === undefined ? {} : { period_from: filters.periodFrom }),
    ...(filters.periodTo === undefined ? {} : { period_to: filters.periodTo }),
    ...(filters.refId === undefined ? {} : { ref_id: filters.refId }),
  };
}

/** The list row of a detail (the fields listAdminReconDiffs returns). */
export function rowOf(item: ReconDiffDetail): ReconDiff {
  return {
    recon_diff_id: item.recon_diff_id,
    source: item.source,
    type: item.type,
    period: item.period,
    ref_type: item.ref_type,
    ref_id: item.ref_id,
    expected_fen: item.expected_fen,
    actual_fen: item.actual_fen,
    diff_fen: item.diff_fen,
    status: item.status,
    created_at: item.created_at,
    closed_at: item.closed_at,
  };
}

/** resolution.reason when it is a non-empty string; other keys are never read (CT-24v). */
export function resolutionReason(resolution: unknown): string | undefined {
  if (typeof resolution !== 'object' || resolution === null || Array.isArray(resolution))
    return undefined;
  const reason: unknown = (resolution as Record<string, unknown>)['reason'];
  return typeof reason === 'string' && reason.trim() !== '' ? reason : undefined;
}

/** `data.fields` of a 20001, else an empty list. */
export function rejectedFields(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError) || cause.code !== 20001) return [];
  const data: unknown = cause.data;
  if (typeof data !== 'object' || data === null) return [];
  const fields: unknown = (data as Record<string, unknown>)['fields'];
  return Array.isArray(fields)
    ? fields.filter((item): item is string => typeof item === 'string')
    : [];
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** The two difference types 【确认恢复】 applies to (restoreAdminReconDiff, BR-FUND-22). */
export const RESTORE_TYPES: readonly ReconDiffType[] = ['appeal_restore', 'platform_restore'];

/**
 * 【确认恢复】: appeal_restore (account or order appeal alike, resolution is not read) and
 * platform_restore differences still open / processing. order.restore is checked by the caller.
 */
export const restorable = (item: { type: string; status: ReconDiffStatus }): boolean =>
  RESTORE_TYPES.some((type) => type === item.type) && closable(item.status);

export type PlatformCode = Schema<'PlatformCode'>;

/** The order a union_mismatch difference names: its platform and sub-order number. */
export interface UnionOrderRef {
  readonly platform: PlatformCode;
  readonly orderNo: string;
}

/**
 * The order of an order-linked ref_id: the order_key is the part before the first `#` (a
 * COMMISSION_ZERO review is `{order_key}#COMMISSION_ZERO#{event}`), the platform the part of it
 * before the first `:` and the sub-order number the rest (`{platform}:{sub_order_id}`, 04 §3.2).
 * Undefined when ref_type is not order, either part is empty, or the platform is not one of the
 * order page's platforms.
 */
export function unionOrderRef(item: {
  ref_type: string;
  ref_id: string;
}): UnionOrderRef | undefined {
  if (item.ref_type !== 'order') return undefined;
  const hash = item.ref_id.indexOf('#');
  const orderKey = hash < 0 ? item.ref_id : item.ref_id.slice(0, hash);
  const colon = orderKey.indexOf(':');
  if (colon <= 0) return undefined;
  const code = orderKey.slice(0, colon);
  const orderNo = orderKey.slice(colon + 1);
  const platform = PLATFORMS.find((entry) => entry === code);
  if (platform === undefined || orderNo === '') return undefined;
  return { platform, orderNo };
}

/**
 * The notice of a 【按单号手动同步】 refused with 20001: `order_nos` named means the platform has no
 * sync by order number (its `max_order_nos` is 0, adminCreateOrderSync), so the operator is sent
 * to the order page's sync by time window; any other field is the general refusal.
 */
export function syncRefusedText(fields: readonly string[]): string {
  return fields.includes('order_nos') ? t.union.syncUnsupported : t.union.syncRejected;
}

/** The order list opened on that order (`/orders?platform=…&q=…`, encoded). */
export function ordersAddress(ref: UnionOrderRef): string {
  return `/orders?${new URLSearchParams({ platform: ref.platform, q: ref.orderNo }).toString()}`;
}

/** What the account holds, as the page computes it with access.can(...). */
export interface DrawerGrants {
  /** fund.recon: 【已关闭（不处理）】. */
  readonly canClose: boolean;
  /** payout.execute: 【核销】. */
  readonly canWriteOff: boolean;
  /** order.blacklist_clawback: 【确认扣回】. */
  readonly canClawback: boolean;
  /** order.restore: 【确认恢复】. */
  readonly canRestore: boolean;
  /** order.view: 【去订单详情】【按单号手动同步】. */
  readonly canViewOrders: boolean;
}

/** The actions of the detail drawer for one difference. */
export interface DrawerEntries {
  readonly close: boolean;
  readonly writeOff: boolean;
  readonly clawback: boolean;
  readonly restore: boolean;
  /** The order of a union_mismatch (both union entries), when shown. */
  readonly union: UnionOrderRef | undefined;
}

/**
 * The drawer's actions (plan B, F1-08ef): close for every type still open / processing; 【核销】
 * for R2; 【确认扣回】 for blacklist_after_credit; 【确认恢复】 for appeal_restore and
 * platform_restore; the two order entries for a union_mismatch whose ref_id names an order of a
 * known platform. No type gets 【去调账】, 【追回】 or 【重算余额缓存】.
 */
export function drawerEntries(
  item: { type: string; source: string; status: ReconDiffStatus; ref_type: string; ref_id: string },
  grants: DrawerGrants,
): DrawerEntries {
  const union =
    grants.canViewOrders && item.type === 'union_mismatch' && closable(item.status)
      ? unionOrderRef(item)
      : undefined;
  return {
    close: grants.canClose && closable(item.status),
    writeOff: grants.canWriteOff && writableOff(item),
    clawback: grants.canClawback && clawable(item),
    restore: grants.canRestore && restorable(item),
    union,
  };
}

/** The five data.reason values of a refused restore (20001, data.fields=[recon_diff_id]). */
export const RESTORE_REASONS = [
  'restore_not_supported',
  'restore_user_deleted',
  'restore_platform_invalid',
  'restore_commission_zero',
  'restore_snapshot_unavailable',
] as const;
export type RestoreReason = (typeof RESTORE_REASONS)[number];

/** Why the outcome of a sent restore stays unknown (a hint next to the unknown notice). */
export type UnknownHint = 'running' | 'expired' | 'forbidden' | 'rateLimited' | 'other';

/**
 * What a failed restore came to (D10-1731 / D10-1739). Only these are definite answers (nothing
 * was written): a known reason, a refused note, an unknown difference, a 20902, and — only while
 * no earlier send of the dialog is unknown — 10403, 10001, 10003 and 429. Everything else
 * (network, timeout, unreadable answer, 5xx, 40901, 20901, an unexpected code, and 10403 / 10001
 * / 10003 / 429 after an unknown outcome) leaves the outcome unknown: the same key and body may
 * only be resent.
 *
 * 10003 (D10-3467): the server still asks order.restore for a step-up and refuses before it
 * writes; the console does not verify (D10-3425 ①), so a first 10003 is a definite refusal.
 */
export type RestoreFailure =
  | { readonly kind: 'refused'; readonly reason: RestoreReason }
  | { readonly kind: 'note' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'conflict'; readonly resource: 'recon_diff' | 'order' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'stepUpRequired' }
  | { readonly kind: 'rateLimited' }
  | { readonly kind: 'unknown'; readonly hint: UnknownHint };

const isRateLimited = (cause: unknown): boolean =>
  cause instanceof AdminApiError &&
  cause.kind === 'api' &&
  (cause.code === 42901 || cause.httpStatus === 429);

/** Classifies a failed restore; `uncertain`: an earlier send of the same dialog is unknown. */
export function restoreFailureOf(cause: unknown, uncertain: boolean): RestoreFailure {
  const code = cause instanceof AdminApiError && cause.kind === 'api' ? cause.code : undefined;
  if (code === 20001) {
    const reason = dataOf(cause)?.['reason'];
    const known = RESTORE_REASONS.find((item) => item === reason);
    if (known !== undefined) return { kind: 'refused', reason: known };
    return rejectedFields(cause).includes('note') ? { kind: 'note' } : { kind: 'missing' };
  }
  if (code === 20902)
    return {
      kind: 'conflict',
      resource: conflictResource(cause) === 'order' ? 'order' : 'recon_diff',
    };
  const limited = isRateLimited(cause);
  if (!uncertain) {
    if (code === 10403) return { kind: 'forbidden' };
    if (code === 10001) return { kind: 'expired' };
    if (code === 10003) return { kind: 'stepUpRequired' };
    if (limited) return { kind: 'rateLimited' };
  }
  let hint: UnknownHint = 'other';
  if (code === 40901) hint = 'running';
  else if (code === 10001) hint = 'expired';
  else if (code === 10403) hint = 'forbidden';
  else if (limited) hint = 'rateLimited';
  return { kind: 'unknown', hint };
}

/** A new Idempotency-Key for one close / write-off / clawback / restore dialog. */
export function newRequestKey(): string {
  return globalThis.crypto.randomUUID();
}
