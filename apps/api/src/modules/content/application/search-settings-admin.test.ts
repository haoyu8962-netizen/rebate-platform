import { expect, it, vi } from 'vitest';
import {
  ConfigItemConflictError,
  ConfigItemFieldsError,
  type ConfigItemActor,
  type ConfigItemAdmin,
} from './config-item-admin.ts';
import { SearchSettingsAdmin, type SearchSettingsFields } from './search-settings-admin.ts';

const ACTOR: ConfigItemActor = {
  appId: 'couli',
  adminId: 'admin-1',
  loginName: 'ops',
  ip: null,
  traceId: 'trace-1',
};
type Items = Pick<ConfigItemAdmin, 'get' | 'update'>;

function setup(rows: Record<string, unknown> = {}, failure?: Error, fields?: SearchSettingsFields) {
  const get = vi.fn(async (_app: string, key: string) => ({
    value: rows[key] ?? null,
    version: rows[key] === undefined ? 0 : 3,
  }));
  const update = vi.fn(async () => {
    if (failure !== undefined) throw failure;
  });
  const admin = new SearchSettingsAdmin({ get, update } as unknown as Items, fields);
  return { admin, get, update };
}

async function fieldsOf(work: Promise<unknown>): Promise<readonly string[]> {
  const error: unknown = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ConfigItemFieldsError);
  return (error as ConfigItemFieldsError).fields;
}

it('[AC-B1-36#u14] 三项都没写过：空列表、默认词 null、版本 0；清空过或不可用的默认词读作 null', async () => {
  expect(await setup().admin.settings('couli')).toEqual({
    hot_words: [],
    hot_words_version: 0,
    keyword_routes: [],
    keyword_routes_version: 0,
    default_word: null,
    default_word_version: 0,
  });
  for (const stored of [null, '', ' ', 1]) {
    expect(await setup({ 'search.default_word': stored }).admin.settings('couli')).toMatchObject({
      default_word: null,
      default_word_version: 3,
    });
  }
});

it('[AC-B1-36#u15] 三个写入各写自己的键，默认词 null 原样传，原因照传', async () => {
  const { admin, update } = setup();
  const rest = { expected_version: 2, reason: '双十一' };
  await admin.updateHotWords(ACTOR, { hot_words: [{ text: '洗衣液' }], ...rest });
  await admin.updateKeywordRoutes(ACTOR, { keyword_routes: [], ...rest });
  await admin.updateDefaultWord(ACTOR, { default_word: null, expected_version: 0 });
  expect(update.mock.calls).toEqual([
    [ACTOR, 'search.hot_words', { value: [{ text: '洗衣液' }], ...rest }],
    [ACTOR, 'search.keyword_routes', { value: [], ...rest }],
    [ACTOR, 'search.default_word', { value: null, expected_version: 0 }],
  ]);
});

it('[AC-B1-36#u16] 保存被拒时报逐条位置，定位用当前的联盟域开关；定位不到报字段名', async () => {
  const refusal = new ConfigItemFieldsError(['value']);
  const body = { keyword_routes: [], expected_version: 0 };
  const locate = vi.fn<SearchSettingsFields>(() => ['keyword_routes.0.target']);
  const on = setup({}, refusal, locate);
  expect(await fieldsOf(on.admin.updateKeywordRoutes(ACTOR, body))).toEqual([
    'keyword_routes.0.target',
  ]);
  const off = setup({ 'external_page.union_host_block': false }, refusal, locate);
  await fieldsOf(off.admin.updateKeywordRoutes(ACTOR, body));
  expect(locate.mock.calls.map((call) => call[2])).toEqual([true, false]);
  const plain = setup({}, refusal);
  expect(
    await fieldsOf(
      plain.admin.updateDefaultWord(ACTOR, { default_word: ' ', expected_version: 0 }),
    ),
  ).toEqual(['default_word']);
});

it('[AC-B1-36#u17] 版本冲突原样抛出', async () => {
  const { admin } = setup({}, new ConfigItemConflictError());
  await expect(
    admin.updateHotWords(ACTOR, { hot_words: [], expected_version: 9 }),
  ).rejects.toBeInstanceOf(ConfigItemConflictError);
});
