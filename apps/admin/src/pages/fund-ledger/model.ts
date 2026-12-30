// 平台资金台账页的数据辅助：平台名（后台字典 admin_dict.platform.*，缺键显示编码）、
// 应收合计（经 @couli/money，只用整数分）、日期区间预检与查询参数、地址还原、
// 错误分类。这里不放文案。
import { parseFen } from '@couli/money';
import type { Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { fundLedgerTexts as t } from '../../texts/fund-ledger.ts';

export type AssetSnapshot = Schema<'AdminAssetSnapshot'>;
export type AssetSnapshotPage = Schema<'AdminAssetSnapshotPage'>;
export type AssetSnapshotReceivable = Schema<'AdminAssetSnapshotReceivable'>;

export const LIST_URL = '/admin/v1/asset-snapshots';

/** page_size of the daily ledger (contract ≤ 200). */
export const PAGE_SIZE = 20;

// 后台字典名经 providers/dict 查（随包字典，BR-TEXT-25）。

/** admin_dict.platform.<code>, else the code. */
export function platformLabel(code: string): string {
  const name = dictName('platform', code);
  return typeof name === 'string' && name !== '' ? name : code;
}

export function fenOf(value: number): bigint {
  return parseFen(value);
}

/** The day's receivables of every platform together. */
export function receivableTotal(items: readonly AssetSnapshotReceivable[]): bigint {
  return items.reduce((sum, item) => sum + fenOf(item.union_receivable_fen), 0n);
}

/** Applied list conditions (what the last 【查询】 sent). */
export interface Filters {
  readonly dateFrom?: string;
  readonly dateTo?: string;
}

/** Draft of the filter form (days as typed). */
export interface Draft {
  readonly dateFrom: string;
  readonly dateTo: string;
}

export const EMPTY_DRAFT: Draft = { dateFrom: '', dateTo: '' };

const DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** A real calendar day written YYYY-MM-DD. */
export function isDay(value: string): boolean {
  const found = DAY.exec(value);
  if (found === null) return false;
  const [year, month, date] = [Number(found[1]), Number(found[2]), Number(found[3])];
  const real = new Date(Date.UTC(year, month - 1, date));
  return real.toISOString().slice(0, 10) === value;
}

/** Checks the draft before sending (YYYY-MM-DD, from ≤ to, as the server does). */
export function checkDraft(draft: Draft): { filters: Filters } | { error: string } {
  const from = draft.dateFrom.trim();
  const to = draft.dateTo.trim();
  if ([from, to].some((day) => day !== '' && !isDay(day))) return { error: t.filter.dateInvalid };
  if (from !== '' && to !== '' && from > to) return { error: t.filter.dateRange };
  return {
    filters: {
      ...(from === '' ? {} : { dateFrom: from }),
      ...(to === '' ? {} : { dateTo: to }),
    },
  };
}

export function draftDiffers(draft: Draft, filters: Filters): boolean {
  return draft.dateFrom !== (filters.dateFrom ?? '') || draft.dateTo !== (filters.dateTo ?? '');
}

/** The parameters of the list in the address (day range and page). */
export const ADDRESS_KEYS = ['date_from', 'date_to', 'page'] as const;

/** Where the list starts: what a return or reload finds in the address, else the plain list. */
export function listStart(address: Readonly<Record<string, string>>): {
  readonly draft: Draft;
  readonly filters: Filters;
  readonly page: number;
} {
  const draft = { dateFrom: address['date_from'] ?? '', dateTo: address['date_to'] ?? '' };
  const checked = checkDraft(draft);
  if ('error' in checked) return { draft: EMPTY_DRAFT, filters: {}, page: 1 };
  const page = /^[1-9]\d{0,5}$/.test(address['page'] ?? '') ? Number(address['page']) : 1;
  return { draft, filters: checked.filters, page };
}

/** Query parameters of listAdminAssetSnapshots for a page under `filters`. */
export function listQuery(filters: Filters, page: number): Record<string, string | number> {
  return {
    page,
    page_size: PAGE_SIZE,
    ...(filters.dateFrom === undefined ? {} : { date_from: filters.dateFrom }),
    ...(filters.dateTo === undefined ? {} : { date_to: filters.dateTo }),
  };
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** The tabs of the page; the first is the default (left out of the address). */
export const FUND_TABS = ['daily', 'receipts'] as const;
export type FundTab = (typeof FUND_TABS)[number];

/** The tab an address names, else the first. */
export const tabFrom = (value: string | undefined): FundTab =>
  FUND_TABS.find((tab) => tab === value) ?? 'daily';
