// B1-38 (BR-WATCH-22, BR-ATTR-29): what the three listActivities / convertActivity mappings share —
// field cleaning, instants, de-duplication and the https host check. Each platform's parameters and
// field names are in its own activity.ts. A row that cannot be shown (no id, title or valid window)
// is left out; errors never carry an upstream address.
import {
  couponEndAtField,
  UnionError,
  type Platform,
  type UnionActivity,
} from '../domain/types.ts';

// Limits of the contract's Campaign, in characters (code points, as PostgreSQL and JSON Schema count).
const TITLE_MAX = 100;
const SUMMARY_MAX = 500;
const RULES_MAX = 2000;
const URL_MAX = 2048;
/** A cut-off target would convert into another page, so a longer one is null: shown only. */
const TARGET_REF_MAX = 2048;

const ACTIVITY_ID = /^[\w-]{1,64}$/;
const WIRE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export const DAY_MS = 86_400_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Trimmed text cut to `max` characters; blank or not a string → null. */
function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // PostgreSQL text holds no NUL: one such character would fail the whole collection's write.
  const text = value.replaceAll('\u0000', '').trim();
  return text === '' ? null : Array.from(text).slice(0, max).join('').trimEnd();
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** An https cover address (`//…` completed to https), normalized; anything else → null. */
function coverUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const url = parseUrl(text.startsWith('//') ? `https:${text}` : text);
  if (url === null || url.protocol !== 'https:' || url.href.length > URL_MAX) return null;
  return url.href;
}

/** `value` parsed when it is a plain https address on one of `domains` or their subdomains. */
export function httpsUrlOn(value: unknown, domains: readonly string[]): URL | null {
  if (typeof value !== 'string' || !/^https:\/\/\S+$/i.test(value)) return null;
  const url = parseUrl(value);
  if (url === null || url.username !== '' || url.password !== '' || url.port !== '') return null;
  const { hostname } = url;
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
    ? url
    : null;
}

/** The refusal of a conversion answer without a usable promotion address (never quoted). */
export function noPromotionLink(platform: Platform): UnionError {
  return new UnionError(
    'invalid_dto',
    `${platform} convertActivity: no promotion link on an allowed host`,
    platform,
  );
}

/** The promotion address as given; a bare host carries no promotion parameters and is refused. */
export function promotionLink(
  value: unknown,
  domains: readonly string[],
  platform: Platform,
): string {
  const url = httpsUrlOn(value, domains);
  if (url === null || (url.pathname === '/' && url.search === '')) throw noPromotionLink(platform);
  return value as string;
}

/** Epoch milliseconds → ISO 8601 with +08:00; not a representable instant → null. */
export function epochInstant(ms: number): string | null {
  return couponEndAtField(ms).coupon_end_at ?? null;
}

/** `yyyy-MM-dd HH:mm:ss` in Beijing time → ISO 8601 with +08:00; not an existing time → null. */
export function wireInstant(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!WIRE_TIME.test(text)) return null;
  const iso = `${text.replace(' ', 'T')}+08:00`;
  // Date.parse rolls 02-30 over to March: the written time must come back.
  return epochInstant(Date.parse(iso)) === iso ? iso : null;
}

/** `instant` moved by `ms`; copied from the injected Clock's Date (apps/api has no `new Date`). */
export function shiftInstant(instant: Date, ms: number): Date {
  const result = structuredClone(instant);
  result.setTime(instant.getTime() + ms);
  return result;
}

/** One upstream row before the shared checks; ids are the upstream's own text. */
export interface ActivityFields {
  readonly id: string | null;
  readonly title: unknown;
  readonly summary?: unknown;
  readonly rules?: unknown;
  readonly cover?: unknown;
  readonly startAt: string | null;
  readonly endAt: string | null;
  readonly targetRef: string | null;
}

/** The activity of one row, or null when the row is left out (see the header). */
export function toUnionActivity(fields: ActivityFields): UnionActivity | null {
  const { id, startAt, endAt } = fields;
  const title = cleanText(fields.title, TITLE_MAX);
  if (id === null || !ACTIVITY_ID.test(id) || title === null) return null;
  if (startAt === null || endAt === null || Date.parse(startAt) >= Date.parse(endAt)) return null;
  return {
    activityId: id,
    title,
    summary: cleanText(fields.summary, SUMMARY_MAX),
    rules: cleanText(fields.rules, RULES_MAX),
    coverUrl: coverUrl(fields.cover),
    startAt,
    endAt,
    targetRef:
      fields.targetRef !== null && fields.targetRef.length <= TARGET_REF_MAX
        ? fields.targetRef
        : null,
  };
}

/** The mapped rows in upstream order, the first of each activityId. */
export function uniqueActivities(
  rows: readonly unknown[],
  map: (row: unknown) => UnionActivity | null,
): readonly UnionActivity[] {
  const found = new Map<string, UnionActivity>();
  for (const row of rows) {
    const activity = map(row);
    if (activity !== null && !found.has(activity.activityId)) {
      found.set(activity.activityId, activity);
    }
  }
  return [...found.values()];
}
