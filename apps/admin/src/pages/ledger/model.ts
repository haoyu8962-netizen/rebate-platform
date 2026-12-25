// 余额流水页的数据辅助：后台字典名（BR-TEXT-25，缺键显示编码）、后台金额（BR-TEXT-10，经
// @couli/money，只用整数分、不做客户端运算）、北京时间、筛选预检与查询参数、错误分类。
// 这里不放文案（texts/ledger.ts）。
import { ledger_sub_account, ledger_type, type Schema } from '@couli/contracts-ts';
import { formatYuanAdmin, parseFen } from '@couli/money';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { ledgerTexts as t } from '../../texts/ledger.ts';

export type LedgerEntry = Schema<'AdminLedgerEntry'>;
export type LedgerEntryPage = Schema<'AdminLedgerEntryPage'>;
export type FundSummary = Schema<'AdminUserFundSummary'>;
export type LedgerType = Schema<'AdminLedgerType'>;
export type LedgerSubAccount = Schema<'AdminLedgerSubAccount'>;

export const LEDGER_URL = '/admin/v1/ledger';

export function summaryUrl(userId: string): string {
  return `/admin/v1/users/${encodeURIComponent(userId)}/fund-summary`;
}

/** page_size of the ledger list (the contract's default; ≤ 200). */
export const PAGE_SIZE = 20;

/** Every ledger_type of the contract enum (BR-FUND-15, all 13, enum order). */
export const LEDGER_TYPES: readonly LedgerType[] = ledger_type;
/** Every ledger_sub_account of the contract enum (BR-FUND-13). */
export const SUB_ACCOUNTS: readonly LedgerSubAccount[] = ledger_sub_account;

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。
function dictLabel(enumName: string, code: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}

/** admin_dict.ledger_type.<code>, else the code. */
export function ledgerTypeName(code: string): string {
  return dictLabel('ledger_type', code);
}
/** admin_dict.ledger_sub_account.<code>, else the code. */
export function subAccountName(code: string): string {
  return dictLabel('ledger_sub_account', code);
}
/** admin_dict.withdraw_hold_kind.<code>, else the code. */
export function holdKindName(code: string): string {
  return dictLabel('withdraw_hold_kind', code);
}

/** A balance (BR-TEXT-10 admin: ¥, thousands, two decimals; minus only when negative). */
export function money(fen: number): string {
  return formatYuanAdmin(parseFen(fen));
}
/** An entry amount from the user's view, signed (+ credit, - debit, none for 0). */
export function signedMoney(fen: number): string {
  return formatYuanAdmin(parseFen(fen), { signed: true });
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm:ss in Beijing time; unreadable input is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
}

/** Applied filters (what the last 【查询】 of the filter form sent). */
export interface Filters {
  readonly ledgerType?: LedgerType;
  readonly subType?: string;
  readonly subAccount?: LedgerSubAccount;
  readonly dateFrom?: string;
  readonly dateTo?: string;
  readonly ref?: string;
}

/** Draft of the filter form (as typed or picked). */
export interface Draft {
  readonly ledgerType: LedgerType | undefined;
  readonly subType: string;
  readonly subAccount: LedgerSubAccount | undefined;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly ref: string;
}

export const EMPTY_DRAFT: Draft = {
  ledgerType: undefined,
  subType: '',
  subAccount: undefined,
  dateFrom: '',
  dateTo: '',
  ref: '',
};

/** The draft would send something else than the applied `filters`. */
export function draftDiffers(draft: Draft, filters: Filters): boolean {
  return (
    draft.ledgerType !== filters.ledgerType ||
    draft.subType.trim() !== (filters.subType ?? '') ||
    draft.subAccount !== filters.subAccount ||
    draft.dateFrom.trim() !== (filters.dateFrom ?? '') ||
    draft.dateTo.trim() !== (filters.dateTo ?? '') ||
    draft.ref.trim() !== (filters.ref ?? '')
  );
}

export interface DraftErrors {
  readonly dateFrom?: string;
  readonly dateTo?: string;
}

const DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** A real calendar day written YYYY-MM-DD. */
function isDay(value: string): boolean {
  const found = DAY.exec(value);
  if (found === null) return false;
  const real = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3])));
  return real.toISOString().slice(0, 10) === value;
}

/**
 * Checks the draft before sending (YYYY-MM-DD, from ≤ to, as the server does). A range error is
 * shown once, next to 会计日止.
 */
export function checkDraft(draft: Draft): { filters: Filters } | { errors: DraftErrors } {
  const from = draft.dateFrom.trim();
  const to = draft.dateTo.trim();
  const errors: { dateFrom?: string; dateTo?: string } = {};
  if (from !== '' && !isDay(from)) errors.dateFrom = t.filter.dateInvalid;
  if (to !== '' && !isDay(to)) errors.dateTo = t.filter.dateInvalid;
  if (errors.dateFrom === undefined && errors.dateTo === undefined && from !== '' && to !== '')
    if (from > to) errors.dateTo = t.filter.dateRange;
  if (errors.dateFrom !== undefined || errors.dateTo !== undefined) return { errors };
  const subType = draft.subType.trim();
  const ref = draft.ref.trim();
  return {
    filters: {
      ...(draft.ledgerType === undefined ? {} : { ledgerType: draft.ledgerType }),
      ...(subType === '' ? {} : { subType }),
      ...(draft.subAccount === undefined ? {} : { subAccount: draft.subAccount }),
      ...(from === '' ? {} : { dateFrom: from }),
      ...(to === '' ? {} : { dateTo: to }),
      ...(ref === '' ? {} : { ref }),
    },
  };
}

// 后台体验 X-1：查询的用户、筛选与页码写在地址里（参数名 user_id、ref、ledger_type、sub_type、
// sub_account、date_from、date_to、page），返回、后退、刷新后按地址还原。新进入（【查看凭证】、
// 手输地址）只读 user_id 与 ref（同 prefillFromSearch）。

/** The address parameters of the page (list-memory keys). */
export const ADDRESS_KEYS = [
  'user_id',
  'ref',
  'ledger_type',
  'sub_type',
  'sub_account',
  'date_from',
  'date_to',
  'page',
] as const;
/** The parameters a new entry may set (/ledger?user_id=…&ref=…). */
export const ADDRESS_ENTRY_KEYS = ['user_id', 'ref'] as const;

/** What the page starts from at an address (no user: nothing queried yet). */
export interface AddressStart {
  readonly userId?: string;
  readonly draft: Draft;
  readonly filters: Filters;
  readonly page: number;
}

/**
 * The queried user, draft, applied filters and page of `values` (the list-memory address
 * values): a non-contract ledger type or sub-account is left out, days that do not pass
 * checkDraft are left out, a page that is not a whole number ≥ 1 is page 1. Without a user the
 * filters and page are not taken.
 */
export function addressStart(values: Readonly<Record<string, string>>): AddressStart {
  const userId = (values['user_id'] ?? '').trim();
  if (userId === '') return { draft: EMPTY_DRAFT, filters: {}, page: 1 };
  const base: Draft = {
    ledgerType: LEDGER_TYPES.find((code) => code === values['ledger_type']),
    subType: (values['sub_type'] ?? '').trim(),
    subAccount: SUB_ACCOUNTS.find((code) => code === values['sub_account']),
    dateFrom: '',
    dateTo: '',
    ref: (values['ref'] ?? '').trim(),
  };
  const withDays: Draft = {
    ...base,
    dateFrom: values['date_from'] ?? '',
    dateTo: values['date_to'] ?? '',
  };
  const draft = 'errors' in checkDraft(withDays) ? base : withDays;
  const checked = checkDraft(draft);
  const filters = 'filters' in checked ? checked.filters : {};
  const pageText = values['page'] ?? '';
  const page = /^[1-9][0-9]{0,5}$/.test(pageText) ? Number(pageText) : 1;
  return { userId, draft, filters, page };
}

/** The address values of the queried user, applied `filters` and `page` (defaults left out). */
export function addressValues(
  userId: string | undefined,
  filters: Filters,
  page: number,
): Record<string, string | undefined> {
  if (userId === undefined) return {};
  return {
    user_id: userId,
    ref: filters.ref,
    ledger_type: filters.ledgerType,
    sub_type: filters.subType,
    sub_account: filters.subAccount,
    date_from: filters.dateFrom,
    date_to: filters.dateTo,
    page: page === 1 ? undefined : String(page),
  };
}

/** Query parameters of adminListLedgerEntries (contract names only; empty filters left out). */
export function ledgerQuery(
  userId: string,
  filters: Filters,
  page: number,
): Record<string, string | number> {
  return {
    user_id: userId,
    ...(filters.ledgerType === undefined ? {} : { ledger_type: filters.ledgerType }),
    ...(filters.subType === undefined ? {} : { sub_type: filters.subType }),
    ...(filters.subAccount === undefined ? {} : { sub_account: filters.subAccount }),
    ...(filters.dateFrom === undefined ? {} : { accounting_date_from: filters.dateFrom }),
    ...(filters.dateTo === undefined ? {} : { accounting_date_to: filters.dateTo }),
    ...(filters.ref === undefined ? {} : { ref: filters.ref }),
    page,
    page_size: PAGE_SIZE,
  };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** The rejected fields of a 20001 answer (data.fields), else none. */
export function rejectedFields(cause: unknown): readonly string[] {
  if (!(cause instanceof AdminApiError)) return [];
  const data = cause.data;
  if (typeof data !== 'object' || data === null) return [];
  const fields = (data as { fields?: unknown }).fields;
  return Array.isArray(fields)
    ? fields.filter((one): one is string => typeof one === 'string')
    : [];
}

/** How a failed read is shown. */
export type Failure = 'forbidden' | 'uid' | 'invalid' | 'failed';

export function failureOf(cause: unknown): Failure {
  const code = codeOf(cause);
  if (code === 10403) return 'forbidden';
  if (code !== 20001) return 'failed';
  const fields = rejectedFields(cause);
  // user_id: unknown, malformed or of another app; any other field: the filter conditions.
  return fields.includes('user_id') ? 'uid' : 'invalid';
}

export type ExportTask = Schema<'AdminExport'>;
export type ExportRequest = Schema<'AdminExportCreateLedgerRequest'>;

/** adminCreateExport (no Idempotency-Key: every call creates a new task). */
export const EXPORTS_URL = '/admin/v1/exports';

/**
 * Body of the ledger export: the applied user and filters, with the list's own parameter names;
 * no paging, never unmasked / reason (a ledger export is always masked); unset keys left out.
 */
export function exportRequest(userId: string, filters: Filters): ExportRequest {
  return {
    resource: 'ledger',
    filters: {
      user_id: userId,
      ...(filters.ledgerType === undefined ? {} : { ledger_type: filters.ledgerType }),
      ...(filters.subType === undefined ? {} : { sub_type: filters.subType }),
      ...(filters.subAccount === undefined ? {} : { sub_account: filters.subAccount }),
      ...(filters.dateFrom === undefined ? {} : { accounting_date_from: filters.dateFrom }),
      ...(filters.dateTo === undefined ? {} : { accounting_date_to: filters.dateTo }),
      ...(filters.ref === undefined ? {} : { ref: filters.ref }),
    },
  };
}

/**
 * How one export attempt ended. `unknown`: no definite answer (network error, unreadable body,
 * a success without the task, or any enveloped HTTP 5xx that is not an explicit 10403 / 20001
 * date refusal: adminCreateExport has no idempotency key and the server may fail after writing
 * the task), so the task may exist; never resent. Other enveloped 4xx are `failed`.
 */
export type ExportOutcome =
  | { readonly kind: 'created'; readonly id: string }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'dateRange' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'unknown' };

function createdOf(data: unknown): ExportOutcome {
  if (typeof data !== 'object' || data === null) return { kind: 'unknown' };
  const id = (data as { id?: unknown }).id;
  return typeof id === 'string' && id !== '' ? { kind: 'created', id } : { kind: 'unknown' };
}

/** The answer data of a resolved call (an envelope with code 0 and HTTP 200). */
export function exportResolved(data: unknown): ExportOutcome {
  return createdOf(data);
}

export function exportRejected(cause: unknown): ExportOutcome {
  if (!(cause instanceof AdminApiError)) return { kind: 'unknown' };
  if (cause.kind === 'network' || cause.kind === 'parse') return { kind: 'unknown' };
  // 202 Accepted with the new task: the data provider only treats 200 as success.
  if (cause.kind === 'http') {
    if (cause.httpStatus === 202) return createdOf(cause.data);
    return cause.httpStatus >= 500 ? { kind: 'unknown' } : { kind: 'failed' };
  }
  // Explicit refusals first: the server said the task was not created.
  if (cause.code === 10403) return { kind: 'forbidden' };
  if (cause.code === 20001) {
    const fields = rejectedFields(cause);
    if (fields.includes('accounting_date_from') || fields.includes('accounting_date_to'))
      return { kind: 'dateRange' };
  }
  // A 5xx may come after the task was written (no idempotency key): check 【导出记录】.
  if (cause.httpStatus >= 500) return { kind: 'unknown' };
  return { kind: 'failed' };
}
