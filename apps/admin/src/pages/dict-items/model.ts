// Dictionary texts (BR-TEXT-12; contract AdminDict*): the local edits waiting to be published,
// the checks of a new text, and what the server's refusals mean. The dictionary has one version for
// all keys: every write names the version its texts were read at.
import type { Schema } from '@couli/contracts-ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { dictItemsTexts as t } from '../../texts/dict-items.ts';

export type DictItem = Schema<'AdminDictItem'>;
export type DictItemPage = Schema<'AdminDictItemPage'>;
export type DictClass = Schema<'DictKeyClass'>;
export type DictVersionRow = Schema<'AdminDictItemVersion'>;
export type DictVersionPage = Schema<'AdminDictItemVersionPage'>;
export type SaveRequest = Schema<'AdminDictSaveRequest'>;
export type RollbackRequest = Schema<'AdminDictRollbackRequest'>;

export const DICT_ITEMS_URL = '/admin/v1/dict-items';
export const DICT_VERSIONS_URL = '/admin/v1/dict-items/versions';
export const DICT_ROLLBACK_URL = '/admin/v1/dict-items/rollback';

/** The part of 配置中心 shown, from the address. */
export const DICT_ITEMS_ADDRESS = '/config?view=texts';
export const showsDictItems = (search: string): boolean =>
  new URLSearchParams(search).get('view') === 'texts';

export const PAGE_SIZE = 20;
const READ_SIZE = 200;
export const TEXT_MAX = 2000;
export const LEGAL_MAX = 64;
export const PREFIX_MAX = 128;
/** Edits published together (the contract takes 200); few enough to read over in the dialog. */
export const DRAFTS_MAX = 50;

export const CLASSES: readonly DictClass[] = ['general', 'fund_terms', 'agreement'];
const CLASS_POINT = {
  general: 'config.general',
  fund_terms: 'content.fund_terms',
  agreement: 'content.agreement',
} as const satisfies Record<DictClass, string>;

type Access = Pick<AccessControl, 'can'>;
export const canWrite = (access: Access, dictClass: DictClass): boolean =>
  access.can(CLASS_POINT[dictClass]);
export const canReadDict = (access: Access): boolean =>
  CLASSES.some((dictClass) => canWrite(access, dictClass));

export const className = (code: string): string => t.classes[code] ?? code;

/** The text shown to users now. */
export const effective = (item: Pick<DictItem, 'text' | 'default_text'>): string =>
  item.text ?? item.default_text;

/** One edit waiting to be published; `text` null goes back to the bundled default. */
export interface Draft {
  readonly item: DictItem;
  readonly text: string | null;
  /** The dictionary version `item` was read at. */
  readonly base: string;
}

/** What to store for a typed text: the default itself is kept as 「use the default」. */
export const storedText = (item: DictItem, text: string): string | null =>
  text === item.default_text ? null : text;

/** The version all drafts are based on: the oldest one read, so a later change is never missed. */
export function baseOf(drafts: readonly Pick<Draft, 'base'>[]): string {
  return drafts.reduce(
    (oldest, { base }) => (Number(base) < Number(oldest) ? base : oldest),
    drafts[0]?.base ?? '0',
  );
}

export function saveBody(drafts: readonly Draft[], legal: string): SaveRequest {
  return {
    changes: drafts.map(({ item, text }) => ({ key: item.key, text })),
    expected_version: baseOf(drafts),
    ...(drafts[0]?.item.class === 'agreement' ? { legal_confirmed_by: legal.trim() } : {}),
  };
}

const PLACEHOLDER = /\{([^{}]+)\}/g;
export function variablesOf(text: string): readonly string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[0]))];
}

/** Why a new text cannot be published, as far as the console can tell; the server decides. */
export function textError(item: DictItem, text: string): string | undefined {
  const e = t.editor;
  if (text.trim() === '') return e.required;
  if (rawCodePointLength(text) > TEXT_MAX) return e.tooLong(TEXT_MAX);
  const expected = variablesOf(item.default_text);
  const actual = variablesOf(text);
  const missing = expected.filter((name) => !actual.includes(name));
  if (missing.length > 0) return e.missing(missing.join(e.separator));
  const extra = actual.filter((name) => !expected.includes(name));
  if (extra.length > 0) return e.extra(extra.join(e.separator));
  if (/[{}]/.test(text.replace(PLACEHOLDER, ''))) return e.brace;
  return undefined;
}

export const legalError = (legal: string): string | undefined => {
  const length = rawCodePointLength(legal.trim());
  return length < 1 || length > LEGAL_MAX ? t.confirm.legalRequired : undefined;
};

export interface Refusal {
  /** For the whole request. */
  readonly text?: string;
  readonly legal?: string;
  readonly byKey: Readonly<Record<string, string>>;
}

const ITEM = /^(?:changes|keys)\[(\d+)\](?:\.(key|text))?$/;

function fieldsOf(cause: AdminApiError): readonly string[] {
  const data = cause.data;
  return typeof data === 'object' && data !== null && 'fields' in data && Array.isArray(data.fields)
    ? (data.fields as unknown[]).filter((one): one is string => typeof one === 'string')
    : [];
}

/**
 * A refusal the server answered, by key where it names one. After `changes[i].text` (or `keys[i]`
 * of a rollback) come the forbidden words found in that text, if any.
 */
export function refusalOf(cause: unknown, keys: readonly string[]): Refusal {
  if (!(cause instanceof AdminApiError)) return { text: t.errors.failed, byKey: {} };
  if (cause.code === 10403) return { text: t.errors.forbidden, byKey: {} };
  if (cause.code === 42901) return { text: t.errors.rateLimited, byKey: {} };
  if (cause.code !== 20001) return { text: t.errors.failed, byKey: {} };
  const byKey: Record<string, string> = {};
  const words = new Map<string, string[]>();
  let last: string | undefined;
  let text: string | undefined;
  let legal: string | undefined;
  for (const field of fieldsOf(cause)) {
    const item = ITEM.exec(field);
    if (item !== null) {
      const key = keys[Number(item[1])];
      if (key === undefined) continue;
      byKey[key] = item[2] === 'key' ? t.errors.key : t.errors.text;
      last = item[2] === 'key' ? undefined : key;
    } else if (field === 'legal_confirmed_by') legal = t.errors.legal;
    else if (field === 'to_version') text = t.errors.toVersion;
    else if (field === 'changes' || field === 'keys') text = t.errors.mixed;
    else if (last !== undefined) words.set(last, [...(words.get(last) ?? []), field]);
  }
  for (const [key, found] of words) byKey[key] = t.errors.words(found.join(t.editor.separator));
  if (text === undefined && legal === undefined && Object.keys(byKey).length === 0)
    text = t.errors.invalid;
  return {
    ...(text === undefined ? {} : { text }),
    ...(legal === undefined ? {} : { legal }),
    byKey,
  };
}

type Read = (query: Record<string, string | number>) => Promise<DictItemPage>;

/** The rows of these keys as they are now, each with the version it was read at. */
export async function readKeys(
  keys: readonly string[],
  read: Read,
): Promise<ReadonlyMap<string, { readonly item: DictItem; readonly base: string }>> {
  const wanted = new Set(keys);
  const found = new Map<string, { readonly item: DictItem; readonly base: string }>();
  // Keys of one group sit next to each other, so a few pages usually hold them all.
  const prefixes = new Set(keys.map((key) => key.slice(0, key.lastIndexOf('.') + 1) || key));
  for (const prefix of prefixes) {
    for (let page = 1; ; page += 1) {
      const answer = await read({ key_prefix: prefix, page, page_size: READ_SIZE });
      for (const item of answer.items)
        if (wanted.has(item.key)) found.set(item.key, { item, base: answer.dict_version });
      if (answer.items.length === 0 || page * READ_SIZE >= answer.total) break;
    }
  }
  return found;
}

/** The drafts on top of what was read again; one whose text is live by now has nothing left to do. */
export function rebase(
  drafts: readonly Draft[],
  found: ReadonlyMap<string, { readonly item: DictItem; readonly base: string }>,
): readonly Draft[] {
  return drafts.flatMap((draft) => {
    const now = found.get(draft.item.key);
    if (now === undefined) return [draft];
    return now.item.text === draft.text
      ? []
      : [{ item: now.item, text: draft.text, base: now.base }];
  });
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
/** YYYY-MM-DD HH:mm:ss in Beijing time; unreadable input is shown as is. */
export function beijingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}
