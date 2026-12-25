// 调账与核销页的数据辅助：状态、原因码、候选单状态的后台字典名（BR-TEXT-25，缺键显示编码）、方向 /
// 单据类型 / 对方科目的值名、后台金额（BR-TEXT-10，只经 @couli/money、只用整数分、不做客户端运算）、
// 北京时间、筛选条件到查询参数、错误分类。这里不放文案。
import { formatYuanAdmin, parseFen } from '@couli/money';
import { admin_adjust_sub_type, admin_adjustment_status, type Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { adjustmentsTexts as t } from '../../texts/adjustments.ts';

export type Adjustment = Schema<'AdminAdjustment'>;
export type AdjustmentDetail = Schema<'AdminAdjustmentDetail'>;
export type AdjustmentPage = Schema<'AdminAdjustmentPage'>;
export type AdjustmentStatus = Schema<'AdminAdjustmentStatus'>;
export type ReasonCode = Schema<'AdminAdjustmentReasonCode'>;
export type Writeoff = Schema<'AdminBadDebtWriteoff'>;
export type WriteoffPage = Schema<'AdminBadDebtWriteoffPage'>;

export const ADJUSTMENTS_URL = '/admin/v1/adjustments';
export const WRITEOFFS_URL = '/admin/v1/bad-debt-writeoffs';
export const adjustmentUrl = (adjustId: string): string =>
  `${ADJUSTMENTS_URL}/${encodeURIComponent(adjustId)}`;

/** page_size of both lists (contract default, ≤ 200). */
export const PAGE_SIZE = 20;

/** Filter options in contract order. */
export const STATUSES: readonly AdjustmentStatus[] = admin_adjustment_status;
export const REASONS: readonly ReasonCode[] = admin_adjust_sub_type;

/** adminListAdjustments / adminGetAdjustment: fund.adjust or fund.view. */
export const canReadAdjustments = (access: AccessControl): boolean =>
  access.can('fund.adjust') || access.can('fund.view');
/** adminListBadDebtWriteoffs: fund.writeoff or fund.view. */
export const canReadWriteoffs = (access: AccessControl): boolean =>
  access.can('fund.writeoff') || access.can('fund.view');

// 后台字典名（随包字典，BR-TEXT-25）。调用处写完整键前缀（admin_dict.<枚举名>.），是为了冻结用例
// AC-F1-08ca-SOURCE#2：字典键在调账页源码里可搜；实际查键经 providers/dict 的 dictName。
// 前缀固定以 admin_dict. 开头、以 . 结尾，这里只去掉头尾、不动中间的点。
const DICT_KEY_HEAD = 'admin_dict.';
function dictLabel(prefix: string, code: string): string {
  const enumName = prefix.slice(DICT_KEY_HEAD.length, -1);
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}

/** admin_dict.admin_adjustments.status.<code>, else the code. */
export const statusLabel = (code: string): string =>
  dictLabel('admin_dict.admin_adjustments.status.', code);
/** admin_dict.admin_adjustments.sub_type.<code>, else the code. */
export const reasonLabel = (code: string): string =>
  dictLabel('admin_dict.admin_adjustments.sub_type.', code);
/** admin_dict.bad_debt_writeoff.status.<code>, else the code. */
export const writeoffStatusLabel = (code: string): string =>
  dictLabel('admin_dict.bad_debt_writeoff.status.', code);
/** Status tags of a form and of a write-off candidate. */
export const ADJUSTMENT_STATUS = {
  PENDING: { label: statusLabel('PENDING'), color: 'warning' },
  APPROVED: { label: statusLabel('APPROVED'), color: 'success' },
  REJECTED: { label: statusLabel('REJECTED'), color: 'default' },
  CANCELLED: { label: statusLabel('CANCELLED'), color: 'default' },
} as const satisfies StatusMapping & Record<AdjustmentStatus, unknown>;
export const WRITEOFF_STATUS = {
  PENDING: { label: writeoffStatusLabel('PENDING'), color: 'warning' },
  APPROVED: { label: writeoffStatusLabel('APPROVED'), color: 'success' },
  CANCELLED: { label: writeoffStatusLabel('CANCELLED'), color: 'default' },
} as const satisfies StatusMapping & Record<Writeoff['status'], unknown>;
/** admin_dict.platform.<code> (新建调账的平台下拉), else the code. */
export const platformLabel = (code: string): string => dictLabel('admin_dict.platform.', code);

function named(names: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(names, code) ? (names[code] ?? code) : code;
}
export const directionLabel = (code: string): string => named(t.direction, code);
export const refTypeLabel = (code: string): string => named(t.refType, code);
/** 对方科目，contra_platform 有值（联盟应收）时连同平台编码。 */
export function subjectLabel(subject: string, platform: string | null): string {
  const name = named(t.subject, subject);
  return platform === null ? name : t.subjectWithPlatform(name, platform);
}

/** Admin amount (BR-TEXT-10: ¥, thousands, two decimals, minus sign kept); null shows the dash. */
export function money(fen: number | null): string {
  return fen === null ? t.dash : formatYuanAdmin(parseFen(fen));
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

/** Applied 调账单 conditions (what the last 【查询】 sent). */
export interface Filters {
  readonly status?: AdjustmentStatus;
  readonly reasonCode?: ReasonCode;
  readonly userId?: string;
}

/** Draft of the filter form (user id as typed). */
export interface Draft {
  readonly status: AdjustmentStatus | undefined;
  readonly reasonCode: ReasonCode | undefined;
  readonly userId: string;
}

export const EMPTY_DRAFT: Draft = { status: undefined, reasonCode: undefined, userId: '' };

/** The applied conditions of a draft (the user id trimmed; empty ones left out). */
export function filtersOf(draft: Draft): Filters {
  const userId = draft.userId.trim();
  return {
    ...(draft.status === undefined ? {} : { status: draft.status }),
    ...(draft.reasonCode === undefined ? {} : { reasonCode: draft.reasonCode }),
    ...(userId === '' ? {} : { userId }),
  };
}

/** Query parameters of adminListAdjustments for a page under `filters`. */
export function adjustmentsQuery(filters: Filters, page: number): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.reasonCode === undefined ? {} : { reason_code: filters.reasonCode }),
    ...(filters.userId === undefined ? {} : { user_id: filters.userId }),
  };
}

// 后台体验 X-1：页签、两个列表的条件与页码、打开的调账单详情写在地址里（参数名同列表接口），
// 返回、后退、刷新后按地址还原。只是起始视图，不改读取与写入。

/** The address parameter of the page's tab (only the second tab is written). */
export const TAB_KEY = 'tab';
/** The address parameters of the 调账单 tab (list-memory keys). */
export const ADJUSTMENTS_ADDRESS_KEYS = [
  'status',
  'reason_code',
  'user_id',
  'page',
  'detail',
] as const;
/** The address parameter of the 坏账核销 tab's page (kept apart from the 调账单 page). */
export const WRITEOFFS_ADDRESS_KEYS = ['writeoff_page'] as const;

/** A whole page number ≥ 1 written in the address, else page 1. */
export function pageOf(text: string | undefined): number {
  return text !== undefined && /^[1-9][0-9]{0,5}$/.test(text) ? Number(text) : 1;
}

/** What the 调账单 tab starts from at an address. */
export interface AdjustmentsStart {
  readonly draft: Draft;
  readonly filters: Filters;
  readonly page: number;
  readonly detail?: string;
}

/**
 * The draft, applied filters, page and open form of `values` (the list-memory address values): a
 * non-contract status or reason is left out.
 */
export function adjustmentsStart(values: Readonly<Record<string, string>>): AdjustmentsStart {
  const draft: Draft = {
    status: STATUSES.find((value) => value === values['status']),
    reasonCode: REASONS.find((value) => value === values['reason_code']),
    userId: (values['user_id'] ?? '').trim(),
  };
  const detail = (values['detail'] ?? '').trim();
  const start = { draft, filters: filtersOf(draft), page: pageOf(values['page']) };
  return detail === '' ? start : { ...start, detail };
}

/**
 * `start` without conditions, on page 1 (F1-08cr: the list mounted after the page's 【去列表核对】 of a
 * new adjustment); the open form, if any, stays.
 */
export function clearedStart(start: AdjustmentsStart): AdjustmentsStart {
  const cleared = { draft: EMPTY_DRAFT, filters: {}, page: 1 };
  return start.detail === undefined ? cleared : { ...cleared, detail: start.detail };
}

/** The address values of the 调账单 tab (defaults left out). */
export function adjustmentsAddress(
  filters: Filters,
  page: number,
  detail: string | undefined,
): Record<string, string | undefined> {
  return {
    status: filters.status,
    reason_code: filters.reasonCode,
    user_id: filters.userId,
    page: page === 1 ? undefined : String(page),
    detail,
  };
}

/** Query parameters of adminListBadDebtWriteoffs for a page. */
export function writeoffsQuery(page: number): Record<string, string | number> {
  return { page, page_size: PAGE_SIZE };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** data.fields of a 20001. */
export function fieldsOf(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields))
    return data.fields.filter((field): field is string => typeof field === 'string');
  return [];
}
