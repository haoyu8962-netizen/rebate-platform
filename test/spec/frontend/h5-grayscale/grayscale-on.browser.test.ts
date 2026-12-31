/// <reference types="@vitest/browser-playwright" />
// F1-01z with features.flags["ui.grayscale"] = true, in a real Chromium: every contract h5 route is
// gray, overlays outside the shell's container included; overlays keep their place; the state
// outlives route changes and auth.changed.
import { createElement } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { Sheet } from '../../../../apps/h5/src/components/base/index.ts';
import { contractH5Paths, navigate } from '../h5-nav/nav-kit.ts';
import {
  cleanUp,
  configBridge,
  expectContent,
  expectGray,
  expectHolds,
  expectPlain,
  frames,
  GRAY,
  grayscale,
  openShell,
  render,
  WAIT,
} from './grayscale-kit.ts';

let originalUrl: string;
let originalViewport: { width: number; height: number };

beforeEach(async () => {
  originalUrl = window.location.href;
  originalViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
});

afterEach(async () => {
  try {
    await cleanUp();
  } finally {
    window.history.replaceState(null, '', originalUrl);
    await page.viewport(originalViewport.width, originalViewport.height);
  }
});

it.each(contractH5Paths())(
  '[AC-F1-01z#1] 开关为 true：打开契约 h5 路由 %s，整页变灰且页面内容正常',
  async (path) => {
    configBridge(grayscale(true));
    const shown = openShell(path);
    await expectGray();
    await expectContent(shown);
    await expectHolds(GRAY);
  },
  45_000,
);

type Pixel = readonly [red: number, green: number, blue: number];

/** A pure red block pinned to the top of the viewport, above everything else. */
function redBlock(parent: HTMLElement, name: string, left: number): HTMLElement {
  const block = document.createElement('div');
  block.dataset.testid = name;
  block.style.cssText = `position: fixed; top: 0; left: ${left}px; width: 40px; height: 40px; z-index: 2147483647; background: rgb(255, 0, 0);`;
  parent.append(block);
  return block;
}

/** The composited pixel in the middle of the element, read back from a browser screenshot. */
async function paintedPixel(element: HTMLElement): Promise<Pixel> {
  const path = await page.screenshot({ element });
  const base64 = await commands.readFile(path, 'base64');
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  expect(context, 'canvas 2D context').not.toBeNull();
  context!.drawImage(image, 0, 0);
  const x = Math.floor(canvas.width / 2);
  const y = Math.floor(canvas.height / 2);
  const [red, green, blue] = context!.getImageData(x, y, 1, 1).data;
  return [red!, green!, blue!];
}

function spread(pixel: Pixel): number {
  return Math.max(...pixel) - Math.min(...pixel);
}

it('[AC-F1-01z#2] 开关为 true：外壳容器内与容器外（弹层所在的 body 下）的纯红色块，截图里都是灰色；关闭外壳后恢复红色', async () => {
  configBridge(grayscale(true));
  const shown = openShell('/rules');
  await expectGray();
  await expectContent(shown);
  const inside = redBlock(shown.container, 'red-inside', 0);
  const outside = redBlock(document.body, 'red-outside', 80);
  for (const block of [inside, outside]) {
    const pixel = await paintedPixel(block);
    const label = `${block.dataset.testid}: rgb(${pixel.join(', ')})`;
    expect(spread(pixel), label).toBeLessThanOrEqual(2);
  }

  // The same measurement sees red without the filter, so the two results above are the filter's.
  shown.unmount();
  await expectPlain();
  const plainPixel = await paintedPixel(outside);
  expect(spread(plainPixel), `关闭后色块 rgb(${plainPixel.join(', ')})`).toBeGreaterThan(200);
}, 45_000);

/** Frames without movement or a running animation after which the overlay counts as in place. */
const STILL_FRAMES = 10;

/** Marks the probe data-still="true" once none of the elements moves or animates any more. */
function watchStill(elements: readonly HTMLElement[]): HTMLElement {
  const probe = document.createElement('span');
  document.body.append(probe);
  let previous = '';
  let still = 0;
  const tick = (): void => {
    if (!probe.isConnected) return;
    const boxes = JSON.stringify(elements.map((element) => element.getBoundingClientRect()));
    const animating = elements.some((element) => element.getAnimations().length > 0);
    still = boxes === previous && !animating ? still + 1 : 0;
    previous = boxes;
    if (still >= STILL_FRAMES) probe.dataset.still = 'true';
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return probe;
}

it('[AC-F1-01z#3] 开关为 true：长页面滚动后打开 Sheet，面板贴住视口底边、遮罩铺满视口，整页仍是灰的', async () => {
  configBridge(grayscale(true));
  const shown = openShell('/rules');
  await expectGray();
  await expectContent(shown);
  const filler = document.createElement('div');
  filler.style.height = '3000px';
  shown.container.append(filler);
  window.scrollTo(0, 600);
  await frames(2);
  expect(window.scrollY, '页面已滚动').toBeGreaterThan(0);

  const title = '选择方式';
  render(
    createElement(
      Sheet,
      { open: true, title, closeLabel: '关闭面板', onClose: () => {} },
      createElement('p', null, '这里是调用方传入的正文。'),
    ),
  );
  const dialog = page.getByRole('dialog', { name: title });
  await expect.element(dialog, WAIT).toBeInTheDocument();
  const panel = dialog.element() as HTMLElement;
  const backdrop = document.querySelector<HTMLElement>('[data-slot="modal-backdrop"]');
  expect(backdrop, 'modal-backdrop').not.toBeNull();
  const still = watchStill([panel, backdrop!]);
  await expect.element(still, WAIT).toHaveAttribute('data-still', 'true');

  expect(window.scrollY, '打开弹层后页面仍在滚动位置').toBeGreaterThan(0);
  const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight };
  const panelBox = panel.getBoundingClientRect();
  expect(panelBox.height, '面板高度').toBeGreaterThan(0);
  expect(Math.abs(panelBox.bottom - viewport.height), '面板底边').toBeLessThanOrEqual(1);
  const cover = backdrop!.getBoundingClientRect();
  expect(Math.abs(cover.left), '遮罩左边').toBeLessThanOrEqual(1);
  expect(Math.abs(cover.top), '遮罩上边').toBeLessThanOrEqual(1);
  expect(Math.abs(cover.right - viewport.width), '遮罩右边').toBeLessThanOrEqual(1);
  expect(Math.abs(cover.bottom - viewport.height), '遮罩下边').toBeLessThanOrEqual(1);
  await expectGray();
}, 45_000);

it('[AC-F1-01z#4] 开关为 true：从 /rules 换到 /help 仍是灰的，换路由不再调 app.getConfig', async () => {
  const bridge = configBridge(grayscale(true));
  const shown = openShell('/rules');
  await expectGray();
  await expectContent(shown);
  const rulesText = shown.container.textContent ?? '';
  const before = bridge.calls();
  expect(before, '打开外壳时读过配置').toBeGreaterThan(0);

  navigate('/help');
  // The old page stays until the new one is ready, so its text going away means /help is shown.
  await expect.element(shown.container, WAIT).not.toHaveTextContent(rulesText);
  await expectContent(shown);
  await expectHolds(GRAY);
  expect(window.location.pathname).toBe('/help');
  expect(bridge.calls(), '换路由后的 app.getConfig 次数').toBe(before);
}, 45_000);

// /rules needs no login and is remounted on logout; /ledger needs one and is taken down until the
// next login. The switch belongs to the shell, so both stay gray.
it.each(['/rules', '/ledger'])(
  '[AC-F1-01z#5] 开关为 true：在 %s 收到 auth.changed（先退出、再登录），仍是灰的',
  async (path) => {
    const bridge = configBridge(grayscale(true));
    const shown = openShell(path);
    await expectGray();
    await expectContent(shown);

    bridge.emit({ event: 'auth.changed', data: { logged_in: false } });
    await frames(2);
    await expectHolds(GRAY);

    bridge.emit({ event: 'auth.changed', data: { logged_in: true } });
    await frames(2);
    await expectContent(shown);
    await expectHolds(GRAY);
  },
  45_000,
);
