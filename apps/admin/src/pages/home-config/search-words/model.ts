// Pure helpers of the hot words / default word / keyword shortcut cards (BR-TEXT-28, contracts
// AdminSearchSettings): what each card edits, what it sends, the local checks, and where a
// refused field path (data.fields) belongs. Whether a target or a word is acceptable is decided
// by the server; only the contract's shape limits are checked here.
import type { Schema } from '@couli/contracts-ts';
import { codePointLength } from '../../../text-length.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import type { Json } from '../slots/convert.ts';
import { targetProblems } from '../slots/target.ts';

export type SearchSettings = Schema<'AdminSearchSettings'>;

export const SETTINGS_URL = '/admin/v1/search/settings';
export const MAX_HOT_WORDS = 10;
export const MAX_KEYWORD_ROUTES = 50;
export const MAX_WORD_LENGTH = 20;

/** Error text by `<row key>.<field>`. */
export type FieldErrors = Readonly<Record<string, string>>;

/** One card: a config item with its own write address and version. */
export interface CardSpec<Draft> {
  readonly field: 'hot_words' | 'keyword_routes' | 'default_word';
  readonly url: string;
  readonly saved: string;
  readonly draftOf: (settings: SearchSettings) => Draft;
  /** The value of the draft as typed: equal to the stored one until it is edited. */
  readonly rawOf: (draft: Draft) => unknown;
  /** The value as it is sent. */
  readonly valueOf: (draft: Draft) => unknown;
  readonly check: (draft: Draft) => FieldErrors;
  /** The places of `errors` in the order of the card, named by their row numbers in `draft`. */
  readonly placesOf: (errors: FieldErrors, draft: Draft) => readonly string[];
  /** The place of a `data.fields` path in the draft that was sent. */
  readonly locate: (path: string, draft: Draft) => { key: string; place: string } | undefined;
  /** The value online, as lines to read. */
  readonly describe: (settings: SearchSettings) => readonly string[];
}

export interface WordRow {
  readonly key: string;
  readonly text: string;
}
export interface RouteRow {
  readonly key: string;
  readonly keyword: string;
  /** As the target field gives it; undefined for none. */
  readonly target: Json | undefined;
}

let rowNumber = 0;
export function newRowKey(): string {
  rowNumber += 1;
  return `row${rowNumber}`;
}

function wordProblem(text: string): string | undefined {
  const length = codePointLength(text);
  if (length === 0) return t.check.required;
  return length > MAX_WORD_LENGTH ? t.check.tooLong(MAX_WORD_LENGTH) : undefined;
}

export const HOT_WORDS: CardSpec<readonly WordRow[]> = {
  field: 'hot_words',
  url: '/admin/v1/search/hot-words',
  saved: t.hotWords.saved,
  draftOf: (settings) => settings.hot_words.map(({ text }) => ({ key: newRowKey(), text })),
  rawOf: (rows) => rows.map(({ text }) => ({ text })),
  valueOf: (rows) => rows.map(({ text }) => ({ text: text.trim() })),
  check: (rows) => {
    const errors: Record<string, string> = {};
    const words = rows.map(({ text }) => text.trim());
    rows.forEach(({ key, text }, index) => {
      const first = words.indexOf(text.trim());
      const problem =
        wordProblem(text) ?? (first < index ? t.check.duplicate(first + 1) : undefined);
      if (problem !== undefined) errors[`${key}.text`] = problem;
    });
    return errors;
  },
  placesOf: (errors, rows) =>
    rows.flatMap(({ key }, index) =>
      errors[`${key}.text`] === undefined ? [] : [t.hotWords.label(index + 1)],
    ),
  locate: (path, rows) => {
    const index = Number(/^hot_words\.(\d+)(?:\.|$)/.exec(path)?.[1] ?? -1);
    const row = rows[index];
    return row && { key: `${row.key}.text`, place: t.hotWords.label(index + 1) };
  },
  describe: ({ hot_words: words }) =>
    words.length === 0 ? [] : [words.map(({ text }) => text).join(t.separator)],
};

export const DEFAULT_WORD_KEY = 'word.text';

export const DEFAULT_WORD: CardSpec<string> = {
  field: 'default_word',
  url: '/admin/v1/search/default-word',
  saved: t.defaultWord.saved,
  draftOf: (settings) => settings.default_word ?? '',
  rawOf: (text) => (text === '' ? null : text),
  valueOf: (text) => (text.trim() === '' ? null : text.trim()),
  check: (text): FieldErrors => {
    const problem = text.trim() === '' ? undefined : wordProblem(text);
    return problem === undefined ? {} : { [DEFAULT_WORD_KEY]: problem };
  },
  placesOf: (errors) => (errors[DEFAULT_WORD_KEY] === undefined ? [] : [t.defaultWord.label]),
  locate: (path) =>
    path === 'default_word' ? { key: DEFAULT_WORD_KEY, place: t.defaultWord.label } : undefined,
  describe: ({ default_word: word }) => (word === null ? [] : [word]),
};

/**
 * The checks of the slot forms; pages outside the App are allowed here (BR-TEXT-30 适用范围). There
 * is no JSON editor to send the operator to, so what the field cannot edit is worded differently.
 */
function targetErrorsOf(key: string, target: Json | undefined): FieldErrors {
  return Object.fromEntries(
    Object.entries(targetProblems(target, { allowExternal: true, required: true })).map(
      ([path, { reason, text }]) => [
        `${key}.target.${path}`,
        reason === 'shape' || reason === 'unknown' ? t.check.param : text,
      ],
    ),
  );
}

export const KEYWORD_ROUTES: CardSpec<readonly RouteRow[]> = {
  field: 'keyword_routes',
  url: '/admin/v1/search/keyword-routes',
  saved: t.routes.saved,
  draftOf: (settings) =>
    settings.keyword_routes.map(({ keyword, target }) => ({ key: newRowKey(), keyword, target })),
  rawOf: (rows) => rows.map(({ keyword, target }) => ({ keyword, target })),
  valueOf: (rows) => rows.map(({ keyword, target }) => ({ keyword: keyword.trim(), target })),
  check: (rows) => {
    const errors: Record<string, string> = {};
    // The App matches the trimmed input ignoring case (contracts SearchKeywordRoute).
    const words = rows.map(({ keyword }) => keyword.trim().toLowerCase());
    rows.forEach(({ key, keyword, target }, index) => {
      const first = words.indexOf(keyword.trim().toLowerCase());
      const problem =
        wordProblem(keyword) ?? (first < index ? t.check.duplicateKeyword(first + 1) : undefined);
      if (problem !== undefined) errors[`${key}.keyword`] = problem;
      Object.assign(errors, targetErrorsOf(key, target));
    });
    return errors;
  },
  placesOf: (errors, rows) =>
    rows.flatMap(({ key }, index) => [
      ...(errors[`${key}.keyword`] === undefined ? [] : [t.routes.keywordOf(index + 1)]),
      ...(Object.keys(errors).some((path) => path.startsWith(`${key}.target`))
        ? [t.routes.targetOf(index + 1)]
        : []),
    ]),
  locate: (path, rows) => {
    const found = /^keyword_routes\.(\d+)(?:\.(target)?|$)/.exec(path);
    const index = Number(found?.[1] ?? -1);
    const row = rows[index];
    if (row === undefined) return undefined;
    return found?.[2] === undefined
      ? { key: `${row.key}.keyword`, place: t.routes.keywordOf(index + 1) }
      : { key: `${row.key}.target`, place: t.routes.targetOf(index + 1) };
  },
  describe: ({ keyword_routes: rows }) =>
    rows.map(({ keyword, target }) =>
      t.routes.line(
        keyword,
        `${homeConfigTexts.target.routes[target.route] ?? target.route} ${JSON.stringify(target.params ?? {})}`,
      ),
    ),
};

/** Same JSON value whatever the order of the object keys (the database keeps its own order). */
export function sameValue(a: unknown, b: unknown): boolean {
  const text = (value: unknown) =>
    JSON.stringify(value, (_key, one: unknown) =>
      typeof one === 'object' && one !== null && !Array.isArray(one)
        ? Object.fromEntries(Object.entries(one).sort(([x], [y]) => (x < y ? -1 : 1)))
        : one,
    );
  return text(a) === text(b);
}
