// Pure helpers of the hot words / default word / keyword shortcut cards (BR-TEXT-28, contracts
// AdminSearchSettings): what each card edits, what it sends, the local checks, and where a
// refused field path (data.fields) belongs. Whether a target or a word is acceptable is decided
// by the server; only the contract's shape limits are checked here.
import type { Schema } from '@couli/contracts-ts';
import { codePointLength } from '../../../text-length.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';

export type SearchSettings = Schema<'AdminSearchSettings'>;
export type RouteTarget = Schema<'RouteTarget'>;

export const SETTINGS_URL = '/admin/v1/search/settings';
export const MAX_HOT_WORDS = 10;
export const MAX_KEYWORD_ROUTES = 50;
export const MAX_WORD_LENGTH = 20;
export const EXTERNAL_ROUTE = 'ExternalPage';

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
  /** undefined while the target field is not filled in properly. */
  readonly target: RouteTarget | undefined;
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
  locate: (path) =>
    path === 'default_word' ? { key: DEFAULT_WORD_KEY, place: t.defaultWord.label } : undefined,
  describe: ({ default_word: word }) => (word === null ? [] : [word]),
};

/** Contract AdminSearchKeywordTarget: a web page target takes an https address only. */
const HTTPS = /^https:\/\/[^\s/?#]+/;

function targetProblem(target: RouteTarget | undefined): string | undefined {
  if (target === undefined) return t.check.target;
  if (target.route !== EXTERNAL_ROUTE && target.route !== 'WebPage') return undefined;
  const url = target.params?.['url'];
  return typeof url === 'string' && HTTPS.test(url) ? undefined : t.check.url;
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
    for (const { key, keyword, target } of rows) {
      const word = wordProblem(keyword);
      if (word !== undefined) errors[`${key}.keyword`] = word;
      const jump = targetProblem(target);
      if (jump !== undefined) errors[`${key}.target`] = jump;
    }
    return errors;
  },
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
      t.routes.line(keyword, `${target.route} ${JSON.stringify(target.params ?? {})}`),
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
