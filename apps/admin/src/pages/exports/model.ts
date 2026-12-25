// Export task helpers: the status shown (a done task past expires_at is expired, as the server
// answers), its BR-TEXT-25 name, and which action a row offers. No copy lives here. The names of a
// status and of a source come from the console dictionary (admin_dict.export_status.*,
// admin_dict.export_resource.*); a code the dictionary has no name for shows the code itself.
import type { StatusColor, StatusMapping } from '../../components/status-tag/index.ts';
import { export_resource, export_status, type Schema } from '@couli/contracts-ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { exportsTexts as t } from '../../texts/exports.ts';

export type ExportRow = Schema<'AdminExport'>;
export type ExportStatus = Schema<'AdminExportStatus'>;
export type ExportResource = Schema<'AdminExportResource'>;

// Dictionary names are looked up through providers/dict (the bundled dictionary, BR-TEXT-25).

/** The dictionary name of a code (admin_dict.<kind>.<code>), else the code itself. */
function dictLabel(kind: 'export_status' | 'export_resource', code: string): string {
  const name = dictName(kind, code);
  return name === undefined || name === '' ? code : name;
}

/** page_size of the list (contract ≤ 200). */
export const PAGE_SIZE = 20;

/** Reason of an unmasked retry: 1–200 characters (AdminUserReason). */
export const REASON_MAX = 200;

export const STATUSES: readonly ExportStatus[] = export_status;

/** 来源页面 options (enum export_resource, contract order). */
export const RESOURCES: readonly ExportResource[] = export_resource;

/**
 * Interval of the silent rereads while the page shown has a pending or running row. Long enough
 * that a page opened for a moment sends its one read only.
 */
export const POLL_MS = 15_000;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm:ss in Beijing time; null shows the dash. */
export function beijingTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return t.dash;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
}

/** Status as shown: done whose expires_at has come (now included) counts as expired. */
export function shownStatus(row: ExportRow, now: number): ExportStatus {
  if (row.status !== 'done') return row.status;
  if (row.expires_at === null) return 'done';
  const expires = Date.parse(row.expires_at);
  return Number.isNaN(expires) || expires > now ? 'done' : 'expired';
}

/** A file lives 24 hours; the last three are marked. */
const EXPIRING_MS = 3 * 60 * 60 * 1000;

export function expiresSoon(row: ExportRow, now: number): boolean {
  if (shownStatus(row, now) !== 'done' || row.expires_at === null) return false;
  return Date.parse(row.expires_at) - now < EXPIRING_MS;
}

/** Earliest expires_at still ahead of `now` among the done rows (when 【下载】 must go). */
export function nextExpiry(items: readonly ExportRow[], now: number): number | undefined {
  let next: number | undefined;
  for (const item of items) {
    if (item.status !== 'done' || item.expires_at === null) continue;
    const at = Date.parse(item.expires_at);
    if (Number.isNaN(at) || at <= now) continue;
    if (next === undefined || at < next) next = at;
  }
  return next;
}

/** A task still on its way: the page reads its list again until it is final. */
export function inFlight(row: ExportRow): boolean {
  return row.status === 'pending' || row.status === 'running';
}

/** `from` of a Beijing day (YYYY-MM-DD): its 00:00 (inclusive). */
export function dayStart(day: string): string {
  return `${day}T00:00:00+08:00`;
}

/** `to` of a last Beijing day (YYYY-MM-DD): the next day's 00:00 (exclusive). */
export function dayAfter(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + 1));
  return `${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}-${two(next.getUTCDate())}T00:00:00+08:00`;
}

export function statusLabel(status: string): string {
  return dictLabel('export_status', status);
}

export function resourceLabel(resource: string): string {
  return dictLabel('export_resource', resource);
}

const STATUS_COLORS: Readonly<Record<ExportStatus, StatusColor>> = {
  pending: 'processing',
  running: 'processing',
  done: 'success',
  failed: 'error',
  expired: 'default',
  cancelled: 'default',
};

/** Name (from the dictionary) and colour of a status, for StatusTag. */
export function statusMapping(status: ExportStatus): StatusMapping {
  return { [status]: { label: statusLabel(status), color: STATUS_COLORS[status] } };
}

export function validReason(reason: string): boolean {
  return reason.trim() !== '' && rawCodePointLength(reason) <= REASON_MAX;
}

/** A write without a definite answer: no connection, an unreadable answer, a server failure. */
export const outcomeUnknown = (cause: unknown): boolean =>
  !(cause instanceof AdminApiError) ||
  cause.kind !== 'api' ||
  cause.httpStatus >= 500 ||
  cause.code === 50000;

/** data.status of a 30417 answer, when it names a known status. */
export function rejectedStatus(data: unknown): ExportStatus | undefined {
  if (typeof data !== 'object' || data === null || !('status' in data)) return undefined;
  const status: unknown = data.status;
  return STATUSES.find((item) => item === status);
}

/** The address parameters of the list (后台体验 X-1): status tab, 来源页面, 发起时间 and page. */
export const ADDRESS_KEYS = ['status', 'resource', 'from', 'to', 'page'] as const;

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** What an address gives: unknown values left out, a reversed day range dropped. */
export function listStart(values: Readonly<Record<string, string>>): {
  readonly status: ExportStatus | 'all';
  readonly resource: ExportResource | 'all';
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly page: number;
} {
  const day = (value: string | undefined) =>
    value !== undefined && DAY.test(value) ? value : undefined;
  let from = day(values['from']);
  let to = day(values['to']);
  if (from !== undefined && to !== undefined && from > to) {
    from = undefined;
    to = undefined;
  }
  const page = Number(values['page']);
  return {
    status: STATUSES.find((item) => item === values['status']) ?? 'all',
    resource: RESOURCES.find((item) => item === values['resource']) ?? 'all',
    from,
    to,
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}
