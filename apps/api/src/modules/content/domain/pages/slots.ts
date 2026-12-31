// B1-36: the page save / publish rules contracts/home-schema.json cannot express (BR-TEXT-28～30;
// contract adminCreatePageConfigVersion), as data.fields paths. On every page: start before end, an
// entry's range inside its section's range (a static notice_bar's entries are its props.items),
// badge texts free of banned words and not a number. On me, search and custom:* also every
// jump target: a route of contracts/routes.json open from inside the App, with params that route
// takes, WebPage only to a whitelisted origin; and an icon address that is the media address of its
// digest. ExternalPage and the core entries are refused by the schema ($defs/in_app_target).
// Pure: the caller supplies the tables. Wrong shapes are left to the schema.
import { entriesHolder, momentOf } from './time-window.ts';

export interface SlotTargetRules {
  readonly routes: {
    inApp(route: string): boolean;
    fits(route: string, params: Readonly<Record<string, unknown>> | undefined): boolean;
  };
  /** Whether WebPage may open `url`. */
  webPageAllowed(url: unknown): boolean;
  /** Whether `url` is the media address of the picture named `sha256`. */
  iconMatches(url: string, sha256: string): boolean;
}

export interface SlotRules {
  textAllowed(text: string): boolean;
  /** me, search and custom:* only; null leaves targets and icons to the checks the page had. */
  readonly targets: SlotTargetRules | null;
}

type Plain = Record<string, unknown>;

interface Range {
  readonly start: number;
  readonly end: number;
}

const UNLIMITED: Range = { start: -Infinity, end: Infinity };

function isPlain(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * An end that `owner` leaves out (or sets to null, a notice without an end) is `outer`'s
 * (BR-TEXT-29); only the ends it sets are reported.
 */
function rangeFields(owner: Plain, path: string, outer: Range): string[] {
  const hasStart = (owner['start_at'] ?? null) !== null;
  const hasEnd = (owner['end_at'] ?? null) !== null;
  if (!hasStart && !hasEnd) return [];
  const start = momentOf(owner, 'start_at', outer.start);
  const end = momentOf(owner, 'end_at', outer.end);
  const fields: string[] = [];
  if (!(start >= outer.start)) fields.push(`${path}.start_at`);
  if (!(end <= outer.end)) fields.push(`${path}.end_at`);
  if (fields.length === 0 && !(start < end)) {
    fields.push(hasEnd ? `${path}.end_at` : `${path}.start_at`);
  }
  return fields;
}

/**
 * Number badges come only from business data (BR-TEXT-29): 「9」「９９」「①」「❾」「9+」 are refused.
 * \p{No} covers the circled and dingbat digits that NFKC leaves as they are.
 */
function isNumberText(text: string): boolean {
  const plain = text.normalize('NFKC').replace(/[\s\p{Default_Ignorable_Code_Point}\p{M}]/gu, '');
  return /^[\p{Nd}\p{No}]+\+?$/u.test(plain);
}

function badgeFields(badge: unknown, path: string, rules: SlotRules): string[] {
  if (!isPlain(badge)) return [];
  const fields: string[] = [];
  const text = badge['text'];
  if (typeof text === 'string' && (isNumberText(text) || !rules.textAllowed(text))) {
    fields.push(`${path}.text`);
  }
  if (Number.isNaN(momentOf(badge, 'expire_at', Infinity))) fields.push(`${path}.expire_at`);
  return fields;
}

/** A target that may not be opened is reported at the jump field itself. */
function targetFields(target: unknown, path: string, rules: SlotTargetRules): string[] {
  if (!isPlain(target) || typeof target['route'] !== 'string') return [];
  const { route, params } = target as { route: string; params?: unknown };
  const fits =
    (params === undefined || isPlain(params)) &&
    rules.routes.inApp(route) &&
    rules.routes.fits(route, params) &&
    (route !== 'WebPage' || rules.webPageAllowed(params?.['url']));
  return fits ? [] : [path];
}

function iconFields(icon: unknown, path: string, rules: SlotTargetRules): string[] {
  if (!isPlain(icon)) return [];
  const { url, sha256 } = icon;
  if (typeof url !== 'string' || typeof sha256 !== 'string') return [];
  return rules.iconMatches(url, sha256) ? [] : [path];
}

/** The paths of `sections` that break a rule above; [] when none does. */
export function slotFields(sections: unknown, rules: SlotRules): string[] {
  if (!Array.isArray(sections)) return [];
  const { targets } = rules;
  return sections.flatMap((section: unknown, index) => {
    if (!isPlain(section)) return [];
    const path = `sections.${index}`;
    const fields = rangeFields(section, path, UNLIMITED);
    // A broken section range is reported once, not again on each of its entries.
    const outer: Range =
      fields.length > 0
        ? UNLIMITED
        : {
            start: momentOf(section, 'start_at', -Infinity),
            end: momentOf(section, 'end_at', Infinity),
          };
    const props = section['props'];
    if (targets !== null && isPlain(props)) {
      fields.push(...targetFields(props['more_action'], `${path}.props.more_action`, targets));
    }
    const holder = entriesHolder(section);
    const owner = section[holder];
    if (!isPlain(owner) || !Array.isArray(owner['items'])) return fields;
    owner['items'].forEach((item: unknown, at) => {
      if (!isPlain(item)) return;
      const itemPath = `${path}.${holder}.items.${at}`;
      fields.push(
        ...rangeFields(item, itemPath, outer),
        ...badgeFields(item['badge'], `${itemPath}.badge`, rules),
      );
      if (targets === null) return;
      fields.push(
        ...targetFields(item['action'], `${itemPath}.action`, targets),
        ...iconFields(item['icon'], `${itemPath}.icon`, targets),
      );
    });
    return fields;
  });
}
