// The operation slots that have a form (F1-16a; BR-TEXT-26, 28–30): where each one may stand, what
// a new one starts as and which fields its items have. Everything else stays with the JSON text.
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { poolsTexts } from '../../../texts/pools.ts';
import { rawCodePointLength } from '../../../text-length.ts';
import { normalizeTags, tagsProblem } from '../../pools/model.ts';
import { HOME_KEY, isCustomPage } from '../model.ts';
import {
  firstAction,
  isRecord,
  itemsOf,
  propOf,
  stillRefused,
  type Errors,
  type Json,
} from './convert.ts';
import { EXTERNAL_ROUTE, targetProblems, type TargetProblem } from './target.ts';

const t = homeConfigTexts.slots;

export type SlotKind = keyof typeof t.kinds;
export type ItemKind = 'picture' | 'icon';

export interface Slot {
  readonly kind: SlotKind;
  /** The page_key, or CUSTOM_PAGES. */
  readonly page: string;
  readonly type: 'banner' | 'icon_grid' | 'popup' | 'notice_bar' | 'product_grid';
  /** The one id the contract accepts in this place. */
  readonly id?: string;
  /** At most one on the page. */
  readonly single?: true;
  /** What the items are; none for the popup, the notice bar and the product list. */
  readonly items?: ItemKind;
  readonly maxItems?: number;
  /** Items must have a title of at most this length; without it a title is optional. */
  readonly titleMax?: number;
  /** An empty page falls back to the client's built-in grid. */
  readonly removedWhenEmpty?: true;
  readonly allowExternal: boolean;
  /** Everything of a new section but its id. */
  readonly start: Json;
}

const STATIC = { kind: 'static', items: [] } as const;
const BANNER = {
  type: 'banner',
  version: 1,
  ad_label: t.promotion,
  props: { height_ratio: 0.4, autoplay_ms: 4000 },
  data_source: STATIC,
} as const;

export const ME_KEY = 'me';
export const SEARCH_KEY = 'search';
/** The `page` of the slots every custom page has. */
const CUSTOM_PAGES = 'custom:*';
/** The server gives at most this many products at a time, and H5 shows the first batch only. */
export const PRODUCTS_MAX = 20;
/** Pages that can be chosen before they are saved for the first time. */
export const SLOT_PAGES: readonly string[] = [HOME_KEY, ME_KEY, SEARCH_KEY];

export const SLOTS: readonly Slot[] = [
  {
    kind: 'banner',
    page: HOME_KEY,
    type: 'banner',
    items: 'picture',
    allowExternal: true,
    start: BANNER,
  },
  {
    kind: 'icons',
    page: HOME_KEY,
    type: 'icon_grid',
    items: 'icon',
    allowExternal: true,
    start: {
      type: 'icon_grid',
      version: 1,
      props: { columns: 5, rows: 2 },
      data_source: STATIC,
    },
  },
  {
    kind: 'popup',
    page: HOME_KEY,
    type: 'popup',
    single: true,
    allowExternal: true,
    start: {
      type: 'popup',
      version: 1,
      props: { daily_max: 1, time_window: ['09:00', '22:00'] },
      data_source: STATIC,
    },
  },
  {
    kind: 'notice',
    page: HOME_KEY,
    type: 'notice_bar',
    allowExternal: true,
    start: { type: 'notice_bar', version: 1, props: {}, data_source: { kind: 'api' } },
  },
  {
    kind: 'services',
    page: ME_KEY,
    type: 'icon_grid',
    id: 'more_services',
    single: true,
    items: 'icon',
    maxItems: 12,
    titleMax: 6,
    removedWhenEmpty: true,
    allowExternal: false,
    start: { type: 'icon_grid', version: 1, props: { columns: 4 }, data_source: STATIC },
  },
  {
    kind: 'searchBanner',
    page: SEARCH_KEY,
    type: 'banner',
    id: 'search_top',
    single: true,
    items: 'picture',
    allowExternal: false,
    start: BANNER,
  },
  {
    kind: 'pageBanner',
    page: CUSTOM_PAGES,
    type: 'banner',
    items: 'picture',
    allowExternal: false,
    // autoplay_ms does nothing on these pages.
    start: { ...BANNER, props: { height_ratio: 0.4 } },
  },
  {
    kind: 'products',
    page: CUSTOM_PAGES,
    type: 'product_grid',
    allowExternal: false,
    start: {
      type: 'product_grid',
      version: 1,
      props: { columns: 2 },
      data_source: { kind: 'product_pool', limit: PRODUCTS_MAX },
    },
  },
];

/** The slots of a page. */
export function slotsOn(pageKey: string): readonly Slot[] {
  const page = isCustomPage(pageKey) ? CUSTOM_PAGES : pageKey;
  return SLOTS.filter((slot) => slot.page === page);
}

/** The slot whose form can edit this section; undefined: only the JSON text can. */
export function slotOf(pageKey: string, section: unknown): Slot | undefined {
  if (!isRecord(section)) return undefined;
  const slot = slotsOn(pageKey).find(
    (one) => one.type === section['type'] && (one.id === undefined || one.id === section['id']),
  );
  if (slot === undefined || ('props' in section && !isRecord(section['props']))) return undefined;
  const source = section['data_source'];
  const kind = isRecord(source) ? source['kind'] : undefined;
  // Hand-written notices and products of a union stay with the JSON text.
  if (slot.type === 'notice_bar') return kind === 'api' ? slot : undefined;
  if (slot.type === 'product_grid') return kind === 'product_pool' ? slot : undefined;
  return itemsOf(section) === undefined ? undefined : slot;
}

/** Whether one more of this slot fits; on `me` and `search` the page holds one section at all. */
export function canAdd(slot: Slot, sections: readonly unknown[]): boolean {
  if (slot.id !== undefined) return sections.length === 0;
  return (
    slot.single !== true ||
    !sections.some((section) => isRecord(section) && section['type'] === slot.type)
  );
}

export function newSection(slot: Slot, sections: readonly unknown[]): Json {
  const taken = new Set(sections.map((section) => (isRecord(section) ? section['id'] : undefined)));
  let id = slot.id ?? (slot.single === true ? slot.type : `${slot.type}_1`);
  for (let n = 2; slot.id === undefined && taken.has(id); n += 1) id = `${slot.type}_${n}`;
  return { id, ...slot.start };
}

/** Where a new section goes: at the end, but above the endless product feed. */
export function placeOfNew(sections: readonly unknown[]): number {
  const feed = sections.findIndex(
    (section) => isRecord(section) && section['type'] === 'feed_infinite',
  );
  return feed === -1 ? sections.length : feed;
}

/**
 * The promotion label users see: the server writes it on search and custom pages, on home the
 * section's own counts.
 */
export function adLabelOf(slot: Slot, section: Json): string | undefined {
  if (slot.type !== 'banner') return undefined;
  const label = slot.page === HOME_KEY ? section['ad_label'] : t.promotion;
  return typeof label === 'string' ? label : undefined;
}

const TIME_OF_DAY = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The two ends of the daily window as typed; undefined for a shape the form does not know. */
export function windowOf(value: unknown): readonly [string, string] | undefined {
  if (value === undefined) return ['', ''];
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [from, to] = value as unknown[];
  return typeof from === 'string' && typeof to === 'string' ? [from, to] : undefined;
}

function msOf(record: Json, key: 'start_at' | 'end_at'): number | undefined {
  const value = record[key];
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Every check of the forms and who stands behind it. `open`: only the form asks for it, the contract
 * and the server's save check accept the section without it. `refused`: the contract
 * (contracts/home-schema.json, adminCreatePageConfigVersion) or the save check turns it down.
 */
const CHECKS = {
  // Optional in static_item, icon_grid_item and section_popup.
  image: 'open',
  icon: 'open',
  noTarget: 'open',
  daily: 'open',
  noWindow: 'open',
  // time_window fixes the form of each end, not their order; items has no minItems.
  windowOrder: 'open',
  empty: 'open',
  // On home a target is route_target: its params are open, apart from the url of ExternalPage.
  homeParam: 'open',
  // data_source_product_pool.limit has no maximum.
  overLimit: 'open',
  // section_popup: lottie requires image; time_of_day.
  lottieImage: 'refused',
  windowFormat: 'refused',
  // BR-TEXT-29: start before end, an item inside its section's range.
  order: 'refused',
  outside: 'refused',
  // badge: 1 or 2 characters with kind text.
  badge: 'refused',
  // route_target: a named route; in_app_target: no ExternalPage, params as in routes.json.
  route: 'refused',
  param: 'refused',
  // data_source_product_pool: pool_id and limit are required; tags, when there, are 1 to 10
  // of 16 characters, blank ones not counted.
  pool: 'refused',
  limit: 'refused',
  tags: 'refused',
  // me_item and slot_me_more_services.
  title: 'refused',
  titleLong: 'refused',
  tooMany: 'refused',
} as const satisfies Readonly<Record<string, 'open' | 'refused'>>;

interface Problem {
  readonly check: keyof typeof CHECKS;
  readonly text: string;
}
type Problems = Readonly<Record<string, Problem>>;

const textsOf = (problems: Problems): Errors =>
  Object.fromEntries(Object.entries(problems).map(([path, { text }]) => [path, text]));

function rangeProblems(record: Json, outer?: Json): Problems {
  const start = msOf(record, 'start_at');
  const end = msOf(record, 'end_at');
  if (start !== undefined && end !== undefined && start >= end)
    return { end_at: { check: 'order', text: t.errors.order } };
  if (outer === undefined) return {};
  const from = msOf(outer, 'start_at') ?? Number.NEGATIVE_INFINITY;
  const to = msOf(outer, 'end_at') ?? Number.POSITIVE_INFINITY;
  const outside: Problem = { check: 'outside', text: t.errors.outside };
  return {
    ...(start !== undefined && (start < from || start >= to) ? { start_at: outside } : {}),
    ...(end !== undefined && (end > to || end <= from) ? { end_at: outside } : {}),
  };
}

function actionProblems(slot: Slot, action: Json | undefined, required: boolean): Problems {
  const checkOf = (path: string, reason: TargetProblem['reason']): Problem['check'] => {
    if (action === undefined) return 'noTarget';
    if (path === 'route') return 'route';
    if (slot.page !== HOME_KEY || path === 'params') return 'param';
    // On home the save check reads one parameter, and not its length.
    const read = action['route'] === EXTERNAL_ROUTE && path === 'params.url' && reason !== 'long';
    return read ? 'param' : 'homeParam';
  };
  return Object.fromEntries(
    Object.entries(targetProblems(action, { allowExternal: slot.allowExternal, required })).map(
      ([path, { reason, text }]) => [`action.${path}`, { check: checkOf(path, reason), text }],
    ),
  );
}

function itemProblems(slot: Slot, item: Json, section: Json): Problems {
  const problems: Record<string, Problem> = { ...rangeProblems(item, section) };
  if (slot.items === 'picture') {
    if (item['image'] === undefined) problems['image'] = { check: 'image', text: t.errors.image };
  } else {
    if (item['icon'] === undefined && item['image'] === undefined)
      problems['icon'] = { check: 'icon', text: t.errors.icon };
    const title = item['title'];
    if (slot.titleMax !== undefined) {
      if (title === undefined) problems['title'] = { check: 'title', text: t.errors.title };
      else if (typeof title === 'string' && rawCodePointLength(title) > slot.titleMax)
        problems['title'] = { check: 'titleLong', text: t.errors.titleLong(slot.titleMax) };
    }
    const badge = item['badge'];
    if (isRecord(badge) && badge['kind'] === 'text') {
      const text = badge['text'];
      const length = typeof text === 'string' ? rawCodePointLength(text) : 0;
      if (length < 1 || length > 2)
        problems['badge.text'] = { check: 'badge', text: t.errors.badge };
    }
  }
  const action = item['action'];
  if (action === undefined || isRecord(action))
    Object.assign(problems, actionProblems(slot, action, true));
  return problems;
}

function windowCheck(value: unknown): Problem['check'] | undefined {
  if (value === undefined) return 'noWindow';
  const daily = windowOf(value);
  if (daily === undefined) return undefined;
  if (!daily.every((time) => TIME_OF_DAY.test(time))) return 'windowFormat';
  return daily[0] < daily[1] ? undefined : 'windowOrder';
}

/** The tags of a product list; undefined for a shape the form does not know. */
export function tagsOf(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const tags = value as unknown[];
  return tags.every((tag) => typeof tag === 'string') ? tags : undefined;
}

function productProblems(section: Json): Problems {
  const problems: Record<string, Problem> = {};
  const source = isRecord(section['data_source']) ? section['data_source'] : {};
  const { pool_id: pool, limit } = source;
  if (pool === undefined || pool === '')
    problems['data_source.pool_id'] = { check: 'pool', text: t.products.errors.pool };
  if (!Number.isSafeInteger(limit) || Number(limit) < 1)
    problems['data_source.limit'] = { check: 'limit', text: t.products.errors.limit };
  else if (Number(limit) > PRODUCTS_MAX)
    problems['data_source.limit'] = { check: 'overLimit', text: t.products.errors.limit };
  const tags = tagsOf(source['tags']);
  const wrong = tagsProblem(tags ?? []);
  if (source['tags'] !== undefined && tags !== undefined && normalizeTags(tags).length === 0)
    problems['data_source.tags'] = { check: 'tags', text: t.products.errors.noTags };
  else if (wrong !== undefined)
    problems['data_source.tags'] = {
      check: 'tags',
      text: poolsTexts.settings.tagsProblem[wrong],
    };
  return problems;
}

function slotProblems(slot: Slot, section: Json): Problems {
  const problems: Record<string, Problem> = { ...rangeProblems(section) };
  if (slot.type === 'product_grid') Object.assign(problems, productProblems(section));
  if (slot.type === 'popup') {
    if (propOf(section, 'image') === undefined)
      problems['props.image'] =
        propOf(section, 'lottie') === undefined
          ? { check: 'image', text: t.errors.image }
          : { check: 'lottieImage', text: homeConfigTexts.popupAsset.needImage };
    if (propOf(section, 'daily_max') === undefined)
      problems['props.daily_max'] = { check: 'daily', text: t.errors.daily };
    const check = windowCheck(propOf(section, 'time_window'));
    if (check !== undefined) problems['props.time_window'] = { check, text: t.errors.window };
    const action = firstAction(section);
    if (isRecord(action))
      for (const [path, problem] of Object.entries(actionProblems(slot, action, false)))
        problems[`data_source.items.0.${path}`] = problem;
  }
  if (slot.items !== undefined) {
    const items = itemsOf(section) ?? [];
    if (items.length === 0 && slot.removedWhenEmpty !== true)
      problems['data_source.items'] = { check: 'empty', text: t.errors.empty };
    if (slot.maxItems !== undefined && items.length > slot.maxItems)
      problems['data_source.items'] = { check: 'tooMany', text: t.errors.tooMany(slot.maxItems) };
    items.forEach((item, index) => {
      if (!isRecord(item)) return;
      for (const [path, problem] of Object.entries(itemProblems(slot, item, section)))
        problems[`data_source.items.${index}.${path}`] = problem;
    });
  }
  return problems;
}

/** What the forms check before filling in, by path in the section; the rest is the server's. */
export function slotErrors(slot: Slot, section: Json): Errors {
  return textsOf(slotProblems(slot, section));
}

/**
 * What keeps the form from filling in. Except on `me`, an `open` problem that was there when the
 * section was read and was not touched since does not block; what would be refused on saving always
 * does. `keys` as for `stillRefused`.
 */
export function blockingErrors(
  slot: Slot,
  section: Json,
  read: Json,
  keys: readonly number[],
): Errors {
  const problems = slotProblems(slot, section);
  // The contract closes the items of `me`: every check there is its own.
  if (slot.page === ME_KEY) return textsOf(problems);
  const untouched = new Map<string, Problem['check']>();
  for (const [path, { check, text }] of Object.entries(slotProblems(slot, read))) {
    if (CHECKS[check] !== 'open') continue;
    // A target counts as one value: another page may lack a parameter of the same name.
    const field = /^.*?\.action(?=\.)/.exec(path)?.[0] ?? path;
    for (const now of Object.keys(stillRefused([field], read, section, keys, text)))
      untouched.set(now + path.slice(field.length), check);
  }
  return textsOf(
    Object.fromEntries(
      Object.entries(problems).filter(([path, { check }]) => untouched.get(path) !== check),
    ),
  );
}

/** A refused path in words: which section, which item, which field; '' outside sections. */
export function positionOf(path: string, pageKey: string, sections: readonly unknown[]): string {
  const [root, number, ...rest] = path.split('.');
  if (root !== 'sections' || number === undefined || !/^\d+$/.test(number)) return '';
  const section = sections[Number(number)];
  const slot = slotOf(pageKey, section);
  const type = isRecord(section) ? section['type'] : undefined;
  const name = slot === undefined ? (typeof type === 'string' ? type : '') : t.kinds[slot.kind];
  const words = [t.sectionAt(Number(number) + 1, name)];
  const fields: Readonly<Record<string, string>> =
    slot?.type === 'product_grid' ? { ...t.fields, ...t.products.fields } : t.fields;
  rest.forEach((key, index) => {
    if (rest[index - 1] === 'items' && /^\d+$/.test(key)) words.push(t.itemAt(Number(key) + 1));
    else if (Object.hasOwn(fields, key)) words.push(fields[key] ?? key);
  });
  return t.position(words.join(t.pathSeparator));
}
