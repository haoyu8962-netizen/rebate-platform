// The page's own reading of the contract: request bodies hold only what changed, times and tags are
// what the server stores, and which failures leave the result open.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { poolsTexts as t } from '../../texts/pools.ts';
import {
  NEW_SETTINGS,
  boundOf,
  hasUpdate,
  itemAddOf,
  itemUpdateOf,
  itemUrl,
  lastPageBefore,
  mergeCandidates,
  nameValid,
  newPoolId,
  normalizeTags,
  outcomeUnknown,
  poolUpdateOf,
  rebased,
  refusalText,
  searchFailure,
  settingsErrors,
  settingsOf,
  tagFilterOf,
  tagsProblem,
  wasInserted,
  windowState,
  type Candidate,
  type Pool,
  type PoolItem,
} from './model.ts';

// The console runs anywhere; every time on it is Beijing time.
beforeAll(() => {
  vi.stubEnv('TZ', 'America/New_York');
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const POOL: Pool = {
  pool_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a01',
  name: '首页爆款',
  status: 'active',
  revision: 3,
  created_at: '2026-10-20T10:00:00+08:00',
  updated_at: '2026-10-22T10:00:00+08:00',
};
const ITEM: PoolItem = {
  product_key: 'tb:7Kq9LmN3pQ',
  platform: 'taobao',
  title: '降噪蓝牙耳机',
  image: null,
  price_fen: 3990,
  coupon_fen: 1000,
  final_price_fen: 2990,
  quoted_at: '2026-10-22T10:00:00+08:00',
  status: 'online',
  sort: 10,
  start_at: null,
  end_at: '2026-11-11T00:00:00+08:00',
  invalid_reason: null,
  tags: ['新品', '大促'],
  created_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b05',
  created_at: '2026-10-20T10:00:00+08:00',
  updated_at: '2026-10-22T10:00:00+08:00',
};

const refused = (code: number, httpStatus: number, extra: object = {}) =>
  new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus, ...extra });

it('[F1-10m-POOL-UNIT#1] 新池编号是带当前毫秒时间的小写 UUIDv7，每次不同', () => {
  const now = Date.parse('2026-12-26T00:00:00Z');
  const id = newPoolId(now);
  // The server's own check (catalog/application/pool-admin.ts).
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toBe(now);
  expect(newPoolId(now)).not.toBe(id);
});

it('[F1-10m-POOL-UNIT#2] 改池只带改过的项和读到的版本，没改就没有请求体', () => {
  expect(poolUpdateOf(POOL, { name: ' 首页爆款 ', status: 'active' })).toBeUndefined();
  expect(poolUpdateOf(POOL, { name: ' 新名字 ', status: 'active' })).toEqual({
    name: '新名字',
    expected_revision: 3,
  });
  expect(poolUpdateOf(POOL, { name: '首页爆款', status: 'disabled' })).toEqual({
    status: 'disabled',
    expected_revision: 3,
  });
  expect([nameValid('  '), nameValid('𠮷'.repeat(64)), nameValid('a'.repeat(65))]).toEqual([
    false,
    true,
    false,
  ]);
});

it('[F1-10m-POOL-UNIT#3] 冲突后改过的项保留、没改的换成最新值；最新值已含本次修改则算已保存', () => {
  const latest: Pool = { ...POOL, name: '别人改的名', status: 'disabled', revision: 4 };
  expect(rebased({ name: '我的名字', status: 'active' }, POOL, latest)).toEqual({
    name: '我的名字',
    status: 'disabled',
  });
  expect(rebased({ name: '首页爆款', status: 'active' }, POOL, latest).name).toBe('别人改的名');
  expect(hasUpdate(latest, { status: 'disabled', expected_revision: 3 })).toBe(true);
  expect(hasUpdate(latest, { name: '我的名字', expected_revision: 3 })).toBe(false);
});

it('[F1-10m-POOL-UNIT#4] 展示时段按北京时间换算，与浏览器时区无关，空即不限', () => {
  expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(300);
  const settings = settingsOf({ ...ITEM, start_at: '2027-03-13T18:30:00Z' });
  // 02:30 on that day does not exist in New York.
  expect(settings.start).toBe('2027-03-14 02:30:00');
  expect(boundOf(settings.start)).toBe('2027-03-14T02:30:00+08:00');
  expect(boundOf('')).toBeNull();
});

it('[F1-10m-POOL-UNIT#5] 改商品只带改过的项：清空时段为 null，删光标签为 []，没动标签不带', () => {
  const settings = settingsOf(ITEM);
  expect(itemUpdateOf(ITEM, settings)).toBeUndefined();
  expect(itemUpdateOf(ITEM, { ...settings, sort: 0 })).toEqual({ sort: 0 });
  expect(itemUpdateOf(ITEM, { ...settings, end: '', tags: [] })).toEqual({
    end_at: null,
    tags: [],
  });
  expect(itemUpdateOf(ITEM, { ...settings, start: '2026-11-01 08:00:00' })).toEqual({
    start_at: '2026-11-01T08:00:00+08:00',
  });
});

it('[F1-10m-POOL-UNIT#6] 添加总带排序和时段；没填标签就不带，保留池里原有的标签', () => {
  expect(itemAddOf({ item_ref: 'v1.a.b' }, NEW_SETTINGS)).toEqual({
    item_ref: 'v1.a.b',
    sort: 0,
    start_at: null,
    end_at: null,
  });
  expect(itemAddOf({ link_text: 'x' }, { ...NEW_SETTINGS, tags: ['新品'] })).toMatchObject({
    link_text: 'x',
    tags: ['新品'],
  });
});

it('[F1-10m-POOL-UNIT#7] 标签与服务端同一套规范化：全角、空白、重复；按字数和个数拦', () => {
  expect(normalizeTags([' ６１８  大促 ', '618 大促', ' ', '新品'])).toEqual(['618 大促', '新品']);
  expect(tagsProblem(['𠮷'.repeat(16)])).toBeUndefined();
  expect(tagsProblem(['字'.repeat(17)])).toBe('long');
  expect(tagsProblem(['a\u0007b'])).toBe('control');
  expect(tagsProblem(Array.from({ length: 11 }, (_, index) => String(index)))).toBe('many');
  // Only an empty box means no filter; spaces alone are refused, as the server does.
  expect([tagFilterOf(''), tagFilterOf('  '), tagFilterOf(' 新品 ')]).toEqual([
    undefined,
    null,
    '新品',
  ]);
});

it('[F1-10m-POOL-UNIT#8] 设置检查：排序为非负整数，结束须晚于开始', () => {
  expect(settingsErrors(NEW_SETTINGS)).toEqual({});
  expect(settingsErrors({ ...NEW_SETTINGS, sort: null })).toEqual({ sort: t.settings.sortInvalid });
  const same = '2026-11-01 08:00:00';
  expect(settingsErrors({ ...NEW_SETTINGS, start: same, end: same })).toEqual({
    end_at: t.settings.windowInvalid,
  });
});

it('[F1-10m-POOL-UNIT#9] 时段两端都算在内；新增与覆盖按添加时间和修改时间区分', () => {
  const end = Date.parse(ITEM.end_at!);
  expect(windowState(ITEM, end)).toBeUndefined();
  expect(windowState(ITEM, end + 1)).toBe('over');
  expect(windowState({ start_at: ITEM.end_at, end_at: null }, end - 1)).toBe('pending');
  expect(wasInserted(ITEM)).toBe(false);
  expect(wasInserted({ ...ITEM, updated_at: '2026-10-20T02:00:00Z' })).toBe(true);
});

it('[F1-10m-POOL-UNIT#10] 候选翻页按商品编号去重；空的末页退回真正的最后一页；编号整段转义', () => {
  const row = (key: string, ref: string) => ({ product_key: key, item_ref: ref }) as Candidate;
  const merged = mergeCandidates([row('a', '1')], [row('a', '2'), row('b', '3'), row('b', '4')]);
  expect(merged.map((one) => one.item_ref)).toEqual(['1', '3']);
  expect([lastPageBefore(3, 0, 25), lastPageBefore(2, 0, 0), lastPageBefore(2, 5, 25)]).toEqual([
    2,
    1,
    undefined,
  ]);
  expect(itemUrl('p', 'tb:a%b')).toBe('/admin/v1/product-pools/p/items/tb%3Aa%25b');
});

it('[F1-10m-POOL-UNIT#11] 50401 只在先问联盟的写操作里算明确失败；断线和其他 5xx 都是结果未知', () => {
  const noAnswer = refused(50401, 504);
  expect(outcomeUnknown(noAnswer, true)).toBe(false);
  expect(outcomeUnknown(noAnswer, false)).toBe(true);
  expect(outcomeUnknown(refused(50001, 500), true)).toBe(true);
  expect(outcomeUnknown(new TypeError('reset'), true)).toBe(true);
  expect(outcomeUnknown(refused(30147, 422), true)).toBe(false);
});

it('[F1-10m-POOL-UNIT#12] 拒绝说明：限频带秒数，未知码用服务端原话；搜索开关关闭时不给重试', () => {
  expect(refusalText(refused(42901, 429, { retryAfterSeconds: 7 }))).toBe(t.errors.limited(7));
  expect(refusalText(refused(39999, 422, { msg: '原因' }))).toBe(t.errors.refused('原因'));
  expect(refusalText(refused(30147, 422))).toBe(t.errors.blocked);
  const off = refused(50304, 503, { data: { platform: 'jd', reason: 'search_disabled' } });
  expect(searchFailure(off, 'jd')).toEqual({
    text: t.add.searchDisabled('京东'),
    retry: false,
    expired: false,
  });
  expect(searchFailure(refused(50304, 503), 'jd').retry).toBe(true);
  expect(searchFailure(refused(20001, 400, { data: { fields: ['cursor'] } }), 'jd').expired).toBe(
    true,
  );
});
