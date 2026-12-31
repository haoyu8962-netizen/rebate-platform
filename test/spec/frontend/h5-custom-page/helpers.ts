// jsdom 用例共用的渲染与查询。默认只假 Date（停在 NOW），这样 waitFor 仍按真实计时轮询；要让时钟走动的
// 用例传 clock: 'running'，改用 until / advance，不真等。
import { act, cleanup, configure, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { createAppApi } from '../../../../apps/h5/src/shared/api/app-api.ts';
import { createQueryClient } from '../../../../apps/h5/src/shared/query.ts';
import {
  API_ENV,
  fakeServer,
  NOW,
  pageBridge,
  pageData,
  SLUG,
  TEXT,
  type BridgeOptions,
  type FakeBridge,
  type ItemsAnswer,
  type Obj,
} from './fixtures.ts';
import { customPagePath, loadCustomPage, pageElement } from './page.ts';

configure({ asyncUtilTimeout: 5_000 });

/** 装假时钟之前取下来的真定时器：假时钟下也要给懒加载分包和假服务端留真实的事件循环。 */
const realSetTimeout = globalThis.setTimeout;

async function realTurn(): Promise<void> {
  await new Promise<void>((resolve) => {
    realSetTimeout(resolve, 5);
  });
}

let client: ReturnType<typeof createQueryClient> | undefined;
let originalUrl = '';

function unmount(): void {
  cleanup();
  client?.clear();
  client = undefined;
  vi.unstubAllGlobals();
}

beforeEach(() => {
  originalUrl = window.location.href;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  window.history.replaceState(null, '', originalUrl);
});

export interface Scenario {
  /** 页面区块；也可以用 page 直接给取页应答。 */
  sections?: readonly Obj[];
  page?: () => Response | Promise<Response>;
  items?: Readonly<Record<string, ItemsAnswer>>;
  /** null：没有桥。 */
  bridge?: BridgeOptions | null;
  /** 地址里 `?` 起的部分，默认带合法 slug。 */
  search?: string;
  /** 进页时钟（毫秒），默认 NOW。 */
  at?: number;
  /** running：定时器与 Date 一起假，由用例推进。 */
  clock?: 'running';
}

const NO_CALLS: FakeBridge = { calls: () => [], cardErrors: () => [] };

/** 打开专题页。同一条用例里再次调用时，先卸下上一次的页面、桥与请求记录。 */
export async function open(scenario: Scenario = {}) {
  const Component = await loadCustomPage();
  unmount();
  if (scenario.clock === 'running') {
    vi.useRealTimers();
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  }
  vi.setSystemTime(scenario.at ?? Date.parse(NOW));
  const http = fakeServer(scenario.page ?? pageData(scenario.sections ?? []), scenario.items);
  vi.stubGlobal('fetch', http.fetch);
  const native = scenario.bridge === null ? undefined : pageBridge(scenario.bridge);
  const url = `${customPagePath()}${scenario.search ?? `?slug=${SLUG}`}`;
  window.history.replaceState(null, '', url);
  const api = createAppApi({ env: API_ENV, fetch: http.fetch });
  client = createQueryClient();
  const options = { Component, api, client, url };
  const view = render(pageElement(options));
  return {
    http,
    /** 没有桥时一直是空记录。 */
    bridge: native ?? NO_CALLS,
    rerender: () => view.rerender(pageElement(options)),
  };
}

// ---------------------------------------------------------------------------------------------
// 等待

/** 让已经在途的请求、桥应答和渲染都走完，用在「没有再发请求」「没有出现」之前。 */
export async function quiet(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await act(realTurn);
}

/** clock: 'running' 专用：反复小步推进假时钟，直到 check 为真（有界）。 */
export async function until(check: () => boolean, label: string, rounds = 600): Promise<void> {
  for (let i = 0; i < rounds && !check(); i += 1) await advance(1);
  expect(check(), label).toBe(true);
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await realTurn();
  });
}

/** clock: 'running' 专用：假时钟停在原处，只冲刷微任务、已到期的回调与渲染，用来核「就在这一毫秒」。 */
export async function settleInPlace(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await advance(0);
}

// ---------------------------------------------------------------------------------------------
// 页面文字

/** 去掉空白并统一全角人民币符号，文字与金额分在不同元素里也能连着比。 */
export function plain(text: string | null): string {
  return (text ?? '').replace(/\s+/g, '').replaceAll('￥', '¥');
}

export function pageText(): string {
  return plain(document.body.textContent);
}

export function countOf(haystack: string, needle: string): number {
  return haystack.split(plain(needle)).length - 1;
}

export async function sees(text: string): Promise<void> {
  await waitFor(() => expect(pageText(), `页面上看到「${text}」`).toContain(plain(text)));
}

export function lacks(...hidden: string[]): void {
  for (const text of hidden) {
    expect(pageText(), `页面上没有「${text}」`).not.toContain(plain(text));
  }
}

export function retryButtons(): HTMLElement[] {
  return screen.queryAllByRole('button', { name: TEXT.retry });
}

// ---------------------------------------------------------------------------------------------
// 可点元素：banner 条目与商品卡都按角色和名字找

const accessibleNames = new WeakMap<Element, string>();

function controls(label: string): HTMLElement[] {
  const name = (accessibleName: string, element: Element): boolean => {
    accessibleNames.set(element, accessibleName);
    return accessibleName.includes(label) && accessibleName !== TEXT.explain;
  };
  const roles = ['button', 'link'] as const;
  return roles.flatMap((role) => screen.queryAllByRole(role, { name }));
}

/**
 * 页面上有没有这张 banner：读屏名称、文字、aria-label 或图片 alt 里有它的名字。横滑怎么做不作要求，
 * 所以没轮到的那几张对读屏隐藏也算在页面上。
 */
export function hasBanner(label: string): boolean {
  const name = (accessibleName: string, element: Element): boolean =>
    [
      accessibleName,
      element.textContent,
      element.getAttribute('aria-label'),
      ...Array.from(element.querySelectorAll('img'), (image) => image.alt),
    ].some((text) => text?.includes(label) === true);
  const roles = ['button', 'link'] as const;
  return roles.some((role) => screen.queryAllByRole(role, { name, hidden: true }).length > 0);
}

export async function seesBanner(name: string): Promise<void> {
  await waitFor(() => expect(hasBanner(name), `看到 banner「${name}」`).toBe(true));
}

export function lacksBanner(name: string): void {
  expect(hasBanner(name), `没有 banner「${name}」`).toBe(false);
  lacks(name);
}

export interface CardView {
  element: HTMLElement;
  /** 可点元素的 textContent（去空白）。 */
  text: string;
  /** textContent 加读屏名称（去空白），「必须有」「不能有」都在这个范围里查。 */
  scope: string;
}

export function hasCard(title: string): boolean {
  return controls(title).length > 0;
}

export function cardNow(title: string): CardView {
  const found = controls(title);
  expect(found, `以「${title}」为名字的可点元素恰一个`).toHaveLength(1);
  const element = found[0] as HTMLElement;
  const text = plain(element.textContent);
  return { element, text, scope: `${text}\n${plain(accessibleNames.get(element) ?? '')}` };
}

export async function seesCard(title: string): Promise<CardView> {
  await waitFor(() => expect(hasCard(title), `看到商品「${title}」`).toBe(true));
  return cardNow(title);
}

export function expectCard(
  view: CardView,
  expected: { has?: readonly (string | RegExp)[]; lacks?: readonly string[] },
): void {
  for (const wanted of expected.has ?? []) {
    if (typeof wanted === 'string') expect(view.scope).toContain(plain(wanted));
    else expect(view.scope).toMatch(wanted);
  }
  for (const banned of expected.lacks ?? []) expect(view.scope).not.toContain(plain(banned));
}

/** 等在途的配置应答与渲染都走完再取这张卡：返利要等平台状态返回才显示。 */
export async function settledCard(title: string): Promise<CardView> {
  await seesCard(title);
  await quiet();
  return cardNow(title);
}

/** 金额集合：卡的可见文字里全部金额去重后恰为这些，多一个、多一位末尾零、混进千分位都不等。 */
export function expectAmounts(view: CardView, expected: readonly string[]): void {
  const found = new Set(view.text.match(/¥\d+(?:\.\d+)?/g) ?? []);
  expect([...found].sort(), '卡内的全部金额').toEqual([...expected].sort());
}

/** 标签紧接金额：在卡的可见文字里相连（去空白后），不算读屏名称。 */
export function expectJoined(view: CardView, ...joined: string[]): void {
  for (const text of joined) expect(view.text).toContain(plain(text));
}

/** 一张 banner 的可点元素，恰一个。 */
export function bannerControl(name: string): HTMLElement {
  const found = controls(name);
  expect(found, `以「${name}」为名字的可点元素恰一个`).toHaveLength(1);
  return found[0] as HTMLElement;
}

/**
 * 某张卡的「价格说明」按钮：每张卡各一个，按文档顺序与卡一一对应。shown 是页面上全部商品的标题，
 * 顺序与页面一致。
 */
export function explainButton(title: string, shown: readonly string[]): HTMLElement {
  const buttons = screen.getAllByRole('button', { name: TEXT.explain });
  expect(buttons, '每张卡一个「价格说明」按钮').toHaveLength(shown.length);
  return buttons[shown.indexOf(title)] as HTMLElement;
}
