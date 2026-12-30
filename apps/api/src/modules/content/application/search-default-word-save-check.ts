// B1-36 (规划/01 F-PROD-16; BR-TEXT-28, BR-TEXT-13; contract adminUpdateSearchDefaultWord): the
// save-time check of search.default_word. Among the configuration center's save checks, so a write
// through /admin/v1/config-items (single, batch or rollback) is held to it as well. An empty string
// is the cleared value: a config item always holds a value, so "not set" is stored as ''.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports.
import { findBannedWords } from '../domain/text-guard/index.ts';
import { getBannedWords } from '../specs/text-specs.ts';
import type { ConfigItemSaveCheck } from './config-item-admin.ts';

export const SEARCH_DEFAULT_WORD_KEY = 'search.default_word';

/** SearchDefaultWord: 1–20 characters (JSON Schema counts code points). */
const MAX_LENGTH = 20;

function defaultWordValid(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  return (
    [...value].length <= MAX_LENGTH &&
    value.trim() !== '' &&
    findBannedWords({ fragments: [{ text: value }] }, getBannedWords(), 'user_visible').length === 0
  );
}

export function searchDefaultWordSaveCheck(): ConfigItemSaveCheck {
  return {
    keys: [SEARCH_DEFAULT_WORD_KEY],
    refusals: (_stored, written) =>
      written.has(SEARCH_DEFAULT_WORD_KEY) &&
      !defaultWordValid(written.get(SEARCH_DEFAULT_WORD_KEY))
        ? [SEARCH_DEFAULT_WORD_KEY]
        : [],
  };
}
