import { bridge } from '@couli/contracts-ts';

// Decoding of a delivered custom:<slug> page (contracts/home-schema.json; BR-TEXT-28 to 30). Pure
// functions: every section and every banner item is decoded on its own, a bad one is dropped and
// recorded, the rest stays. Reasons and defaults follow the native home page decoders.

/** What the jump check needs of app.getEnv. */
export interface NativeVersion {
  platform: string;
  app_version: string;
}

export type CardErrorReason =
  | 'unknown_type'
  | 'missing_field'
  | 'bad_type'
  | 'missing_version'
  | 'unsupported_version'
  | 'bad_value'
  | 'duplicate_id'
  | 'bad_action';

/** One dropped section or item. */
export interface CardError {
  type: string;
  /** The section's integer version; null when absent or not an integer. */
  version: number | null;
  reason: CardErrorReason;
}

/** Half-open range [startAt, endAt) in epoch milliseconds; null = not limited. */
export interface ActiveRange {
  startAt: number | null;
  endAt: number | null;
}

export interface BannerItem extends ActiveRange {
  image: string;
  /** alt, else title; null when the entry has neither. */
  name: string | null;
  /** The section's ad_label; the contract has no such field on items. */
  adLabel: string | null;
  action: bridge.RouteTarget;
}

export interface BannerSection extends ActiveRange {
  type: 'banner';
  id: string;
  heightRatio: number;
  items: BannerItem[];
}

export interface ProductSection extends ActiveRange {
  type: 'product_grid';
  id: string;
  title: string | null;
  columns: 1 | 2;
}

export type CustomSection = BannerSection | ProductSection;

export interface CustomPageData {
  version: number;
  sections: CustomSection[];
  errors: CardError[];
}

type Json = Readonly<Record<string, unknown>>;

/** Highest section version this renderer knows, per type. */
const MAX_VERSION: Readonly<Record<CustomSection['type'], number>> = { banner: 1, product_grid: 2 };
const DEFAULT_HEIGHT_RATIO = 0.4;
const DEFAULT_COLUMNS = 2;
const SECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+08:00$/;
const VERSION = /^\d+(?:\.\d+)*$/;

class Dropped extends Error {
  readonly reason: CardErrorReason;

  constructor(reason: CardErrorReason) {
    super(reason);
    this.reason = reason;
  }
}

function record(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function isHttps(value: string): boolean {
  if (!value.startsWith('https://')) return false;
  try {
    return new URL(value).hostname !== '';
  } catch {
    return false;
  }
}

function instant(value: unknown): number | null {
  if (value === undefined) return null;
  const time = typeof value === 'string' && INSTANT.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw new Dropped('bad_value');
  return time;
}

function activeRange(json: Json): ActiveRange {
  const startAt = instant(json['start_at']);
  const endAt = instant(json['end_at']);
  if (startAt !== null && endAt !== null && startAt >= endAt) throw new Dropped('bad_value');
  return { startAt, endAt };
}

function versionParts(value: unknown): number[] | null {
  return typeof value === 'string' && VERSION.test(value) ? value.split('.').map(Number) : null;
}

/** Dotted numbers compared part by part, a missing part is 0; false when either is not a version. */
export function versionAtLeast(version: unknown, minimum: unknown): boolean {
  const a = versionParts(version);
  const b = versionParts(minimum);
  if (a === null || b === null) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/**
 * BR-TEXT-30, client side: a registered in-app route that this App version has, never ExternalPage
 * or a debug_only route (the server rejects those too); WebPage only with an https url. The page
 * cannot read bridge_origins, and other params are left to native, which checks both when the
 * target is opened.
 */
function jumpTarget(value: unknown, env: NativeVersion): bridge.RouteTarget {
  if (value === undefined || value === null) throw new Dropped('missing_field');
  const json = record(value);
  const name = json?.['route'];
  if (json === null || typeof name !== 'string' || !Object.hasOwn(bridge.routes, name)) {
    throw new Dropped('bad_action');
  }
  const route = bridge.routes[name as bridge.RouteName];
  const entry: readonly string[] = route.entry;
  const since: Readonly<Record<string, string | null>> = route.since;
  const params = json['params'] === undefined ? {} : record(json['params']);
  const url = params?.['url'];
  if (
    name === 'ExternalPage' ||
    route.debug_only ||
    !entry.includes('in_app') ||
    params === null ||
    (name === 'WebPage' && !(typeof url === 'string' && isHttps(url))) ||
    !versionAtLeast(env.app_version, since[env.platform])
  ) {
    throw new Dropped('bad_action');
  }
  return value as bridge.RouteTarget;
}

function bannerItem(value: unknown, adLabel: string | null, env: NativeVersion): BannerItem {
  const json = record(value);
  if (json === null) throw new Dropped('bad_type');
  const image = json['image'];
  if (image === undefined || image === null || image === '') throw new Dropped('missing_field');
  if (typeof image !== 'string') throw new Dropped('bad_type');
  if (!isHttps(image)) throw new Dropped('bad_value');
  return {
    ...activeRange(json),
    image,
    name: text(json['alt']) ?? text(json['title']),
    adLabel,
    action: jumpTarget(json['action'], env),
  };
}

function reasonOf(error: unknown): CardErrorReason {
  if (error instanceof Dropped) return error.reason;
  throw error;
}

/** Decodes one section of a known type; bad banner items go to `onItemError`. */
function decodeSection(
  json: Json,
  type: CustomSection['type'],
  seen: Set<string>,
  env: NativeVersion,
  onItemError: (reason: CardErrorReason) => void,
): CustomSection {
  const id = json['id'];
  if (typeof id !== 'string' || id === '') throw new Dropped('missing_field');
  if (seen.has(id)) throw new Dropped('duplicate_id');
  seen.add(id);
  if (json['version'] === undefined) throw new Dropped('missing_version');
  const version = integer(json['version']);
  if (version === null || version < 1 || version > MAX_VERSION[type]) {
    throw new Dropped('unsupported_version');
  }
  const source = record(json['data_source']);
  if (source === null || typeof source['kind'] !== 'string') throw new Dropped('missing_field');
  const props = json['props'] === undefined ? {} : record(json['props']);
  if (props === null || !SECTION_ID.test(id)) throw new Dropped('bad_value');
  const range = activeRange(json);

  if (type === 'banner') {
    if (source['kind'] !== 'static') throw new Dropped('bad_value');
    const { height_ratio: heightRatio = DEFAULT_HEIGHT_RATIO } = props;
    if (typeof heightRatio !== 'number') throw new Dropped('bad_type');
    if (!Number.isFinite(heightRatio) || heightRatio <= 0) throw new Dropped('bad_value');
    if (!Array.isArray(source['items'])) throw new Dropped('missing_field');
    const adLabel = text(json['ad_label']);
    const items: BannerItem[] = [];
    for (const item of source['items'] as unknown[]) {
      try {
        items.push(bannerItem(item, adLabel, env));
      } catch (error) {
        onItemError(reasonOf(error));
      }
    }
    return { type, id, ...range, heightRatio, items };
  }

  const limit = integer(source['limit']);
  if (
    source['kind'] !== 'product_pool' ||
    text(source['pool_id']) === null ||
    limit === null ||
    limit < 1
  ) {
    throw new Dropped('bad_value');
  }
  const { columns: declared = DEFAULT_COLUMNS } = props;
  const columns = integer(declared);
  if (columns === null) throw new Dropped('bad_type');
  if (columns !== 1 && columns !== 2) throw new Dropped('bad_value');
  return { type, id, ...range, title: text(props['title']), columns };
}

export function decodePage(
  page: { version: number; sections: readonly unknown[] },
  env: NativeVersion,
): CustomPageData {
  const sections: CustomSection[] = [];
  const errors: CardError[] = [];
  const seen = new Set<string>();
  for (const value of page.sections) {
    const json = record(value) ?? {};
    const type = text(json['type']) ?? 'unknown';
    const drop = (reason: CardErrorReason): void => {
      errors.push({ type, version: integer(json['version']), reason });
    };
    if (type !== 'banner' && type !== 'product_grid') {
      drop('unknown_type');
      continue;
    }
    try {
      sections.push(decodeSection(json, type, seen, env, drop));
    } catch (error) {
      drop(reasonOf(error));
    }
  }
  return { version: page.version, sections, errors };
}

function isActive(range: ActiveRange, now: number): boolean {
  return (
    (range.startAt === null || range.startAt <= now) && (range.endAt === null || now < range.endAt)
  );
}

/** Sections shown at `now` (BR-TEXT-29); a banner without an active item is not shown. */
export function activeSections(sections: readonly CustomSection[], now: number): CustomSection[] {
  return sections.flatMap((section): CustomSection[] => {
    if (!isActive(section, now)) return [];
    if (section.type === 'product_grid') return [section];
    const items = section.items.filter((item) => isActive(item, now));
    return items.length === 0 ? [] : [{ ...section, items }];
  });
}

/** The first start or end after `now`; null when nothing changes any more. */
export function nextBoundary(sections: readonly CustomSection[], now: number): number | null {
  let next: number | null = null;
  for (const section of sections) {
    for (const range of [section, ...(section.type === 'banner' ? section.items : [])]) {
      for (const time of [range.startAt, range.endAt]) {
        if (time !== null && time > now && (next === null || time < next)) next = time;
      }
    }
  }
  return next;
}
