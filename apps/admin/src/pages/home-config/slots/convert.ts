// Pure changes of the page's sections for the forms (F1-16a). A form edits the section as it was
// read: a change spreads the old record and replaces one key, so keys the forms do not know stay as
// they are; an emptied optional value removes its key and is never written as null.

export type Json = Readonly<Record<string, unknown>>;
/** Dotted paths (as in `data.fields`) → what is wrong there; '' is the value itself. */
export type Errors = Readonly<Record<string, string>>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The record with one key replaced; undefined or '' removes the key. */
export function withKey(record: Json, key: string, value: unknown): Json {
  if (value !== undefined && value !== '') return { ...record, [key]: value };
  const { [key]: dropped, ...rest } = record;
  void dropped;
  return rest;
}

export function withProp(section: Json, key: string, value: unknown): Json {
  const props = isRecord(section['props']) ? section['props'] : {};
  return { ...section, props: withKey(props, key, value) };
}

export function propOf(section: Json, key: string): unknown {
  return isRecord(section['props']) ? section['props'][key] : undefined;
}

export function withSource(section: Json, key: string, value: unknown): Json {
  const source = isRecord(section['data_source']) ? section['data_source'] : {};
  return { ...section, data_source: withKey(source, key, value) };
}

/** The items of a static data source; undefined for any other source. */
export function itemsOf(section: Json): readonly unknown[] | undefined {
  const source = section['data_source'];
  if (!isRecord(source) || source['kind'] !== 'static') return undefined;
  const items: unknown = source['items'];
  return Array.isArray(items) ? (items as unknown[]) : undefined;
}

export function withItems(section: Json, items: readonly unknown[]): Json {
  const source = isRecord(section['data_source']) ? section['data_source'] : { kind: 'static' };
  return { ...section, data_source: { ...source, items } };
}

/** The popup's jump target: the action of its first item. */
export function firstAction(section: Json): unknown {
  const first = itemsOf(section)?.[0];
  return isRecord(first) ? first['action'] : undefined;
}

/** An only item left without any key goes away; before others it stays, or theirs would move up. */
export function withFirstAction(section: Json, action: unknown): Json {
  const [first, ...others] = itemsOf(section) ?? [];
  const next = withKey(isRecord(first) ? first : {}, 'action', action);
  const gone = Object.keys(next).length === 0 && others.length === 0;
  return withItems(section, gone ? [] : [next, ...others]);
}

/** The list with one entry moved by one place; the same list when there is no such place. */
export function moved<T>(list: readonly T[], from: number, by: -1 | 1): readonly T[] {
  const to = from + by;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** The place `at` has after `moved(list, from, by)`. */
export function placeAfterMove(at: number, from: number, by: -1 | 1): number {
  if (at === from) return from + by;
  return at === from + by ? from : at;
}

const SECTION_PATH = /^sections\.(\d+)(?=\.|$)/;

/** Refused paths after their sections changed place; undefined drops the section's paths. */
export function renumber(
  fields: readonly string[],
  place: (index: number) => number | undefined,
): string[] {
  return fields.flatMap((field) => {
    const found = SECTION_PATH.exec(field);
    if (found === null) return [field];
    const to = place(Number(found[1]));
    return to === undefined ? [] : [`sections.${to}${field.slice(found[0].length)}`];
  });
}

/** The refused paths inside one section, relative to it. */
export function pathsIn(fields: readonly string[], index: number): string[] {
  const prefix = `sections.${index}.`;
  return fields.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
}

/** The errors at `path` and below it, relative to it. */
export function under(errors: Errors, path: string): Errors {
  return Object.fromEntries(
    Object.entries(errors).flatMap(([key, text]) =>
      key === path
        ? [['', text]]
        : key.startsWith(`${path}.`)
          ? [[key.slice(path.length + 1), text]]
          : [],
    ),
  );
}

/** The first error at one of the paths or below it. */
export function errorAt(errors: Errors, ...paths: readonly string[]): string | undefined {
  for (const path of paths) {
    const [text] = Object.values(under(errors, path));
    if (text !== undefined) return text;
  }
  return undefined;
}

function valueAt(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (at, key) =>
        typeof at === 'object' && at !== null ? (at as Record<string, unknown>)[key] : undefined,
      value,
    );
}

const ITEM_PATH = /^data_source\.items\.(\d+)(\..+)?$/;

/**
 * The refused paths of a section that still hold what was refused, at their present places.
 * `keys` gives, for each present item, the place it was read from.
 */
export function stillRefused(
  paths: readonly string[],
  read: Json,
  draft: Json,
  keys: readonly number[],
  text: string,
): Errors {
  const found: [string, string][] = [];
  for (const path of paths) {
    const item = ITEM_PATH.exec(path);
    const at = item === null ? -1 : keys.indexOf(Number(item[1]));
    if (item !== null && at === -1) continue;
    const now = item === null ? path : `data_source.items.${at}${item[2] ?? ''}`;
    if (valueAt(read, path) === valueAt(draft, now)) found.push([now, text]);
  }
  return Object.fromEntries(found);
}
