// Export task helpers: the status shown (a done task past expires_at is expired, as the server
// answers), its BR-TEXT-25 name, and which action a row offers. No copy lives here. The names of a
// status and of a source come from the console dictionary (admin_dict.export_status.*,
// admin_dict.export_resource.*); a code the dictionary has no name for shows the code itself.
import { export_resource, export_status, type Schema } from '@couli/contracts-ts';
import { rawCodePointLength } from '../../text-length.ts';
import { exportsTexts as t } from '../../texts/exports.ts';

export type ExportRow = Schema<'AdminExport'>;
export type ExportStatus = Schema<'AdminExportStatus'>;
export type ExportResource = Schema<'AdminExportResource'>;

interface AdminDictionary {
  readonly texts: Readonly<Record<string, string>>;
}

// The bundled console dictionary (contracts/texts.admin.default.json, BR-TEXT-25). A Vite glob
// keeps the JSON outside this package's TypeScript project while Vite and Vitest inline it.
const loaded = import.meta.glob<AdminDictionary>(
  '../../../../../contracts/texts.admin.default.json',
  { eager: true, import: 'default' },
);
const dictionary: Readonly<Record<string, string>> = Object.values(loaded)[0]?.texts ?? {};

/** The dictionary name of a code (admin_dict.<kind>.<code>), else the code itself. */
function dictLabel(kind: 'export_status' | 'export_resource', code: string): string {
  const key = `admin_dict.${kind}.${code}`;
  const name = Object.hasOwn(dictionary, key) ? dictionary[key] : undefined;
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

/** Day format of the 发起时间 pickers (Beijing days). */
export const DAY_FORMAT = 'YYYY-MM-DD';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYY-MM-DD HH:mm in Beijing time; null shows the dash. */
export function beijingTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return t.dash;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

/** Status as shown: done whose expires_at has come (now included) counts as expired. */
export function shownStatus(row: ExportRow, now: number): ExportStatus {
  if (row.status !== 'done') return row.status;
  if (row.expires_at === null) return 'done';
  const expires = Date.parse(row.expires_at);
  return Number.isNaN(expires) || expires > now ? 'done' : 'expired';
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

/** antd preset Tag colour by status (the text carries the meaning). */
export function statusTagColor(status: ExportStatus): string {
  if (status === 'done') return 'success';
  if (status === 'running' || status === 'pending') return 'processing';
  if (status === 'failed') return 'error';
  return 'default';
}

export function validReason(reason: string): boolean {
  return reason.trim() !== '' && rawCodePointLength(reason) <= REASON_MAX;
}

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
