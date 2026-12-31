// F1-18b 活动专题页的夹具：页面、区块、条目、商品卡、假桥与假服务端。只有数据和假传输，不碰 DOM，
// jsdom 用例、Node 用例与真浏览器用例都能引用（所以这里不引 node: 模块）。
import type { BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import { vi } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import type { components } from '../../../../packages/contracts-ts/src/index.ts';
import { installBridge } from '../bridge-sdk/kit.ts';

export type ProductCard = components['schemas']['ProductCard'];
export type Obj = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// 文案

const texts = dictionary.texts;

export const TEXT = {
  retry: texts['state.retry'],
  priceBasis: texts['price_basis'],
  priceBasisGeneral: texts['price_basis.general'],
  rebateEstimate: texts['rebate_estimate'],
  rebateCompare: texts['rebate_compare'],
  rebateUnknown: texts['rebate_amount_unknown'],
  loginToView: texts['rebate_login_to_view'],
  specNote: texts['spec_min_price_note'],
  presaleNote: texts['presale.price_note'],
  // 契约文案字典里还没有键，按本任务规格的原文断言。
  openInApp: '请在凑狸 App 内打开',
  ended: '活动已结束',
  notOpened: '没有打开，请重试',
  explain: '价格说明',
  priceUnavailable: '暂时查不到该商品价格',
  estimate: '预估返',
} as const;

// ---------------------------------------------------------------------------------------------
// 时刻（契约只收 +08:00 的写法）

export const NOW = '2026-12-30T12:00:00+08:00';
export const START = '2026-12-30T12:00:00+08:00';
export const END = '2026-12-30T18:00:00+08:00';

// ---------------------------------------------------------------------------------------------
// 页面与区块

export const SLUG = 'double-12_2026';
export const PAGE_VERSION = 7;

export function pageData(sections: readonly Obj[], slug = SLUG): Obj {
  return { page_key: `custom:${slug}`, version: PAGE_VERSION, ttl_sec: 300, sections };
}

/** 一张合格的 banner 条目：https 图片，跳帮助中心；`alt` 与 `title` 都是 name。 */
export function bannerItem(name: string, over: Obj = {}): Obj {
  return {
    title: name,
    alt: name,
    image: 'https://img.example.test/banner/main.jpg',
    action: { route: 'Help', params: { article_id: 'sign_in_guide' } },
    ...over,
  };
}

export function banner(id: string, items: readonly Obj[], over: Obj = {}): Obj {
  return {
    id,
    type: 'banner',
    version: 1,
    props: { height_ratio: 0.4 },
    data_source: { kind: 'static', items },
    ...over,
  };
}

/** 接商品池的商品列表。 */
export function grid(id: string, title: string, over: Obj = {}, columns: 1 | 2 = 2): Obj {
  return {
    id,
    type: 'product_grid',
    version: 1,
    props: { columns, title },
    data_source: { kind: 'product_pool', pool_id: 'pool_custom', limit: 20 },
    ...over,
  };
}

// ---------------------------------------------------------------------------------------------
// 商品卡

const SOURCES: Readonly<Partial<Record<ProductCard['platform'], ProductCard['source']>>> = {
  taobao: 'taobao_union',
  jd: 'jd_union',
  pdd: 'pdd_union',
};

/** 有券卡：券前 ¥89.9、券 ¥12、券后 ¥77.9，预估返 ¥2.69，返后价（不许出现）¥75.21。 */
export function card(title: string, over: Partial<ProductCard> = {}): ProductCard {
  const platform = over.platform ?? 'taobao';
  const hasCoupon = over.coupon_fen !== 0;
  const key = Array.from(title, (char) => (char.codePointAt(0) ?? 0).toString(36)).join('');
  return {
    product_key: `${platform}:${key}`,
    item_ref: `v1.${key}.c2ln`,
    platform,
    title,
    image: 'https://img.example.test/p/main.jpg',
    price_fen: 8990,
    coupon_fen: 1200,
    final_price_fen: 7790,
    est_net_price_fen: 7521,
    rebate_min_fen: 269,
    rebate_max_fen: 269,
    rebate_basis: 'normal',
    benefit_tags: hasCoupon ? ['有券'] : [],
    is_presale: false,
    link_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
    cta: { text_key: 'btn.buy.rebate' },
    quoted_at: '2026-12-30T11:59:00+08:00',
    stale: false,
    age_sec: 60,
    source: SOURCES[platform] ?? 'taobao_union',
    disclaimer_keys: [hasCoupon ? 'price_basis' : 'price_basis.general', 'rebate_estimate'],
    availability: 'ok',
    ad_label: null,
    price_spec_hint: null,
    ...over,
  };
}

/** 无券卡：售价 ¥59.9，预估返 ¥2.69。 */
export function plainCard(title: string, over: Partial<ProductCard> = {}): ProductCard {
  return card(title, {
    price_fen: 5990,
    coupon_fen: 0,
    final_price_fen: 5990,
    est_net_price_fen: 5721,
    ...over,
  });
}

/** `amount_unknown` 卡：商品标识、价格与返利都是 null（契约 ProductCard 的说明）。 */
export function unknownCard(title: string): ProductCard {
  return card(title, {
    product_key: null,
    price_fen: null,
    coupon_fen: null,
    final_price_fen: null,
    est_net_price_fen: null,
    rebate_min_fen: null,
    rebate_max_fen: null,
    rebate_basis: 'amount_unknown',
    benefit_tags: [],
    cta: { text_key: 'btn.buy.rebate_unknown' },
    disclaimer_keys: ['rebate_amount_unknown'],
  });
}

// ---------------------------------------------------------------------------------------------
// 假桥

type Respond = (request: BridgeRequest) => BridgeResponse | Promise<BridgeResponse>;

export const NATIVE_ENV = {
  platform: 'android',
  app_version: '2.4.6',
  build: '2468',
  channel: 'official',
  os_version: '15',
  bridge_version: 1,
  safe_area: { top: 0, right: 0, bottom: 0, left: 0 },
} as const;

export function ok(request: BridgeRequest, data: unknown): BridgeResponse {
  return { id: request.id, code: 0, msg: '', data };
}

export function refused(request: BridgeRequest): BridgeResponse {
  return { id: request.id, code: 90500, msg: 'fixture failure' };
}

export function configResult(platformStatus: Obj): Obj {
  return { values: { features: { flags: {}, platform_status: platformStatus } } };
}

const ALL_ON = { taobao: 'on', jd: 'on', pdd: 'on' } as const;

export interface BridgeOptions {
  appVersion?: string;
  platformStatus?: Obj;
  /** 改写或补充某个方法的应答；补充的方法同时会被声明。 */
  answers?: Readonly<Record<string, Respond>>;
  /** 不声明的方法。 */
  without?: readonly string[];
}

export function pageBridge(options: BridgeOptions = {}) {
  const answers = new Map<string, Respond>(
    Object.entries({
      'app.getEnv': (request: BridgeRequest) =>
        ok(request, { ...NATIVE_ENV, app_version: options.appVersion ?? NATIVE_ENV.app_version }),
      'app.getConfig': (request: BridgeRequest) =>
        ok(request, configResult(options.platformStatus ?? ALL_ON)),
      'nav.open': (request: BridgeRequest) => ok(request, { opened: true }),
      'track.event': (request: BridgeRequest) => ok(request, {}),
      ...options.answers,
    }),
  );
  for (const method of options.without ?? []) answers.delete(method);
  const { postMessage } = installBridge([...answers.keys()], (request) => {
    const answer = answers.get(request.method);
    return answer === undefined ? refused(request) : answer(request);
  });
  /** 某个方法历次收到的参数。 */
  const calls = (method: string): Obj[] =>
    postMessage.mock.calls
      .map(([request]) => request)
      .filter((request) => request.method === method)
      .map((request) => request.params as Obj);
  return {
    calls,
    /** 历次 `sdui_card_error` 的 props。 */
    cardErrors: (): Obj[] =>
      calls('track.event')
        .filter((params) => params['name'] === 'sdui_card_error')
        .map((params) => params['props'] as Obj),
  };
}

export type FakeBridge = ReturnType<typeof pageBridge>;

// ---------------------------------------------------------------------------------------------
// 假服务端

export const API_ENV = { apiBaseUrl: 'https://api.fixture.invalid', appId: 'fixture_brand' };

type Answer = Response | Promise<Response>;

function json(status: number, body: Obj): Response {
  return new Response(JSON.stringify({ msg: '', trace_id: 'fixture-trace', ...body }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function success(data: unknown): Response {
  return json(200, { code: 0, data });
}

/** 30701：页面不存在或已下线。 */
export function notFound(): Response {
  return json(404, { code: 30701 });
}

/** 50001：服务端错误。 */
export function serverError(): Response {
  return json(500, { code: 50001 });
}

export function batch(items: readonly unknown[], nextCursor: string | null = null): Response {
  return success({ items, next_cursor: nextCursor, has_more: nextCursor !== null });
}

export interface ItemsQuery {
  cursor: string | null;
  /** 这个区块的第几次请求，从 1 起。 */
  nth: number;
}

export type ItemsAnswer = readonly unknown[] | ((query: ItemsQuery) => Answer);

export interface SentRequest {
  /** 解码后的路径（路径参数里的冒号会被编码）。 */
  path: string;
  cursor: string | null;
  authorization: string | null;
}

const ITEMS_PATH = /^\/v1\/pages\/[^/]+\/sections\/([^/]+)\/items$/;
const PAGE_PATH = /^\/v1\/pages\/[^/]+$/;

/**
 * page：一份页面数据，或每次取页时现给应答；items：按区块 id 给商品（数组等于只有一批、没有游标）。
 */
export function fakeServer(
  page: Obj | (() => Answer),
  items: Readonly<Record<string, ItemsAnswer>> = {},
) {
  const requests: SentRequest[] = [];
  const itemsOf = (section: string): SentRequest[] =>
    requests.filter((request) => ITEMS_PATH.exec(request.path)?.[1] === section);
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const sent: SentRequest = {
      path: decodeURIComponent(url.pathname),
      cursor: url.searchParams.get('cursor'),
      authorization: request.headers.get('authorization'),
    };
    requests.push(sent);
    if (PAGE_PATH.test(sent.path)) {
      return typeof page === 'function' ? (page as () => Answer)() : success(page);
    }
    const section = ITEMS_PATH.exec(sent.path)?.[1];
    const answer = section === undefined ? undefined : items[section];
    if (section === undefined || answer === undefined) return notFound();
    if (typeof answer !== 'function') return batch(answer);
    return answer({ cursor: sent.cursor, nth: itemsOf(section).length });
  });
  return {
    fetch,
    requests,
    pageRequests: (): SentRequest[] => requests.filter(({ path }) => PAGE_PATH.test(path)),
    itemRequests: itemsOf,
  };
}

export type FakeServer = ReturnType<typeof fakeServer>;
