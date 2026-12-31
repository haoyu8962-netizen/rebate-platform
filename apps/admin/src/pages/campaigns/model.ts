// Marketing campaigns (/admin/v1/campaigns): the list query and its address, the form draft with
// its checks, and the request bodies. Times are typed and shown in Beijing time.
import { platform as PLATFORM_CODES, type Schema } from '@couli/contracts-ts';
import type { StatusMapping } from '../../components/status-tag/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { dictName } from '../../providers/dict/index.ts';
import { codePointLength } from '../../text-length.ts';
import { campaignsTexts as t } from '../../texts/campaigns.ts';

export type Campaign = Schema<'AdminCampaign'>;
export type CampaignPage = Schema<'AdminCampaignList'>;
export type CreateRequest = Schema<'AdminCampaignCreateRequest'>;
export type UpdateRequest = Schema<'AdminCampaignUpdateRequest'>;
export type PlatformCode = Schema<'PlatformCode'>;
export type Source = Schema<'CampaignSource'>;

/** Address of the page (a subpage of 首页配置, no sidebar item). */
export const CAMPAIGNS_PATH = '/campaigns';
export const CAMPAIGNS_URL = '/admin/v1/campaigns';
export const campaignUrl = (id: string): string => `${CAMPAIGNS_URL}/${encodeURIComponent(id)}`;
export const PAGE_SIZE = 20;
export const PLATFORMS: readonly PlatformCode[] = PLATFORM_CODES;
export const SOURCES: readonly Source[] = ['api', 'manual'];

export function platformLabel(code: string): string {
  return dictName('platform', code) ?? code;
}

export const VISIBILITY = {
  shown: { label: t.visibility.shown, color: 'success' },
  admin: { label: t.visibility.admin, color: 'default' },
  text_blocked: { label: t.visibility.text_blocked, color: 'warning' },
} satisfies StatusMapping;

export interface Filters {
  readonly platform?: PlatformCode | undefined;
  readonly source?: Source | undefined;
  readonly hidden?: boolean | undefined;
}

export const NO_FILTERS: Filters = {};
export const ADDRESS_KEYS = ['platform', 'source', 'hidden', 'page'] as const;

/** Query parameters of the filters; also what the address keeps. */
export function queryOf(filters: Filters): Record<string, string> {
  return {
    ...(filters.platform === undefined ? {} : { platform: filters.platform }),
    ...(filters.source === undefined ? {} : { source: filters.source }),
    ...(filters.hidden === undefined ? {} : { hidden: String(filters.hidden) }),
  };
}

/** Where the list starts: the conditions a return or reload finds in the address. */
export function listStart(address: Readonly<Record<string, string>>): {
  readonly filters: Filters;
  readonly page: number;
} {
  const page = address['page'] ?? '';
  return {
    filters: {
      platform: PLATFORMS.find((code) => code === address['platform']),
      source: SOURCES.find((code) => code === address['source']),
      hidden:
        address['hidden'] === 'true' ? true : address['hidden'] === 'false' ? false : undefined,
    },
    page: /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1,
  };
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** YYYY-MM-DD HH:mm:ss in Beijing time; unreadable input is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/** A Beijing wall-clock time of the date control as sent. */
export function beijingIso(text: string): string {
  return `${text.replace(' ', 'T')}+08:00`;
}

export interface Draft {
  readonly platform: PlatformCode | undefined;
  readonly title: string;
  readonly start_at: string;
  readonly end_at: string;
  readonly summary: string;
  readonly rules: string;
  readonly cover_url: string;
}
export type Field = keyof Draft;
export type Errors = Partial<Record<Field, string>>;

export const LIMITS = { title: 100, summary: 500, rules: 2000, cover_url: 2048 } as const;

export function draftOf(row: Campaign | undefined): Draft {
  return {
    platform: row?.platform,
    title: row?.title ?? '',
    start_at: row === undefined ? '' : beijingTime(row.start_at),
    end_at: row === undefined ? '' : beijingTime(row.end_at),
    summary: row?.summary ?? '',
    rules: row?.rules ?? '',
    cover_url: row?.cover_url ?? '',
  };
}

/** The address as sent, null when it is not a complete https address. */
function httpsUrl(text: string): string | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Checks the draft; times and cover only when the operator may change them (not `collected`).
 * `before` is the draft an edit began with: its untouched times are cut to the second, so their
 * order is not judged again.
 */
export function checkDraft(draft: Draft, collected: boolean, before?: Draft): Errors {
  const errors: Errors = {};
  if (draft.platform === undefined) errors.platform = t.errors.platformRequired;
  if (draft.title.trim() === '') errors.title = t.errors.titleRequired;
  for (const field of ['title', 'summary', 'rules'] as const)
    if (codePointLength(draft[field]) > LIMITS[field])
      errors[field] = t.errors.tooLong(LIMITS[field]);
  if (collected) return errors;
  if (draft.start_at === '') errors.start_at = t.errors.startRequired;
  if (draft.end_at === '') errors.end_at = t.errors.endRequired;
  // Same fixed-width format on both sides: text order is time order.
  else if (
    draft.start_at !== '' &&
    draft.end_at <= draft.start_at &&
    (draft.start_at !== before?.start_at || draft.end_at !== before.end_at)
  )
    errors.end_at = t.errors.order;
  if (draft.cover_url.trim() !== '') {
    const url = httpsUrl(draft.cover_url);
    if (url === null || url.length > LIMITS.cover_url) errors.cover_url = t.errors.cover;
  }
  return errors;
}

/** The body of a create; the draft passed `checkDraft`. */
export function createBody(id: string, platform: PlatformCode, draft: Draft): CreateRequest {
  const summary = draft.summary.trim();
  const rules = draft.rules.trim();
  const cover = httpsUrl(draft.cover_url);
  return {
    campaign_id: id,
    platform,
    title: draft.title.trim(),
    start_at: beijingIso(draft.start_at),
    end_at: beijingIso(draft.end_at),
    ...(summary === '' ? {} : { summary }),
    ...(rules === '' ? {} : { rules }),
    ...(cover === null ? {} : { cover_url: cover }),
  };
}

/**
 * Only the fields that were changed (an emptied optional one is null). A collected campaign's times
 * and cover follow the union and are never sent (20001). `earlier` is what was sent without a
 * definite answer: those fields go again even at their old value, which may no longer be the
 * stored one.
 */
export function updateBody(
  row: Campaign,
  draft: Draft,
  earlier: UpdateRequest = {},
): UpdateRequest {
  const before = draftOf(row);
  const changed = (field: Field): boolean => draft[field] !== before[field];
  const again = (field: keyof UpdateRequest): boolean => field in earlier;
  const text = (value: string): string | null => (value.trim() === '' ? null : value.trim());
  const title = draft.title.trim();
  const summary = text(draft.summary);
  const rules = text(draft.rules);
  const own = row.source === 'manual';
  const cover = httpsUrl(draft.cover_url);
  return {
    ...(again('title') || (changed('title') && title !== row.title) ? { title } : {}),
    ...(again('summary') || (changed('summary') && summary !== row.summary) ? { summary } : {}),
    ...(again('rules') || (changed('rules') && rules !== row.rules) ? { rules } : {}),
    ...(own && (again('start_at') || changed('start_at'))
      ? { start_at: beijingIso(draft.start_at) }
      : {}),
    ...(own && (again('end_at') || changed('end_at')) ? { end_at: beijingIso(draft.end_at) } : {}),
    ...(own && (again('cover_url') || (changed('cover_url') && cover !== row.cover_url))
      ? { cover_url: cover }
      : {}),
  };
}

/** The errors beside the fields a 20001 names. */
export function serverErrors(cause: unknown): Errors {
  const texts: Readonly<Record<Field, string>> = {
    platform: t.errors.platformInvalid,
    title: t.errors.text,
    summary: t.errors.text,
    rules: t.errors.text,
    start_at: t.errors.timeInvalid,
    end_at: t.errors.timeInvalid,
    cover_url: t.errors.cover,
  };
  const errors: Errors = {};
  for (const field of Object.keys(texts) as Field[])
    if (fieldsOf(cause).includes(field)) errors[field] = texts[field];
  return errors;
}

function fieldsOf(cause: unknown): readonly unknown[] {
  if (!(cause instanceof AdminApiError)) return [];
  const { data } = cause;
  return typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields)
    ? (data.fields as unknown[])
    : [];
}

export const codeOf = (cause: unknown): number | undefined =>
  cause instanceof AdminApiError ? cause.code : undefined;

/** UUIDv7 (contract Id): 48 bits of milliseconds, then random bits around version and variant. */
export function newCampaignId(now: number = Date.now()): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  let rest = now;
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
