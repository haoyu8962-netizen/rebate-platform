// B1-36 §9 第 8 条：搜索热词、关键词直达、默认词的四个后台操作与公开下发（BR-TEXT-28 细则「权限与
// 日志」、01 F-PROD-16；contracts/openapi.yaml adminGetSearchSettings、adminUpdateSearchHotWords、
// adminUpdateSearchKeywordRoutes、adminUpdateSearchDefaultWord、getSearchHotWords）。
// 全部用只有 content.page 的账号、不带二次验证令牌调用。公开接口「没设默认词」是缺省还是 null 由契约
// 两可，这里不写期望值；后台读取未设置固定为 null 与版本 0。
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { useHarness, type Response } from '../../admin/auth/kit.ts';
import { auditsSince, current, expectAudit, snapshot, versionsOf } from '../config-items/kit.ts';
import { member } from '../pages-admin/kit.ts';
import { SECOND, conforms, external, publicSearch, setup, web, type Setup } from './kit.ts';

const h = useHarness();

const BASE = '/admin/v1/search';
const ROUTES = {
  settings: { method: 'GET', path: `${BASE}/settings` },
  hot_words: { method: 'PUT', path: `${BASE}/hot-words` },
  keyword_routes: { method: 'PUT', path: `${BASE}/keyword-routes` },
  default_word: { method: 'PUT', path: `${BASE}/default-word` },
} as const;
type Operation = keyof typeof ROUTES;
type Field = Exclude<Operation, 'settings'>;

interface AnyApp {
  inject(input: {
    method: 'GET' | 'PUT';
    url: string;
    headers: Record<string, string>;
    payload?: string;
    remoteAddress: string;
  }): Promise<Response>;
  getHttpAdapter(): {
    getInstance(): { hasRoute(input: { method: string; url: string }): boolean };
  };
}

/** 路由没注册时以断言变红，不把全局 404 当成业务拒绝。 */
async function call(f: Setup, op: Operation, body?: object, token = f.token): Promise<Response> {
  const app = f.app as unknown as AnyApp;
  const { method, path } = ROUTES[op];
  const registered = app.getHttpAdapter().getInstance().hasRoute({ method, url: path });
  expect(registered, `${method} ${path} 已注册`).toBe(true);
  const response = await app.inject({
    method,
    url: path,
    headers: {
      'x-trace-id': randomUUID(),
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    remoteAddress: '127.0.0.1',
  });
  await conforms(response, method === 'GET' ? 'get' : 'put', path);
  return response;
}

interface Settings {
  hot_words: unknown;
  hot_words_version: number;
  keyword_routes: unknown;
  keyword_routes_version: number;
  default_word: string | null;
  default_word_version: number;
}
const EMPTY: Settings = {
  hot_words: [],
  hot_words_version: 0,
  keyword_routes: [],
  keyword_routes_version: 0,
  default_word: null,
  default_word_version: 0,
};

function ok(response: Response): Settings {
  expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
  expect(response.json()).toMatchObject({ code: 0 });
  return response.json<{ data: Settings }>().data;
}
const settings = async (f: Setup) => ok(await call(f, 'settings'));

/** 写一项：请求体是 {字段, expected_version, reason?}。 */
function put(f: Setup, field: Field, value: unknown, expected: number, reason?: string) {
  f.clock.advanceMs(SECOND);
  const body = { [field]: value, expected_version: expected };
  return call(f, field, reason === undefined ? body : { ...body, reason });
}

/** 写成功：响应与再读一致；配置项、历史版本与审计各落一笔，别的两项不动。 */
async function written(
  f: Setup,
  field: Field,
  change: { from: number; before: unknown; after: unknown; reason?: string },
) {
  const key = `search.${field}`;
  const before = await snapshot(h, f.appId);
  const was = await settings(f);
  const now = ok(await put(f, field, change.after, change.from, change.reason));
  const to = change.from + 1;
  expect(now).toEqual({ ...was, [field]: change.after, [`${field}_version`]: to });
  expect(await settings(f)).toEqual(now);

  expect(await current(h, f.appId, key)).toMatchObject({ value: change.after, version: to });
  const history = await versionsOf(h, f.appId, key);
  expect(history.map((row) => row.version)).toEqual(Array.from({ length: to }, (_, i) => i + 1));
  expect(history.at(-1)).toMatchObject({
    value: change.after,
    updated_by_admin_id: f.actor.id,
    reason: change.reason ?? null,
  });
  const audits = await auditsSince(h, f.appId, before);
  expect(audits).toHaveLength(1);
  const { from, reason } = change;
  expectAudit(audits[0]!, f, f.actor, 'config_item_change', {
    key,
    from,
    to,
    before: change.before,
    after: change.after,
    ...(reason === undefined ? {} : { reason }),
  });
}

/** 写被拒：错误码、data 与配置项、历史、审计都不变。 */
async function unchanged(f: Setup, work: () => Promise<void>) {
  const before = await snapshot(h, f.appId);
  await work();
  expect(await snapshot(h, f.appId), '被拒的写入不留痕迹').toEqual(before);
}
async function conflicts(f: Setup, field: Field, value: unknown, stale: number) {
  await unchanged(f, async () => {
    const response = await put(f, field, value, stale, '旧版本重试');
    expect(response.statusCode, JSON.stringify(response.json())).toBe(409);
    expect(response.json()).toMatchObject({ code: 20902, data: { resource: 'config_item' } });
  });
}
function invalidFields(response: Response, label: string): string[] {
  expect(response.statusCode, `${label} ${JSON.stringify(response.json())}`).toBe(400);
  expect(response.json(), label).toMatchObject({ code: 20001 });
  return response.json<{ data: { fields: string[] } }>().data.fields;
}

const WORDS = [{ text: '蓝牙耳机' }, { text: '洗衣液' }];
const shortcut = (target: object, keyword = '热销榜') => ({ keyword, target });
const RANK = shortcut({ route: 'HotRankList', params: { platform: 'jd' } });
/** 每个写操作的一份合法请求体。 */
const VALID: Readonly<Record<Field, object>> = {
  hot_words: { hot_words: WORDS, expected_version: 0 },
  keyword_routes: { keyword_routes: [RANK], expected_version: 0 },
  default_word: { default_word: '洗衣液', expected_version: 0 },
};
const FIELDS = ['hot_words', 'keyword_routes', 'default_word'] as const;

it('[AC-B1-36#8] 有 content.page 就能读搜索设置，从没写过时三项为空、默认词 null、版本都是 0；没有这个权限点的账号四个操作都是 10403', async () => {
  // BR-TEXT-28 细则「权限与日志」；§9 第 8、9 条。
  const f = await setup(h);
  expect(await settings(f)).toEqual(EMPTY);
  const other = await member(h, f, ['config.business', 'content.article']);
  const denied = async (response: Response) => {
    expect(response.statusCode, JSON.stringify(response.json())).toBe(403);
    const data = { reason: 'admin_permission_denied' };
    expect(response.json()).toMatchObject({ code: 10403, data });
  };
  await unchanged(f, async () => {
    await denied(await call(f, 'settings', undefined, other.token));
    for (const field of FIELDS) await denied(await call(f, field, VALID[field], other.token));
  });
});

it.each(FIELDS)(
  '[AC-B1-36#8] %s 的请求体封闭：多带 key 等字段、缺 expected_version 都拒收且不写；去掉多余字段就写成',
  async (field) => {
    // 契约「the body has no config key」；§9 第 8 条；§12 第 9 条。
    const f = await setup(h);
    const missing: Record<string, unknown> = { ...VALID[field] };
    delete missing['expected_version'];
    await unchanged(f, async () => {
      for (const extra of [{ key: 'share_domains' }, { app_id: 'couli' }]) {
        const response = await call(f, field, { ...VALID[field], ...extra });
        expect(invalidFields(response, field)).toEqual(Object.keys(extra));
      }
      expect(invalidFields(await call(f, field, missing), field)).toEqual(['expected_version']);
    });
    expect(ok(await call(f, field, VALID[field]))).toMatchObject({ [`${field}_version`]: 1 });
  },
);

it('[AC-B1-36#8] 默认词：设置、更新、用 null 清除各加一个版本并留历史与审计，公开接口随之更新；每一步之后用旧版本写都是 20902 且什么都不变', async () => {
  // 01 F-PROD-16；§9 第 8 条；§12 第 10 条。
  const f = await setup(h);
  await written(f, 'default_word', { from: 0, before: null, after: '洗衣液' });
  expect((await publicSearch(h, f.appId)).default_word).toBe('洗衣液');
  await conflicts(f, 'default_word', '耳机', 0);

  const update = { from: 1, before: '洗衣液', after: '蓝牙耳机', reason: '换季' };
  await written(f, 'default_word', update);
  expect((await publicSearch(h, f.appId)).default_word).toBe('蓝牙耳机');
  await conflicts(f, 'default_word', '洗衣液', 1);

  const clear = { from: 2, before: '蓝牙耳机', after: null, reason: '活动结束' };
  await written(f, 'default_word', clear);
  // 清除之后缺省或 null 都可以，只是不能还有词。
  expect((await publicSearch(h, f.appId)).default_word ?? null).toBeNull();
  await conflicts(f, 'default_word', '蓝牙耳机', 2);
  const history = await versionsOf(h, f.appId, 'search.default_word');
  expect(history.map((row) => row.value)).toEqual(['洗衣液', '蓝牙耳机', null]);
  expect(history.map((row) => row.reason)).toEqual([null, '换季', '活动结束']);
});

it('[AC-B1-36#8] 默认词为空、只有空白、21 个字、含禁用词或不是文字都是 20001 fields=[default_word] 且不写；20 个字与夹带空格的可以', async () => {
  // 契约 SearchDefaultWord、BR-TEXT-13；§9 第 8 条。
  const f = await setup(h);
  await unchanged(f, async () => {
    const wrong = ['', ' ', '　　', '\t\n', '词'.repeat(21), '高佣金商品', '全网返现', 5, ['词']];
    for (const value of wrong) {
      const response = await put(f, 'default_word', value, 0);
      expect(invalidFields(response, JSON.stringify(value))).toEqual(['default_word']);
    }
    const response = await call(f, 'default_word', { expected_version: 0 });
    expect(invalidFields(response, '缺 default_word')).toEqual(['default_word']);
  });
  await written(f, 'default_word', { from: 0, before: null, after: '词'.repeat(20) });
  await written(f, 'default_word', { from: 1, before: '词'.repeat(20), after: 'iPhone 16' });
});

it('[AC-B1-36#8] 热词：整表替换、版本加一、留历史与审计并公开下发；旧版本再写 20902，同值再写成功但不变，空表表示不展示', async () => {
  // 契约 adminUpdateSearchHotWords；§9 第 8 条；§12 第 10 条「热词同样」。
  const f = await setup(h);
  await written(f, 'hot_words', { from: 0, before: null, after: WORDS });
  expect(await publicSearch(h, f.appId)).toMatchObject({ hot_words: WORDS, keyword_routes: [] });
  const next = [{ text: '洗衣液' }, { text: 'iPhone 16' }, { text: '词'.repeat(20) }];
  await written(f, 'hot_words', { from: 1, before: WORDS, after: next, reason: '双十一热词' });
  await conflicts(f, 'hot_words', WORDS, 1);
  await conflicts(f, 'hot_words', WORDS, 3);

  const same = ok(await put(f, 'hot_words', next, 2));
  expect(same).toMatchObject({ hot_words: next, hot_words_version: 2 });
  expect(await versionsOf(h, f.appId, 'search.hot_words')).toHaveLength(2);
  expect(await publicSearch(h, f.appId)).toMatchObject({ hot_words: next });

  await written(f, 'hot_words', { from: 2, before: next, after: [] });
  expect(await publicSearch(h, f.appId)).toMatchObject({ hot_words: [] });
});

it('[AC-B1-36#8] 热词有一项不合约就整表拒收并指到那一项：只有空白、空、21 个字、多余键、11 项', async () => {
  // 契约「one invalid entry refuses the whole list」；§9 第 8 条。
  const f = await setup(h);
  const first = { text: '洗衣液' };
  const eleven = Array.from({ length: 11 }, (_, index) => ({ text: `词${index}` }));
  const wrong: readonly (readonly [string, unknown, string])[] = [
    ['第二项只有空格', [first, { text: ' ' }], 'hot_words.1.text'],
    ['第一项为空', [{ text: '' }, first], 'hot_words.0.text'],
    ['第二项 21 个字', [first, { text: '词'.repeat(21) }], 'hot_words.1.text'],
    ['第二项缺文字', [first, {}], 'hot_words.1.text'],
    ['第一项多余键', [{ text: '洗衣液', url: 'x' }], 'hot_words.0.url'],
    ['11 项', eleven, 'hot_words'],
    ['不是数组', '洗衣液', 'hot_words'],
  ];
  await unchanged(f, async () => {
    for (const [name, value, path] of wrong) {
      expect(invalidFields(await put(f, 'hot_words', value, 0), name), name).toEqual([path]);
    }
  });
  await written(f, 'hot_words', { from: 0, before: null, after: eleven.slice(0, 10) });
});

it('[AC-B1-36#8] 关键词直达：版本 1 到 2 各留历史、原因与审计并公开下发；旧版本重试 20902，值、版本与历史都不变', async () => {
  // 契约 adminUpdateSearchKeywordRoutes；§9 第 8 条；§12 第 9 条。
  const f = await setup(h);
  await written(f, 'keyword_routes', { from: 0, before: null, after: [RANK], reason: '首版' });
  const next = [
    RANK,
    shortcut({ route: 'Help', params: { article_id: 'sign_in_guide' } }, '签到'),
    // 直达不是运营位：普通外链照旧可以（BR-TEXT-30「适用范围」）。
    shortcut(external('https://brand.example.com/act'), '品牌'),
  ];
  const change = { from: 1, before: [RANK], after: next, reason: '加签到直达' };
  await written(f, 'keyword_routes', change);
  await conflicts(f, 'keyword_routes', [RANK], 1);
  const history = await versionsOf(h, f.appId, 'search.keyword_routes');
  expect(history.map((row) => row.value)).toEqual([[RANK], next]);
  expect(history.map((row) => row.reason)).toEqual(['首版', '加签到直达']);
  expect(await publicSearch(h, f.appId)).toMatchObject({ keyword_routes: next });
});

it('[AC-B1-36#8] 关键词直达有一项不合约就整表拒收并指到那一项：没有 in_app 入口、没登记、参数不合法、非 https、联盟域名、带个人数据占位、空白关键词', async () => {
  // 契约「Every target is checked …」、BR-ATTR-29 ①、BR-ID-33 细则「外链不带个人数据」；§12 第 9 条。
  const f = await setup(h);
  const targets: readonly (readonly [string, object])[] = [
    ['已登记但没有 in_app 入口', { route: 'InviteLink', params: { code: 'ABC123' } }],
    ['没登记的路由', { route: 'NoSuchPage' }],
    ['合法路由配错参数', { route: 'HotRankList', params: { platform: 'nowhere' } }],
    ['合法路由带多余参数', { route: 'Help', params: { from: 'search' } }],
    ['缺必填参数', { route: 'ProductDetail', params: { platform: 'jd' } }],
    ['外链用 http', external('http://brand.example.com/act')],
    ['网页用 http', web('http://h5.example.test/topic')],
    ['联盟域名', external('https://s.click.taobao.com/abc')],
    ['带个人数据占位', external('https://brand.example.com/act?u={user_id}')],
  ];
  await unchanged(f, async () => {
    for (const [name, target] of targets) {
      const value = [RANK, shortcut(target, '活动')];
      const reported = invalidFields(await put(f, 'keyword_routes', value, 0), name);
      const at = 'keyword_routes.1.target';
      const elsewhere = reported.filter((field) => field !== at && !field.startsWith(`${at}.`));
      expect(reported.length, name).toBeGreaterThan(0);
      expect(elsewhere, name).toEqual([]);
    }
    for (const keyword of [' ', '', '词'.repeat(21)]) {
      const value = [shortcut(RANK.target, keyword)];
      const reported = invalidFields(await put(f, 'keyword_routes', value, 0), keyword);
      expect(reported).toEqual(['keyword_routes.0.keyword']);
    }
  });
  await written(f, 'keyword_routes', { from: 0, before: null, after: [RANK] });
});

it('[AC-B1-36#8] 关键词直达最多 50 项：51 项各自合法也整表拒收 fields=[keyword_routes]，值、版本、历史与审计都不变；50 项整表写成并公开下发', async () => {
  // 契约 AdminSearchKeywordRoutesUpdateRequest maxItems 50；§13 第 7 条。
  const f = await setup(h);
  const all = Array.from({ length: 51 }, (_, index) => shortcut(RANK.target, `直达${index + 1}`));
  const fifty = all.slice(0, 50);
  const tooMany = (expected: number) =>
    unchanged(f, async () => {
      const response = await put(f, 'keyword_routes', all, expected);
      expect(invalidFields(response, '51 项')).toEqual(['keyword_routes']);
    });
  await tooMany(0);
  await written(f, 'keyword_routes', { from: 0, before: null, after: fifty });
  expect((await publicSearch(h, f.appId)).keyword_routes).toEqual(fifty);
  await tooMany(1);
  expect(await settings(f)).toMatchObject({ keyword_routes: fifty, keyword_routes_version: 1 });
});

/** 每一项依次写入的三个值：首次、更新、清除。 */
const STAGES: Readonly<Record<Field, readonly [unknown, unknown, unknown]>> = {
  hot_words: [WORDS, [{ text: '电饭煲' }], []],
  keyword_routes: [[RANK], [RANK, shortcut({ route: 'Help' }, '签到')], []],
  default_word: ['洗衣液', '蓝牙耳机', null],
};

it('[AC-B1-36#8] 同一品牌三项都写过之后，更新、清除、再写回其中一项，另外两项的后台值、版本、历史与公开下发都不变', async () => {
  // 契约三个写操作各「writes only that item」；§13 第 6 条。
  const f = await setup(h);
  const shown: Record<Field, unknown> = { hot_words: [], keyword_routes: [], default_word: null };
  /** 写一项：别的配置项与它们的历史原样，公开接口三项都与预期一致。 */
  const step = async (field: Field, from: number, before: unknown, after: unknown) => {
    const others = async () => {
      const { items, versions } = await snapshot(h, f.appId);
      const other = (row: { key: string }) => row.key !== `search.${field}`;
      return { items: items.filter(other), versions: versions.filter(other) };
    };
    const kept = await others();
    await written(f, field, { from, before, after });
    expect(await others(), `写 ${field} 不动别的配置项`).toEqual(kept);
    shown[field] = after;
    const { hot_words, keyword_routes, default_word } = await publicSearch(h, f.appId);
    const now = { hot_words, keyword_routes, default_word: default_word ?? null };
    expect(now, `写 ${field} 之后的公开下发`).toEqual(shown);
  };
  for (const field of FIELDS) await step(field, 0, null, STAGES[field][0]);
  for (const field of FIELDS) {
    const [first, second, cleared] = STAGES[field];
    await step(field, 1, first, second);
    await step(field, 2, second, cleared);
    await step(field, 3, cleared, first);
  }
  expect(await settings(f)).toEqual({
    hot_words: STAGES.hot_words[0],
    hot_words_version: 4,
    keyword_routes: STAGES.keyword_routes[0],
    keyword_routes_version: 4,
    default_word: STAGES.default_word[0],
    default_word_version: 4,
  });
});
