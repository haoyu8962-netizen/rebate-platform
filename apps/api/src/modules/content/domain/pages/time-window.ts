// B1-36 (BR-TEXT-29 细则「起止时间」「徽标」; contract getPage): what of a stored page is inside its
// time range at `now`. Pure: `now` is the caller's Clock reading, and the stored (cached) objects
// are never changed. Ranges are [start_at, end_at); an absent (or null) end is not limited, a moment
// that cannot be read is never in range.

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fraction digits 4 to 6: $defs/instant allows them and Date.parse drops them. */
const MICRO_DIGITS = /\.\d{3}(\d{1,3})/;

/** The moment at `key` in microseconds: `unset` when absent or null, NaN when it cannot be read. */
export function momentOf(owner: Readonly<Plain>, key: string, unset: number): number {
  const value = owner[key];
  if (value === undefined || value === null) return unset;
  if (typeof value !== 'string') return Number.NaN;
  const micros = MICRO_DIGITS.exec(value)?.[1] ?? '';
  return Date.parse(value) * 1000 + Number(micros.padEnd(3, '0'));
}

/** Where a section keeps its configured entries: a static notice_bar in props, others in data_source. */
export function entriesHolder(section: Readonly<Plain>): 'props' | 'data_source' {
  return section['type'] === 'notice_bar' ? 'props' : 'data_source';
}

function inRange(owner: Readonly<Plain>, now: number): boolean {
  // Comparisons with NaN are false, so an unreadable moment is out of range.
  return momentOf(owner, 'start_at', -Infinity) <= now && now < momentOf(owner, 'end_at', Infinity);
}

/** The entries in range, each without a badge whose expire_at has come. */
function entriesAt(entries: readonly unknown[], now: number): unknown[] {
  return entries
    .filter((entry) => !isPlain(entry) || inRange(entry, now))
    .map((entry) => {
      if (!isPlain(entry) || !isPlain(entry['badge'])) return entry;
      if (now < momentOf(entry['badge'], 'expire_at', Infinity)) return entry;
      const rest = { ...entry };
      delete rest['badge'];
      return rest;
    });
}

/**
 * The section as served at `now`, or null when it is out of its range or every one of its
 * configured entries (static data_source.items, a static notice_bar's props.items) is. A section
 * configured with no entries (`items: []`, a display-only popup) is judged by its own range only.
 */
export function sectionAt(section: Plain, now: Date): Plain | null {
  const at = now.getTime() * 1000;
  if (!inRange(section, at)) return null;
  const holder = entriesHolder(section);
  const owner = section[holder];
  if (!isPlain(owner) || !Array.isArray(owner['items'])) return section;
  const items = entriesAt(owner['items'], at);
  if (items.length === 0 && owner['items'].length > 0) return null;
  return { ...section, [holder]: { ...owner, items } };
}
