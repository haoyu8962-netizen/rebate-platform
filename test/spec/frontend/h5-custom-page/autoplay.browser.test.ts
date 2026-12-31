/// <reference types="@vitest/browser-playwright" />
// F1-18b 真浏览器：banner 不自动轮播。只比第一张可点元素的左边坐标，不读滚动容器，不断言实现方式。
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createAppApi } from '../../../../apps/h5/src/shared/api/app-api.ts';
import { createQueryClient } from '../../../../apps/h5/src/shared/query.ts';
import '../../../../apps/h5/src/shared/styles/index.css';
import {
  API_ENV,
  banner,
  bannerItem,
  fakeServer,
  NOW,
  pageBridge,
  pageData,
  SLUG,
} from './fixtures.ts';
import { customPagePath, loadCustomPage, pageElement } from './page.ts';

const FIRST = '冬日主会场';
const AUTOPLAY_MS = 3_000;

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

/** 推进假时钟，再让两帧真实渲染走完（滚动位置在帧里更新）。 */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => realSetTimeout(resolve, 0)));
  });
}

function firstBanner(): Element | undefined {
  const roles = ['button', 'link'] as const;
  return roles.flatMap((role) => page.getByRole(role, { name: FIRST }).elements())[0];
}

it('[AC-F1-18b#60] 三张 banner、autoplay_ms 为 3000：时钟推进 1 分钟，第一张仍在原位', async () => {
  const Component = await loadCustomPage();
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(Date.parse(NOW));
  const http = fakeServer(
    pageData([
      banner('top', [bannerItem(FIRST), bannerItem('夜场'), bannerItem('早场')], {
        props: { height_ratio: 0.4, autoplay_ms: AUTOPLAY_MS },
      }),
    ]),
  );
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

  for (let i = 0; i < 300 && firstBanner() === undefined; i += 1) await advance(1);
  expect(firstBanner(), '第一张 banner 已显示').toBeDefined();
  await advance(1);
  const left = firstBanner()?.getBoundingClientRect().left;
  expect(left).toBeTypeOf('number');

  // 每个轮播间隔都看一次：只比首尾的话，正好转完整圈的轮播会漏掉。
  for (let elapsed = 0; elapsed < 60_000; elapsed += AUTOPLAY_MS) {
    await advance(AUTOPLAY_MS);
    expect(firstBanner()?.getBoundingClientRect().left, `推进 ${elapsed} 毫秒后`).toBe(left);
  }
}, 30_000);
