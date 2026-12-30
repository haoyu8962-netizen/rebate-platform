// The operation slots that have a form (F1-16a; BR-TEXT-26, 28–30): where each one may stand, what
// a new one starts as and which fields its items have. Everything else stays with the JSON text.
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { rawCodePointLength } from '../../../text-length.ts';
import { HOME_KEY } from '../model.ts';
import {
  firstAction,
  isRecord,
  itemsOf,
  propOf,
  stillRefused,
  type Errors,
  type Json,
} from './convert.ts';
import { targetErrors } from './target.ts';

const t = homeConfigTexts.slots;

export type SlotKind = keyof typeof t.kinds;
export type ItemKind = 'picture' | 'icon';

export interface Slot {
  readonly kind: SlotKind;
  readonly page: string;
  readonly type: 'banner' | 'icon_grid' | 'popup' | 'notice_bar';
  /** The one id the contract accepts in this place. */
  readonly id?: string;
  /** At most one on the page. */
  readonly single?: true;
  /** What the items are; none for the popup and the notice bar. */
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
];

/** The slot whose form can edit this section; undefined: only the JSON text can. */
export function slotOf(pageKey: string, section: unknown): Slot | undefined {
  if (!isRecord(section)) return undefined;
  const slot = SLOTS.find(
    (one) =>
      one.page === pageKey &&
      one.type === section['type'] &&
      (one.id === undefined || one.id === section['id']),
  );
  if (slot === undefined || ('props' in section && !isRecord(section['props']))) return undefined;
  if (slot.type !== 'notice_bar') return itemsOf(section) === undefined ? undefined : slot;
  // Hand-written notices stay with the JSON text.
  const source = section['data_source'];
  return isRecord(source) && source['kind'] === 'api' ? slot : undefined;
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

function rangeErrors(record: Json, outer?: Json): Errors {
  const start = msOf(record, 'start_at');
  const end = msOf(record, 'end_at');
  if (start !== undefined && end !== undefined && start >= end) return { end_at: t.errors.order };
  if (outer === undefined) return {};
  const from = msOf(outer, 'start_at') ?? Number.NEGATIVE_INFINITY;
  const to = msOf(outer, 'end_at') ?? Number.POSITIVE_INFINITY;
  return {
    ...(start !== undefined && (start < from || start >= to) ? { start_at: t.errors.outside } : {}),
    ...(end !== undefined && (end > to || end <= from) ? { end_at: t.errors.outside } : {}),
  };
}

function itemErrors(slot: Slot, item: Json, section: Json): Errors {
  const errors: Record<string, string> = { ...rangeErrors(item, section) };
  if (slot.items === 'picture') {
    if (item['image'] === undefined) errors['image'] = t.errors.image;
  } else {
    if (item['icon'] === undefined && item['image'] === undefined) errors['icon'] = t.errors.icon;
    const title = item['title'];
    if (slot.titleMax !== undefined) {
      if (title === undefined) errors['title'] = t.errors.title;
      else if (typeof title === 'string' && rawCodePointLength(title) > slot.titleMax)
        errors['title'] = t.errors.titleLong(slot.titleMax);
    }
    const badge = item['badge'];
    if (isRecord(badge) && badge['kind'] === 'text') {
      const text = badge['text'];
      const length = typeof text === 'string' ? rawCodePointLength(text) : 0;
      if (length < 1 || length > 2) errors['badge.text'] = t.errors.badge;
    }
  }
  const action = item['action'];
  if (action === undefined || isRecord(action))
    for (const [path, text] of Object.entries(
      targetErrors(action, { allowExternal: slot.allowExternal, required: true }),
    ))
      errors[`action.${path}`] = text;
  return errors;
}

/** What the forms check before filling in, by path in the section; the rest is the server's. */
export function slotErrors(slot: Slot, section: Json): Errors {
  const errors: Record<string, string> = { ...rangeErrors(section) };
  if (slot.type === 'popup') {
    if (propOf(section, 'image') === undefined)
      errors['props.image'] =
        propOf(section, 'lottie') === undefined
          ? t.errors.image
          : homeConfigTexts.popupAsset.needImage;
    if (propOf(section, 'daily_max') === undefined) errors['props.daily_max'] = t.errors.daily;
    const daily = windowOf(propOf(section, 'time_window'));
    if (
      daily !== undefined &&
      !(daily.every((time) => TIME_OF_DAY.test(time)) && daily[0] < daily[1])
    )
      errors['props.time_window'] = t.errors.window;
    const action = firstAction(section);
    if (isRecord(action))
      for (const [path, text] of Object.entries(
        targetErrors(action, { allowExternal: slot.allowExternal, required: false }),
      ))
        errors[`data_source.items.0.action.${path}`] = text;
  }
  if (slot.items !== undefined) {
    const items = itemsOf(section) ?? [];
    if (items.length === 0 && slot.removedWhenEmpty !== true)
      errors['data_source.items'] = t.errors.empty;
    if (slot.maxItems !== undefined && items.length > slot.maxItems)
      errors['data_source.items'] = t.errors.tooMany(slot.maxItems);
    items.forEach((item, index) => {
      if (!isRecord(item)) return;
      for (const [path, text] of Object.entries(itemErrors(slot, item, section)))
        errors[`data_source.items.${index}.${path}`] = text;
    });
  }
  return errors;
}

/**
 * What keeps the form from filling in. On home and search the contract leaves open most of what the
 * forms ask for, so a problem that was there when the section was read and was not touched since does
 * not block: the server decides on it. `keys` as for `stillRefused`.
 */
export function blockingErrors(
  slot: Slot,
  section: Json,
  read: Json,
  keys: readonly number[],
): Errors {
  const problems = slotErrors(slot, section);
  // The contract closes the items of `me`: every check there is its own.
  if (slot.page === ME_KEY) return problems;
  const untouched = new Map<string, string>();
  for (const [path, text] of Object.entries(slotErrors(slot, read))) {
    // A target counts as one value: another page may lack a parameter of the same name.
    const field = /^.*?\.action(?=\.)/.exec(path)?.[0] ?? path;
    for (const now of Object.keys(stillRefused([field], read, section, keys, text)))
      untouched.set(now + path.slice(field.length), text);
  }
  return Object.fromEntries(
    Object.entries(problems).filter(([path, text]) => untouched.get(path) !== text),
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
  rest.forEach((key, index) => {
    if (rest[index - 1] === 'items' && /^\d+$/.test(key)) words.push(t.itemAt(Number(key) + 1));
    else if (key in t.fields) words.push(t.fields[key as keyof typeof t.fields]);
  });
  return t.position(words.join(t.pathSeparator));
}
