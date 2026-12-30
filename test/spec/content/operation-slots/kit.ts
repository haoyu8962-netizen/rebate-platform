// B1-36 §9：运营位后台（BR-TEXT-28 / 29 / 30，契约 CT-27）规则测试的公用夹具。
// 只经真实 admin / api 入口验收；每个用例独立 app_id，不清表。冻结的 kit 只读引用，不改。
//
// 先红口径：
// - 种「我的」「搜索」数据一律经 mustStore：库约束还没放开时，这一步以断言变红（把拒绝原因转成
//   文字再断言，不让 pg 异常直接冒出来）；
// - 主干上本就成立的正例不单独成 it，与对应反例写在同一个 it 里。
// 时间：admin 与 api 入口各有一个 FixedClock，都从 NOW 开始；cst(偏移) 以 NOW 为原点给出 +08:00
// 时刻。读接口只取离边界至少 1 秒的时刻。
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import { createValidatorCompiler } from '../../../../apps/api/src/modules/platform/validation/index.ts';
import { grant, seed, type Seed } from '../../admin/accounts/kit.ts';
import {
  NOW,
  fixture,
  signedIn,
  type Fixture,
  type Harness,
  type Response,
} from '../../admin/auth/kit.ts';
import { putRow } from '../config-items/kit.ts';
import {
  contract,
  publish,
  rejected,
  save,
  send,
  snapshot,
  version,
  type Sent,
} from '../pages-admin/kit.ts';

export const SECOND = 1000;
export const HOUR = 3_600_000;
export const MEDIA_BASE = 'https://media.slots.test/media/';
export const H5_ORIGIN = 'https://h5.example.test';
/** 白名单里的第二个站内 origin，与 h5_base_url 的 origin 不同。 */
export const TOPICS_ORIGIN = 'https://topics.example.test';

/** NOW 之后 offsetMs 毫秒的时刻，后台写法（ISO 8601、+08:00）。 */
export function cst(offsetMs: number): string {
  const local = new Date(Date.parse(NOW) + offsetMs + 8 * HOUR);
  return `${local.toISOString().slice(0, 19)}+08:00`;
}

// ---- 夹具 --------------------------------------------------------------------------------------

/** 一个 App 与它的两个后台账号（超管 owner，普通账号 actor）；不登录。 */
export async function site(h: Harness) {
  const appId = `b1_36_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const owner = await seed(h, appId, { isSuper: true });
  const actor = await seed(h, appId);
  return { appId, owner, actor };
}
export type Site = Awaited<ReturnType<typeof site>>;

/**
 * admin 入口，actor 只有 content.page 一个权限点、没有二次验证令牌。`origins` 为 bridge_origins
 * 的值，null = 不写这一项（此时白名单是 h5_base_url 的 origin）。
 */
export async function setup(
  h: Harness,
  origins: readonly string[] | null = [H5_ORIGIN, TOPICS_ORIGIN],
) {
  const f = await fixture(h, { env: { MEDIA_PUBLIC_BASE_URL: MEDIA_BASE } });
  const { appId, owner, actor } = await site(h);
  await grant(h, actor, owner, ['content.page']);
  await putRow(h, appId, 'h5_base_url', `${H5_ORIGIN}/`);
  if (origins !== null) await putRow(h, appId, 'bridge_origins', { origins });
  const session = await signedIn(f, actor);
  return { ...f, appId, owner, actor, token: session.admin_token };
}
export type Setup = Awaited<ReturnType<typeof setup>>;

/** 种数据的前提断言：写不进库就以断言变红，原因写在断言的实际值里。 */
export async function mustStore(work: Promise<unknown>, what: string): Promise<void> {
  const outcome = await work.then(
    () => 'stored',
    (error: unknown) => String(error),
  );
  expect(outcome, `前提：${what} 能存进库`).toBe('stored');
}

type Sections = readonly object[];
interface Owner {
  readonly appId: string;
  readonly actor: Seed;
}

/** 绕过保存入口种 drafts.length 个草稿（版本 1..n，页面 revision 1）。 */
export async function seedDrafts(h: Harness, f: Owner, key: string, drafts: readonly Sections[]) {
  const insert = async () => {
    await h.db
      .insertInto('page_versions')
      .values(
        drafts.map((sections, index) => ({
          app_id: f.appId,
          page_key: key,
          version: index + 1,
          sections: sql<string>`${JSON.stringify(sections)}::jsonb`,
          status: 'draft',
          created_by_admin_id: f.actor.id,
          created_at: NOW,
        })),
      )
      .execute();
    await h.db
      .insertInto('pages')
      .values({
        app_id: f.appId,
        page_key: key,
        revision: 1,
        updated_by_admin_id: f.actor.id,
        created_at: NOW,
        updated_at: NOW,
      })
      .execute();
  };
  await mustStore(insert(), `page_key=${key} 的草稿`);
}

/** 种一个已全量发布的页面（版本 1）。 */
export async function seedPublished(h: Harness, f: Owner, key: string, sections: Sections) {
  const insert = async () => {
    await h.db
      .insertInto('page_versions')
      .values({
        app_id: f.appId,
        page_key: key,
        version: 1,
        sections: sql`${JSON.stringify(sections)}::jsonb`,
        status: 'published',
        publish_at: NOW,
        publisher: f.actor.id,
        created_by_admin_id: f.actor.id,
        created_at: NOW,
      })
      .execute();
    await h.db
      .insertInto('pages')
      .values({
        app_id: f.appId,
        page_key: key,
        current_version: 1,
        revision: 2,
        updated_by_admin_id: f.actor.id,
        created_at: NOW,
        updated_at: NOW,
      })
      .execute();
  };
  await mustStore(insert(), `page_key=${key} 的已发布版本`);
}

/** 种一个灰度中的页面：版本 1 全量、版本 2 灰度 percent%，两个版本都已发布。 */
export async function seedGray(
  h: Harness,
  f: Owner,
  key: string,
  page: { readonly full: Sections; readonly gray: Sections; readonly percent: number },
) {
  const insert = async () => {
    await h.db
      .insertInto('page_versions')
      .values(
        [page.full, page.gray].map((sections, index) => ({
          app_id: f.appId,
          page_key: key,
          version: index + 1,
          sections: sql<string>`${JSON.stringify(sections)}::jsonb`,
          status: 'published',
          publish_at: NOW,
          publisher: f.actor.id,
          created_by_admin_id: f.actor.id,
          created_at: NOW,
        })),
      )
      .execute();
    await h.db
      .insertInto('pages')
      .values({
        app_id: f.appId,
        page_key: key,
        current_version: 1,
        gray_version: 2,
        gray_percent: page.percent,
        revision: 3,
        updated_by_admin_id: f.actor.id,
        created_at: NOW,
        updated_at: NOW,
      })
      .execute();
  };
  await mustStore(insert(), `page_key=${key} 的灰度版本`);
}

/**
 * 一个确定命中（hit）或确定不命中 percent% 灰度的设备号。桶按 BR-ID-11 细则独立计算：
 * sha256(app_id:device_id) 前八字节对 10000 取模，小于 percent×100 即命中。
 */
export function deviceFor(appId: string, percent: number, hit: boolean): string {
  const limit = percent * 100;
  let found: string | undefined;
  for (let index = 0; index < 1000 && found === undefined; index += 1) {
    const device = `019a0000-0000-7000-8000-${index.toString(16).padStart(12, '0')}`;
    const digest = createHash('sha256').update(`${appId}:${device}`).digest();
    const inGray = Number(digest.readBigUInt64BE(0) % 10_000n) < limit;
    if (inGray === hit) found = device;
  }
  expect(found, `要有一个${hit ? '命中' : '不命中'}灰度的设备号`).toBeDefined();
  return found!;
}

// ---- 页面内容 ------------------------------------------------------------------------------------

/** 图标：地址文件名就是摘要；默认是配置的素材域下的 PNG。 */
export function icon(name: string, format: 'png' | 'svg' = 'png', base: string = MEDIA_BASE) {
  const sha256 = createHash('sha256').update(name).digest('hex');
  return { url: `${base}${sha256}.${format}`, sha256 };
}
export const HELP = { route: 'Help' };
export const web = (url: string) => ({ route: 'WebPage', params: { url } });
export const external = (url: string) => ({ route: 'ExternalPage', params: { url } });

export const meItem = (patch: object = {}) => ({
  title: '常见问题',
  icon: icon('help'),
  action: HELP,
  ...patch,
});
export const meSection = (items: Sections = [meItem()], patch: object = {}) => ({
  id: 'more_services',
  type: 'icon_grid',
  version: 1,
  props: { columns: 4 },
  data_source: { kind: 'static', items },
  ...patch,
});

export const picture = (patch: object = {}) => ({
  image: 'https://example.com/img/slot.png',
  action: HELP,
  ...patch,
});
export const searchBanner = (items: Sections = [picture()], patch: object = {}) => ({
  id: 'search_top',
  type: 'banner',
  version: 1,
  props: { height_ratio: 0.25 },
  data_source: { kind: 'static', items },
  ad_label: '推广',
  ...patch,
});
export const searchScroll = (props: object = { title: '今日好价' }, patch: object = {}) => ({
  id: 'search_top',
  type: 'product_scroll',
  version: 1,
  props,
  data_source: { kind: 'product_pool', pool_id: 'pool_demo_hot', limit: 10 },
  ...patch,
});

/** 首页（与专题页）的一张静态条目卡。 */
export const staticCard = (
  type: 'banner' | 'icon_grid' | 'activity_entry' | 'popup',
  id: string,
  items: Sections = [picture()],
  patch: object = {},
) => ({ id, type, version: 1, data_source: { kind: 'static', items }, ...patch });
/** 不看条目的卡，用来证明别的卡照常下发。 */
export const poolCard = (id: string, patch: object = {}) => ({
  id,
  type: 'product_grid',
  version: 1,
  props: { columns: 2 },
  data_source: { kind: 'product_pool', pool_id: 'pool_demo_daily', limit: 20 },
  ...patch,
});

// ---- 保存与发布 ----------------------------------------------------------------------------------

/** 一份该被拒的页面内容，`path` 是 data.fields 要指到的位置。 */
export interface Bad {
  readonly name: string;
  readonly sections: Sections;
  readonly path: string;
  /** 卡片数超限：指向整个 sections 数组也算指对。 */
  readonly orArray?: boolean;
}

/**
 * 20001，data.fields 至少有一项等于 path 或在它之下；其余各项只能在它之下或是它的上级（schema
 * 的外层报错），不得指到别处。
 */
export async function refusedAt(sent: Sent, bad: Bad): Promise<void> {
  const label = `${sent.op}：${bad.name}`;
  expect(sent.response.statusCode, `${label} ${JSON.stringify(sent.response.json())}`).toBe(400);
  await rejected(sent, 20001);
  const { fields } = sent.response.json<{ data: { fields: string[] } }>().data;
  const under = (field: string) => field === bad.path || field.startsWith(`${bad.path}.`);
  const above = (field: string) => bad.path.startsWith(`${field}.`);
  const hit = fields.some(under) || (bad.orArray === true && fields.includes('sections'));
  expect(hit, `${label}：fields 要指到 ${bad.path}，实际 ${fields.join('、')}`).toBe(true);
  const elsewhere = fields.filter((field) => !under(field) && !above(field));
  expect(elsewhere, `${label}：fields 不指向无关位置`).toEqual([]);
}

/** 每一份都在保存时被拒，库不变（页面还没建过）。 */
export async function refusedOnSave(h: Harness, f: Setup, key: string, cases: readonly Bad[]) {
  const before = await snapshot(h, f.appId);
  for (const bad of cases) {
    f.clock.advanceMs(SECOND);
    const sent = await send(f, 'save', key, { sections: bad.sections, expected_revision: 0 });
    await refusedAt(sent, bad);
  }
  expect(await snapshot(h, f.appId), '被拒的保存不留任何痕迹').toEqual(before);
}

/**
 * 绕过保存入口把每一份种成草稿，再逐个发布：都被拒，草稿仍是草稿、页面指针与审计都不变。
 * 返回之后可用的 revision（1）。
 */
export async function refusedOnPublish(h: Harness, f: Setup, key: string, cases: readonly Bad[]) {
  await seedDrafts(
    h,
    f,
    key,
    cases.map((bad) => bad.sections),
  );
  const before = await snapshot(h, f.appId);
  for (const [index, bad] of cases.entries()) {
    f.clock.advanceMs(SECOND);
    const sent = await send(f, 'publish', key, {
      version: index + 1,
      gray_percent: 100,
      expected_revision: 1,
    });
    await refusedAt(sent, bad);
  }
  const after = await snapshot(h, f.appId);
  expect(after, '被拒的发布不留任何痕迹').toEqual(before);
  const mine = after.versions.filter((row) => row.page_key === key);
  expect(mine.map((row) => row.status)).toEqual(cases.map(() => 'draft'));
  return 1;
}

/** 保存与发布两条路径都拒收；返回该页之后的 revision（1），供接着存合规内容。 */
export async function refusedBoth(h: Harness, f: Setup, key: string, cases: readonly Bad[]) {
  await refusedOnSave(h, f, key, cases);
  return refusedOnPublish(h, f, key, cases);
}

/** 可存可发布，存下的内容与提交的一致；返回发布后的 revision。 */
export async function accepted(f: Setup, key: string, revision: number, sections: object[]) {
  const draft = await save(f, key, revision, sections);
  expect(draft).toMatchObject({ page_key: key, status: 'draft', sections });
  const page = await publish(f, key, revision + 1, draft.version);
  expect(page).toMatchObject({ page_key: key, current_version: draft.version });
  expect(await version(f, key, draft.version)).toMatchObject({ status: 'published', sections });
  return revision + 2;
}

// ---- 契约校验 ------------------------------------------------------------------------------------

type Validator = ReturnType<ReturnType<typeof createValidatorCompiler>>;
const validators = new Map<string, Validator>();
let openapi: ReturnType<typeof contract> | undefined;

/** 响应体符合 contracts/openapi.yaml 里这个操作、这一类状态码的 schema。 */
export async function conforms(response: Response, method: 'get' | 'put', path: string) {
  const status = response.statusCode < 400 ? '200' : response.statusCode < 500 ? '4XX' : '5XX';
  const name = `${method} ${path} ${status}`;
  let check = validators.get(name);
  if (check === undefined) {
    openapi ??= contract();
    const operation = (await openapi).paths[path]![method]!;
    const { schema } = operation.responses[status]!.content['application/json']!;
    check = createValidatorCompiler()({ schema, httpPart: 'body' });
    validators.set(name, check);
  }
  const valid = check(response.json());
  expect(valid, `${name} ${JSON.stringify(check.errors)}`).toBe(true);
}

// ---- 公开读取 ------------------------------------------------------------------------------------

/** 新的 api 入口实例（自己的缓存与时钟，时钟从 NOW 开始）。 */
export const reader = (h: Harness): Promise<Fixture> => fixture(h, { entry: 'api' });

function get(api: Fixture, appId: string, url: string, device?: string): Promise<Response> {
  return api.app.inject({
    method: 'GET',
    url,
    headers: {
      'x-app-id': appId,
      'x-platform': 'ios',
      'x-app-version': '2.0.0',
      ...(device === undefined ? {} : { 'x-device-id': device }),
    },
  });
}

export type DeliveredPage = Schema<'Page'>;
const PAGE_PATH = '/v1/pages/{page_key}';

/** 游客（ios 2.0.0，可带设备号）读到的页面，已过契约。 */
export async function served(
  api: Fixture,
  appId: string,
  key: string,
  device?: string,
): Promise<DeliveredPage> {
  const response = await get(api, appId, `/v1/pages/${encodeURIComponent(key)}`, device);
  expect(response.statusCode, `${key} ${JSON.stringify(response.json())}`).toBe(200);
  await conforms(response, 'get', PAGE_PATH);
  return response.json<{ data: DeliveredPage }>().data;
}

/** 页面不可下发：30701。 */
export async function notServed(api: Fixture, appId: string, key: string): Promise<void> {
  const response = await get(api, appId, `/v1/pages/${encodeURIComponent(key)}`);
  expect(response.statusCode, JSON.stringify(response.json())).toBe(404);
  expect(response.json()).toMatchObject({ code: 30701 });
  await conforms(response, 'get', PAGE_PATH);
}

export const idsOf = (page: DeliveredPage) => page.sections.map((section) => section['id']);

interface WithItems {
  data_source?: { items?: Record<string, unknown>[] };
}
/** 第 index 张卡的静态条目。 */
export function itemsOf(page: DeliveredPage, index = 0): Record<string, unknown>[] {
  const section = page.sections[index] as unknown as WithItems | undefined;
  expect(section, `第 ${index + 1} 张卡要下发`).toBeDefined();
  return section?.data_source?.items ?? [];
}
export const titlesOf = (page: DeliveredPage, index = 0) =>
  itemsOf(page, index).map((item) => item['title']);

const HOT_WORDS_PATH = '/v1/search/hot-words';
export interface PublicSearch {
  hot_words: unknown;
  keyword_routes: unknown;
  default_word?: string | null;
}
/** 新实例读公开的热词接口（不受上一次读取的缓存影响），已过契约。 */
export async function publicSearch(h: Harness, appId: string): Promise<PublicSearch> {
  const response = await get(await reader(h), appId, HOT_WORDS_PATH);
  expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
  await conforms(response, 'get', HOT_WORDS_PATH);
  return response.json<{ data: PublicSearch }>().data;
}
