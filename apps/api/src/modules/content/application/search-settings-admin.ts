// B1-36 (contracts adminGetSearchSettings, adminUpdateSearchHotWords, adminUpdateSearchKeywordRoutes,
// adminUpdateSearchDefaultWord; BR-TEXT-28 细则「权限与日志」): the console's search settings are three
// config items. Every write is ConfigItemAdmin.update of its one fixed key, so checks, CAS,
// history, audit and alert are the configuration center's; this only names the refused entry.
import type { Schema } from '@couli/contracts-ts';
import {
  ConfigItemFieldsError,
  type ConfigItemActor,
  type ConfigItemAdmin,
} from './config-item-admin.ts';
import { SEARCH_DEFAULT_WORD_KEY } from './search-default-word-save-check.ts';

const HOT_WORDS_KEY = 'search.hot_words';
const KEYWORD_ROUTES_KEY = 'search.keyword_routes';
const UNION_HOST_BLOCK_KEY = 'external_page.union_host_block';

type Settings = Schema<'AdminSearchSettings'>;

/** The paths at which `value` is refused as config item `key`; [] when it finds none. */
export type SearchSettingsFields = (
  key: string,
  value: unknown,
  unionHostBlock: boolean,
) => readonly string[];

interface Change {
  readonly key: string;
  readonly value: unknown;
  /** The request's field, named when no entry of the value can be. */
  readonly field: string;
  readonly expected_version: number;
  readonly reason?: string;
}

function listOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export class SearchSettingsAdmin {
  readonly #items: Pick<ConfigItemAdmin, 'get' | 'update'>;
  readonly #fields: SearchSettingsFields;

  constructor(
    items: Pick<ConfigItemAdmin, 'get' | 'update'>,
    fields: SearchSettingsFields = () => [],
  ) {
    this.#items = items;
    this.#fields = fields;
  }

  async settings(appId: string): Promise<Settings> {
    const [words, routes, word] = await Promise.all([
      this.#items.get(appId, HOT_WORDS_KEY),
      this.#items.get(appId, KEYWORD_ROUTES_KEY),
      this.#items.get(appId, SEARCH_DEFAULT_WORD_KEY),
    ]);
    return {
      hot_words: listOf(words.value),
      hot_words_version: words.version,
      keyword_routes: listOf(routes.value),
      keyword_routes_version: routes.version,
      default_word: typeof word.value === 'string' && word.value.trim() !== '' ? word.value : null,
      default_word_version: word.version,
    };
  }

  updateHotWords(
    actor: ConfigItemActor,
    { hot_words: value, ...rest }: Schema<'AdminSearchHotWordsUpdateRequest'>,
  ): Promise<Settings> {
    return this.#update(actor, { key: HOT_WORDS_KEY, value, field: 'hot_words', ...rest });
  }

  updateKeywordRoutes(
    actor: ConfigItemActor,
    { keyword_routes: value, ...rest }: Schema<'AdminSearchKeywordRoutesUpdateRequest'>,
  ): Promise<Settings> {
    return this.#update(actor, {
      key: KEYWORD_ROUTES_KEY,
      value,
      field: 'keyword_routes',
      ...rest,
    });
  }

  /** null clears the word: stored as an empty string, read back as null. */
  updateDefaultWord(
    actor: ConfigItemActor,
    { default_word: value, ...rest }: Schema<'AdminSearchDefaultWordUpdateRequest'>,
  ): Promise<Settings> {
    return this.#update(actor, {
      key: SEARCH_DEFAULT_WORD_KEY,
      value: value ?? '',
      field: 'default_word',
      ...rest,
    });
  }

  async #update(actor: ConfigItemActor, { key, field, ...body }: Change): Promise<Settings> {
    try {
      await this.#items.update(actor, key, body);
    } catch (error) {
      if (!(error instanceof ConfigItemFieldsError)) throw error;
      // The save has refused already; the switch is read again only to say which entry.
      const block = (await this.#items.get(actor.appId, UNION_HOST_BLOCK_KEY)).value !== false;
      const fields = this.#fields(key, body.value, block);
      throw new ConfigItemFieldsError(fields.length > 0 ? fields : [field]);
    }
    return this.settings(actor.appId);
  }
}
