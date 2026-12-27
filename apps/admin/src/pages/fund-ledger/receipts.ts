// 「联盟回款」页签的数据辅助：接口地址、平台 / 到账账户 / 录入方式的后台字典名（缺键显示编码）、元到分
// （只经 @couli/money，不用浮点）、北京时间的今天与近 30 天、筛选与地址参数、疑似重复、写失败的说明。
import { InvalidAmount, fenToJsonNumber, formatYuanAdmin } from '@couli/money';
import { platform, union_receipt_cash_account, type Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import { parseRefundAmount } from '../pay-orders/model.ts';
import { fenOf, isDay } from './model.ts';

export type UnionReceipt = Schema<'AdminUnionReceipt'>;
export type UnionReceiptPage = Schema<'AdminUnionReceiptPage'>;
export type UnionReceiptResult = Schema<'AdminUnionReceiptResult'>;
export type ReceiptCreateRequest = Schema<'AdminUnionReceiptCreateRequest'>;
export type ReceiptReverseRequest = Schema<'AdminUnionReceiptReverseRequest'>;
export type CashAccount = Schema<'AdminUnionReceiptCashAccount'>;
export type PlatformCode = Schema<'PlatformCode'>;

export const RECEIPTS_URL = '/admin/v1/union-receipts';
export const reverseUrl = (receiptId: string): string =>
  `${RECEIPTS_URL}/${encodeURIComponent(receiptId)}/reverse`;

/** 录入与红冲都要这个权限点（契约 adminCreateUnionReceipt / adminReverseUnionReceipt）。 */
export const RECEIPT_WRITE = 'fund.cash_entry';
/** Page of the result-unknown marker of this tab's writes. */
export const RECEIPT_MARKER = 'fund-ledger';
/** note of AdminUnionReceiptCreateRequest, reason of AdminUnionReceiptReverseRequest. */
export const NOTE_MAX = 500;
export const REASON_MAX = 200;
/** The most one read gives (contract page_size). */
export const READ_MAX = 200;
/** Days of earlier receipts listed in the entry dialog. */
const RECENT_DAYS = 30;

export const PLATFORMS: readonly PlatformCode[] = platform;
export const CASH_ACCOUNTS: readonly CashAccount[] = union_receipt_cash_account;

function dictLabel(enumName: string, code: string): string {
  const name = dictName(enumName, code);
  return typeof name === 'string' && name !== '' ? name : code;
}
/** admin_dict.union_receipts.cash_account.<code>, else the code. */
export const accountLabel = (code: string): string =>
  dictLabel('union_receipts.cash_account', code);
/** admin_dict.union_receipts.method.<code>, else the code. */
export const methodLabel = (code: string): string => dictLabel('union_receipts.method', code);

/** Admin amount (BR-TEXT-10). */
export const money = (fen: number): string => formatYuanAdmin(fenOf(fen));

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** YYYY-MM-DD HH:mm:ss in Beijing; null shows the dash, unreadable input is shown as is. */
export function beijingTime(iso: string | null): string {
  if (iso === null) return componentsTexts.placeholder;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/** The Beijing day of instant `ms`, or of `daysBefore` days earlier. */
export const beijingDay = (ms: number, daysBefore = 0): string =>
  new Date(ms + BEIJING_OFFSET_MS - daysBefore * DAY_MS).toISOString().slice(0, 10);

/** The typed yuan amount as the integer fen of the request (above 0, at most two decimals). */
export function receiptFen(text: string): number | 'empty' | 'invalid' {
  const fen = parseRefundAmount(text);
  if (typeof fen === 'string') return fen;
  try {
    return fenToJsonNumber(fen);
  } catch (cause) {
    if (cause instanceof InvalidAmount) return 'invalid';
    throw cause;
  }
}

/** First day of the receipts the entry dialog lists: 30 days, or back to an earlier `day`. */
export function recentFrom(day: string, nowMs: number): string {
  const first = beijingDay(nowMs, RECENT_DAYS - 1);
  return isDay(day) && day < first ? day : first;
}

/** The platform's receipts since `from` (what the entry dialog checks against). */
export function recentQuery(
  code: PlatformCode,
  from: string,
  nowMs: number,
): Record<string, string | number> {
  return {
    page: 1,
    page_size: READ_MAX,
    platform: code,
    date_from: from,
    date_to: beijingDay(nowMs),
  };
}

/** A receipt that still counts (not reversed) of the same platform, day and amount. */
export function hasTwin(
  items: readonly UnionReceipt[],
  request: Pick<ReceiptCreateRequest, 'platform' | 'receipt_date' | 'amount_fen'>,
): boolean {
  return items.some(
    (item) =>
      item.reversed_at === null &&
      item.platform === request.platform &&
      item.receipt_date === request.receipt_date &&
      item.amount_fen === request.amount_fen,
  );
}

/** Select options found by their Chinese name or their code. */
export const searchable = {
  showSearch: true,
  filterOption: (
    input: string,
    option?: { readonly label: string; readonly value: string },
  ): boolean => {
    const wanted = input.trim().toLowerCase();
    return (
      option !== undefined &&
      (option.label.toLowerCase().includes(wanted) || option.value.toLowerCase().includes(wanted))
    );
  },
};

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

/** What to say above the buttons about a definite refusal. */
export function refusalText(cause: unknown): string {
  const t = fundLedgerTexts.write;
  switch (cause instanceof AdminApiError ? cause.code : undefined) {
    case 10403:
      return t.forbidden;
    case 20001:
      return t.invalid;
    case 20901:
      return t.keyConflict;
    case 42901:
      return t.tooFast;
    default:
      return t.failed;
  }
}

/** The address parameters of the tab. */
export const RECEIPT_KEYS = [
  'receipt_platform',
  'receipt_from',
  'receipt_to',
  'receipt_page',
] as const;
