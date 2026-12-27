// Product pools (contract adminListProductPools … adminRemovePoolItem): addresses, status colours,
// Beijing time, the checks of the forms, the request bodies and how a failed write is read. No copy
// lives here (texts/pools.ts).
import type { Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { CONSOLE_CLOCK } from '../../components/unknown-marker/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { dictName } from '../../providers/dict/index.ts';
import { codePointLength } from '../../text-length.ts';
import { poolsTexts as t } from '../../texts/pools.ts';

export type Pool = Schema<'AdminProductPool'>;
export type PoolStatus = Schema<'AdminProductPoolStatus'>;
export type PoolItem = Schema<'AdminPoolItem'>;
export type ItemStatus = Schema<'AdminPoolItemStatus'>;
export type Candidate = Schema<'AdminPoolCandidate'>;
export type PoolCreate = Schema<'AdminProductPoolCreateRequest'>;
export type PoolUpdate = Schema<'AdminProductPoolUpdateRequest'>;
export type ItemAdd = Schema<'AdminPoolItemAddRequest'>;
export type ItemUpdate = Schema<'AdminPoolItemUpdateRequest'>;
export type PlatformCode = Schema<'PlatformCode'>;

export const MENU_ID = 'pools';
export const LIST_PATH = `/${MENU_ID}`;
export const PERMISSION = 'content.pool';
export const PAGE_SIZE = 20;

export const POOLS_URL = '/admin/v1/product-pools';
export const CANDIDATES_URL = `${POOLS_URL}/candidates`;
export const poolUrl = (poolId: string): string => `${POOLS_URL}/${encodeURIComponent(poolId)}`;
export const itemsUrl = (poolId: string): string => `${poolUrl(poolId)}/items`;
/** A product key is opaque and may hold any printable character (BR-PROD-02). */
export const itemUrl = (poolId: string, productKey: string): string =>
  `${itemsUrl(poolId)}/${encodeURIComponent(productKey)}`;
export const detailPath = (poolId: string): string => `${LIST_PATH}/${encodeURIComponent(poolId)}`;

export const POOL_STATUSES: readonly PoolStatus[] = ['active', 'disabled'];
export const ITEM_STATUSES: readonly ItemStatus[] = ['online', 'offline'];
/** Only these three platforms yield a product key (BR-PROD-03). */
export const SEARCH_PLATFORMS: readonly PlatformCode[] = ['taobao', 'jd', 'pdd'];

export const POOL_STATUS = {
  active: { label: t.poolStatus.active, color: 'success' },
  disabled: { label: t.poolStatus.disabled, color: 'default' },
} satisfies StatusMapping;

export const ITEM_STATUS = {
  online: { label: t.itemStatus.online, color: 'success' },
  offline: { label: t.itemStatus.offline, color: 'default' },
} satisfies StatusMapping;

export const platformName = (code: string): string => dictName('platform', code) ?? code;

export function statusIn<S extends string>(
  statuses: readonly S[],
  value: string | undefined,
): S | undefined {
  return statuses.find((status) => status === value);
}

/** The page number of an address; anything else is page 1. */
export function pageOf(value: string | undefined): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 1 ? page : 1;
}

/** The page to show instead of an empty one behind the last; undefined when `page` is right. */
export function lastPageBefore(page: number, shown: number, total: number): number | undefined {
  if (shown > 0 || page <= 1) return undefined;
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return last < page ? last : undefined;
}

// --- time ------------------------------------------------------------------------------------

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const two = (value: number): string => String(value).padStart(2, '0');

/** Beijing time YYYY-MM-DD HH:mm:ss; text that is not a time is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;
}

/** What a date box shows for a bound; '' for no bound. */
const boundText = (iso: string | null): string => (iso === null ? '' : beijingTime(iso));

/** The bound a date box holds (`YYYY-MM-DD HH:mm:ss`, Beijing time), null for an empty box. */
export function boundOf(text: string): string | null {
  return text === '' ? null : `${text.replace(' ', 'T')}+08:00`;
}

/** Whether an online item is outside its window at `now`; both bounds are inclusive. */
export function windowState(
  item: Pick<PoolItem, 'start_at' | 'end_at'>,
  now: number,
): 'pending' | 'over' | undefined {
  if (item.start_at !== null && now < Date.parse(item.start_at)) return 'pending';
  if (item.end_at !== null && now > Date.parse(item.end_at)) return 'over';
  return undefined;
}

// --- tags ------------------------------------------------------------------------------------

export const TAGS_MAX = 10;
export const TAG_MAX = 16;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** As the server stores a tag: NFKC, trimmed, every inner run of whitespace one space. */
function normalizeTag(tag: string): string {
  return tag.normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

/** Normalized, without blanks and repeats, the first of equal ones kept in place. */
export function normalizeTags(tags: readonly string[]): readonly string[] {
  return [...new Set(tags.map(normalizeTag))].filter((tag) => tag !== '');
}

export function tagsProblem(tags: readonly string[]): 'long' | 'control' | 'many' | undefined {
  if (tags.some((tag) => CONTROL.test(tag))) return 'control';
  if (tags.some((tag) => codePointLength(tag) > TAG_MAX)) return 'long';
  return tags.length > TAGS_MAX ? 'many' : undefined;
}

/**
 * The `tag` filter of a box: undefined for an empty box (no filter), null for a value the server
 * refuses, only spaces included.
 */
export function tagFilterOf(text: string): string | undefined | null {
  if (text === '') return undefined;
  const tag = normalizeTag(text);
  return tag === '' || tagsProblem([tag]) !== undefined ? null : tag;
}

// --- pool form -------------------------------------------------------------------------------

const NAME_MAX = 64;

export interface PoolDraft {
  readonly name: string;
  readonly status: PoolStatus;
}

export const poolDraftOf = (pool: Pool | undefined): PoolDraft =>
  pool === undefined ? { name: '', status: 'active' } : { name: pool.name, status: pool.status };

export function nameValid(name: string): boolean {
  const length = codePointLength(name);
  return length >= 1 && length <= NAME_MAX;
}

/** Only what differs from the pool as read; undefined when nothing does. */
export function poolUpdateOf(pool: Pool, draft: PoolDraft): PoolUpdate | undefined {
  const name = draft.name.trim();
  if (name === pool.name && draft.status === pool.status) return undefined;
  return {
    ...(name === pool.name ? {} : { name }),
    ...(draft.status === pool.status ? {} : { status: draft.status }),
    expected_revision: pool.revision,
  };
}

/** After a conflict: what the operator changed stays, the rest becomes the latest value. */
export function rebased(draft: PoolDraft, before: Pool, latest: Pool): PoolDraft {
  return {
    name: draft.name.trim() === before.name ? latest.name : draft.name,
    status: draft.status === before.status ? latest.status : draft.status,
  };
}

/** The pool already has every value the update asked for. */
export function hasUpdate(pool: Pool, update: PoolUpdate): boolean {
  return (
    (update.name === undefined || update.name === pool.name) &&
    (update.status === undefined || update.status === pool.status)
  );
}

/** A lowercase UUIDv7: the server refuses any other version. */
export function newPoolId(now: number = CONSOLE_CLOCK.now()): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  let ms = now;
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

// --- item settings ---------------------------------------------------------------------------

/** int32 of the contract. */
export const SORT_MAX = 2_147_483_647;
export const LINK_MAX = 4000;
export const KEYWORD_MAX = 100;

export interface Settings {
  readonly sort: number | null;
  /** Beijing time as the date boxes hold it; '' for no bound. */
  readonly start: string;
  readonly end: string;
  readonly tags: readonly string[];
}

export const NEW_SETTINGS: Settings = { sort: 0, start: '', end: '', tags: [] };

export const settingsOf = (item: PoolItem): Settings => ({
  sort: item.sort,
  start: boundText(item.start_at),
  end: boundText(item.end_at),
  tags: item.tags,
});

const sameTags = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((tag, index) => tag === right[index]);

export const sameSettings = (left: Settings, right: Settings): boolean =>
  left.sort === right.sort &&
  left.start === right.start &&
  left.end === right.end &&
  sameTags(left.tags, right.tags);

export type SettingsField = 'sort' | 'end_at' | 'tags';
export type SettingsErrors = Partial<Record<SettingsField, string>>;

/** The checks made before sending; empty when the settings may be sent. */
export function settingsErrors({ sort, start, end, tags }: Settings): SettingsErrors {
  const problem = tagsProblem(tags);
  return {
    ...(sort !== null && Number.isInteger(sort) && sort >= 0 && sort <= SORT_MAX
      ? {}
      : { sort: t.settings.sortInvalid }),
    // Texts of one format order as text.
    ...(start !== '' && end !== '' && end <= start ? { end_at: t.settings.windowInvalid } : {}),
    ...(problem === undefined ? {} : { tags: t.settings.tagsProblem[problem] }),
  };
}

/** The errors of a 20001 that names settings fields. */
export function refusedSettings(cause: unknown): SettingsErrors {
  const fields = fieldsOf(cause);
  return {
    ...(fields.includes('sort') ? { sort: t.settings.sortInvalid } : {}),
    ...(fields.includes('end_at') || fields.includes('start_at')
      ? { end_at: t.settings.windowInvalid }
      : {}),
    ...(fields.includes('tags') ? { tags: t.settings.tagsRefused } : {}),
  };
}

export const noErrors = (errors: object): boolean => Object.keys(errors).length === 0;

/**
 * The body of an add. The order and the window are always sent; no tags means none are sent, so a
 * product already in the pool keeps its own.
 */
export function itemAddOf(
  source: { readonly link_text: string } | { readonly item_ref: string },
  settings: Settings,
): ItemAdd {
  return {
    ...source,
    sort: settings.sort ?? 0,
    start_at: boundOf(settings.start),
    end_at: boundOf(settings.end),
    ...(settings.tags.length === 0 ? {} : { tags: [...settings.tags] }),
  };
}

/** Only what differs from the item as read (no tags left: `[]`); undefined when nothing does. */
export function itemUpdateOf(item: PoolItem, settings: Settings): ItemUpdate | undefined {
  const before = settingsOf(item);
  if (sameSettings(before, settings) || settings.sort === null) return undefined;
  return {
    ...(settings.sort === before.sort ? {} : { sort: settings.sort }),
    ...(settings.start === before.start ? {} : { start_at: boundOf(settings.start) }),
    ...(settings.end === before.end ? {} : { end_at: boundOf(settings.end) }),
    ...(sameTags(settings.tags, before.tags) ? {} : { tags: [...settings.tags] }),
  };
}

/**
 * An add answers with the item alone; only an insert gives it the same two times, an overwrite
 * keeps the older created_at.
 */
export const wasInserted = (item: PoolItem): boolean =>
  Date.parse(item.created_at) === Date.parse(item.updated_at);

/** `more` behind `rows`, without products already there: union pages may repeat one. */
export function mergeCandidates(
  rows: readonly Candidate[],
  more: readonly Candidate[],
): readonly Candidate[] {
  const seen = new Set(rows.map((row) => row.product_key));
  const added: Candidate[] = [];
  for (const row of more) {
    if (seen.has(row.product_key)) continue;
    seen.add(row.product_key);
    added.push(row);
  }
  return [...rows, ...added];
}

// --- failures --------------------------------------------------------------------------------

export function codeOf(cause: unknown): number | undefined {
  return cause instanceof AdminApiError ? cause.code : undefined;
}

function dataOf(cause: unknown): Readonly<Record<string, unknown>> {
  const data: unknown = cause instanceof AdminApiError ? cause.data : undefined;
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

export function fieldsOf(cause: unknown): readonly unknown[] {
  const fields = dataOf(cause)['fields'];
  return Array.isArray(fields) ? fields : [];
}

/**
 * Whether a failed write may have been applied. For a write that asks the union first (an add,
 * putting an item on the shelf) 50401 is a definite answer although its status is 504: the union
 * did not answer and nothing was changed.
 */
export function outcomeUnknown(cause: unknown, asksUnion: boolean): boolean {
  if (asksUnion && cause instanceof AdminApiError && cause.kind === 'api' && cause.code === 50401)
    return false;
  return writeOutcomeUnknown(cause);
}

/** What a definite refusal says to the operator. */
export function refusalText(cause: unknown): string {
  const e = t.errors;
  switch (codeOf(cause)) {
    case 10403:
      return e.forbidden;
    case 20001:
      return e.invalid;
    case 30131:
      return e.unsupported;
    case 30132:
      return e.unrecognized;
    case 30141:
      return e.offShelf;
    case 30143:
      return e.expired;
    case 30147:
      return e.blocked;
    case 30701:
      return e.poolMissing;
    case 50401:
      return e.noAnswer;
    default:
  }
  if (!(cause instanceof AdminApiError) || cause.kind !== 'api') return e.refused(e.noReason);
  if (cause.retryAfterSeconds !== undefined) return e.limited(cause.retryAfterSeconds);
  return e.refused(cause.msg.trim() === '' ? e.noReason : cause.msg);
}

export interface SearchFailure {
  readonly text: string;
  /** Searching again may help. */
  readonly retry: boolean;
  /** The page asked for no longer exists: only a new search helps. */
  readonly expired: boolean;
}

export function searchFailure(cause: unknown, platform: PlatformCode): SearchFailure {
  const name = platformName(platform);
  const code = codeOf(cause);
  const fixed = (text: string) => ({ text, retry: false, expired: false });
  if (code === 20001 && fieldsOf(cause).includes('cursor'))
    return { text: t.add.searchExpired, retry: false, expired: true };
  if (code === 30131) return fixed(t.add.searchUnsupported(name));
  if (code === 10403) return fixed(t.errors.forbidden);
  if (code === 50304)
    return dataOf(cause)['reason'] === 'search_disabled'
      ? fixed(t.add.searchDisabled(name))
      : { text: t.add.searchUnavailable(name), retry: true, expired: false };
  const limited = cause instanceof AdminApiError ? cause.retryAfterSeconds : undefined;
  return {
    text: limited === undefined ? t.add.searchFailed : t.errors.limited(limited),
    retry: true,
    expired: false,
  };
}
