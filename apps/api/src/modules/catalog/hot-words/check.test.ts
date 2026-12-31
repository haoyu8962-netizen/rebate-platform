import { expect, it, vi } from 'vitest';
import type { LinkPatternsSpec } from '../../platform/index.ts';
import { searchConfigSaveCheck, searchKeywordRoutesFit, searchSettingsFields } from './check.ts';
import { readSearchHotWords } from './read.ts';
import { compileRouteTable } from '../../content/index.ts';

const PATTERNS: LinkPatternsSpec = {
  version: 'unit',
  rules: [{ platform: 'jd', category: 'union_host', hosts: ['union.test'], path_patterns: [] }],
};
const ON = { unionHostBlock: true, linkPatterns: PATTERNS };
const external = (url: string) => [
  { keyword: '官网', target: { route: 'ExternalPage', params: { url } } },
];

it('[AC-B1-05m] ExternalPage urls with user info or a blank keyword are refused', () => {
  expect(searchKeywordRoutesFit(external('https://brand.test/'), ON)).toBe(true);
  expect(searchKeywordRoutesFit(external('https://union.test@brand.test/'), ON)).toBe(false);
  expect(searchKeywordRoutesFit(external('https://u:p@brand.test/'), ON)).toBe(false);
  expect(searchKeywordRoutesFit([{ keyword: '  ', target: { route: 'Home' } }], ON)).toBe(false);
});

it('[AC-B1-05m] debug_only routes and names missing from the table do not fit', () => {
  const table = compileRouteTable({
    routes: {
      Open: {
        params: { type: 'object', additionalProperties: false, properties: {}, required: [] },
      },
      Debug: {
        debug_only: true,
        params: { type: 'object', additionalProperties: false, properties: {}, required: [] },
      },
    },
  });
  expect(table.fits('Open', undefined)).toBe(true);
  expect(table.fits('Debug', undefined)).toBe(false);
  expect(table.fits('constructor', undefined)).toBe(false);
  expect(() => compileRouteTable({})).toThrow(/routes required/);
});

it('[AC-B1-05m] the save check reads the switch from the write first, then the stored row', () => {
  const check = searchConfigSaveCheck(() => PATTERNS);
  const routes = external('https://m.union.test/a');
  const write = (value: unknown) => new Map([['search.keyword_routes', value]]);
  expect(check.refusals(new Map(), write(routes))).toEqual(['search.keyword_routes']);
  const off = new Map([['external_page.union_host_block', false]]);
  expect(check.refusals(off, write(routes))).toEqual([]);
  const both = new Map<string, unknown>([
    ['search.hot_words', [{ text: '' }]],
    ['search.keyword_routes', routes],
    ['external_page.union_host_block', true],
  ]);
  expect(check.refusals(off, both)).toEqual(['search.hot_words', 'search.keyword_routes']);
  expect(check.refusals(new Map(), new Map([['payout.x', 1]]))).toEqual([]);
});

it('[AC-B1-05m] a stored value outside the contract is served as an empty list with a warning', async () => {
  const warn = vi.fn();
  const values: Record<string, unknown> = {
    'search.hot_words': [{ text: 'a', weight: 1 }],
    'search.keyword_routes': [{ keyword: 'k', target: { route: 'Gone', params: {} } }],
  };
  const data = await readSearchHotWords(
    {
      config: { configValue: async (_appId, key) => ({ value: values[key] as never, version: 1 }) },
      logger: { warn },
    },
    'app',
  );
  // An unknown route keeps its place: the route table is checked on save, not on read.
  expect(data).toEqual({ hot_words: [], keyword_routes: values['search.keyword_routes'] });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toMatchObject({ key: 'search.hot_words', app_id: 'app' });
});

it('[AC-B1-36#u26] 热词与直达逐条定位到出错的字段，列表本身不对报列表名', () => {
  const words = (value: unknown) => searchSettingsFields('search.hot_words', value, true, PATTERNS);
  const routes = (value: unknown) =>
    searchSettingsFields('search.keyword_routes', value, true, PATTERNS);
  expect(words([{ text: '洗衣液' }, { text: ' ' }])).toEqual(['hot_words.1.text']);
  expect(words({})).toEqual(['hot_words']);
  expect(words([{ text: '洗衣液' }])).toEqual([]);
  expect(
    routes([
      { keyword: '首页', target: { route: 'Home' } },
      { keyword: ' ', target: { route: 'Gone' } },
      'x',
    ]),
  ).toEqual(['keyword_routes.1.keyword', 'keyword_routes.1.target', 'keyword_routes.2']);
  expect(routes(external('https://union.test/'))).toEqual(['keyword_routes.0.target']);
  expect(
    searchSettingsFields('search.keyword_routes', external('https://union.test/'), false, PATTERNS),
  ).toEqual([]);
});

it('[AC-B1-36#u27] 直达目标：非 in_app 路由、带个人数据占位符的外链、解析不了的 WebPage 地址都拒绝', () => {
  const web = (url: string) => [{ keyword: '活动', target: { route: 'WebPage', params: { url } } }];
  expect(searchKeywordRoutesFit(external('https://brand.test/?p={phone}'), ON)).toBe(false);
  expect(searchKeywordRoutesFit(external('https://brand.test/?p=%7Bphone%7D'), ON)).toBe(false);
  expect(searchKeywordRoutesFit(web('https://h5.test/topic'), ON)).toBe(true);
  expect(searchKeywordRoutesFit(web('https://h5 example.test/topic'), ON)).toBe(false);
  // URL would drop the tab and read the backslash as a slash.
  expect(searchKeywordRoutesFit(web('https://h5.\ttest/topic'), ON)).toBe(false);
  expect(searchKeywordRoutesFit(web('https://h5.test\\@evil.test/'), ON)).toBe(false);
  const params = { type: 'object', additionalProperties: false, properties: {}, required: [] };
  const table = compileRouteTable({
    routes: {
      Both: { entry: ['in_app', 'deeplink'], params },
      Link: { entry: ['deeplink'], params },
    },
  });
  expect(['Both', 'Link', 'Gone'].map((route) => table.inApp(route))).toEqual([true, false, false]);
});

it('[AC-B1-36#u28] 公开接口：配了默认词才带 default_word，清空或不可用时省略', async () => {
  const read = (word: unknown) =>
    readSearchHotWords(
      {
        config: {
          configValue: async (_appId, key) =>
            key === 'search.default_word' ? { value: word as never, version: 1 } : null,
        },
        logger: { warn: vi.fn() },
      },
      'app',
    );
  const empty = { hot_words: [], keyword_routes: [] };
  expect(await read('洗衣液')).toEqual({ ...empty, default_word: '洗衣液' });
  for (const word of [null, '', '  ', 1, '词'.repeat(21)]) expect(await read(word)).toEqual(empty);
});
