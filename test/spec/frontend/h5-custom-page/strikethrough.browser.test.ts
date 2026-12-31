/// <reference types="@vitest/browser-playwright" />
// F1-18b 真浏览器：券前价不用删除线（BR-PRICE-04）。jsdom 不加载样式，只能在这里看计算后的样式；
// 「不断言元素结构与样式」只为这一处开例外。
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createAppApi } from '../../../../apps/h5/src/shared/api/app-api.ts';
import { createQueryClient } from '../../../../apps/h5/src/shared/query.ts';
import '../../../../apps/h5/src/shared/styles/index.css';
import { API_ENV, card, fakeServer, grid, NOW, pageBridge, pageData, SLUG } from './fixtures.ts';
import { customPagePath, loadCustomPage, pageElement } from './page.ts';

const TITLES = ['保温杯', '帆布鞋'] as const;
const BEFORE_COUPON = '券前¥89.9';

/** 装假时钟之前取下来的真定时器，只用来让出事件循环。 */
const realSetTimeout = globalThis.setTimeout;

let root: Root | undefined;
let client: ReturnType<typeof createQueryClient> | undefined;
let container: HTMLElement | undefined;
let originalUrl = '';
let viewport: { width: number; height: number };

beforeEach(async () => {
  originalUrl = window.location.href;
  viewport = { width: innerWidth, height: innerHeight };
  await page.viewport(375, 844);
});

afterEach(async () => {
  root?.unmount();
  root = undefined;
  client?.clear();
  client = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '', originalUrl);
  await page.viewport(viewport.width, viewport.height);
});

/** 推进假时钟 1 毫秒，再让两帧真实渲染走完。 */
async function step(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1);
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => realSetTimeout(resolve, 0)));
  });
}

/** 以商品标题为名字的可点元素。 */
function cardElements(title: string): Element[] {
  const roles = ['button', 'link'] as const;
  return roles.flatMap((role) => page.getByRole(role, { name: title }).elements());
}

/** 可见文字，去空白并统一全角人民币符号。 */
function textOf(element: Element | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, '').replaceAll('￥', '¥');
}

function ancestorsOf(element: Element): Element[] {
  const found: Element[] = [];
  for (let at = element.parentElement; at !== null; at = at.parentElement) found.push(at);
  return found;
}

it('[AC-F1-18b#66] 淘宝、拼多多有券卡都看得到券前价，可点元素、它的全部后代和祖先都没有删除线', async () => {
  const Component = await loadCustomPage();
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(Date.parse(NOW));
  const http = fakeServer(pageData([grid('goods', '今日好物')]), {
    goods: [card(TITLES[0]), card(TITLES[1], { platform: 'pdd' })],
  });
  vi.stubGlobal('fetch', http.fetch);
  pageBridge();
  const url = `${customPagePath()}?slug=${SLUG}`;
  window.history.replaceState(null, '', url);
  client = createQueryClient();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const api = createAppApi({ env: API_ENV, fetch: http.fetch });
  root.render(pageElement({ Component, api, client, url }));

  const ready = (): boolean =>
    TITLES.every((title) => textOf(cardElements(title)[0]).includes(BEFORE_COUPON));
  for (let i = 0; i < 300 && !ready(); i += 1) await step();

  for (const title of TITLES) {
    const found = cardElements(title);
    expect(found, `以「${title}」为名字的可点元素恰一个`).toHaveLength(1);
    const element = found[0] as Element;
    expect(textOf(element), `「${title}」卡内看得到券前价`).toContain(BEFORE_COUPON);
    const around = [element, ...element.querySelectorAll('*'), ...ancestorsOf(element)];
    const struck = around.filter((node) =>
      getComputedStyle(node).textDecorationLine.includes('line-through'),
    );
    expect(
      struck.map((node) => node.tagName),
      `「${title}」卡带删除线的元素`,
    ).toEqual([]);
  }
}, 30_000);
