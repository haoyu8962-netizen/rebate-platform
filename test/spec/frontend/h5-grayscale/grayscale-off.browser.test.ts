/// <reference types="@vitest/browser-playwright" />
// F1-01z, when the page stays plain: any value other than the boolean true, a failed, missing or
// unanswered read, a shell opened again with another value, a result that arrives after the shell is
// closed, and the landing entry. Main never turns gray, so all of these already hold there; each
// test therefore starts (or, for false → true, ends) with the same page turning gray for true.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLandingShell } from '../../../../apps/h5/src/entries/landing/shell.ts';
import {
  cleanUp,
  configBridge,
  expectContent,
  expectGray,
  expectHolds,
  expectPlain,
  expectPlainPage,
  expectRead,
  frames,
  grayscale,
  grayThenClosed,
  openShell,
  PLAIN,
  render,
  rootFilter,
  values,
  type Reply,
} from './grayscale-kit.ts';

let originalUrl: string;

beforeEach(() => {
  originalUrl = window.location.href;
});

afterEach(async () => {
  try {
    await cleanUp();
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

const NOT_TRUE: [string, Reply][] = [
  ['值为 false', grayscale(false)],
  ['值为字符串 "true"', grayscale('true')],
  ['值为数字 1', grayscale(1)],
  ['值为 null', grayscale(null)],
  ['flags 里没有 ui.grayscale', values({ features: { flags: {} } })],
  ['features 里没有 flags', values({ features: {} })],
  ['flags 是字符串', values({ features: { flags: 'ui.grayscale' } })],
  ['flags 是 null', values({ features: { flags: null } })],
  ['values 里没有 features', values({ invite: {} })],
  ['values 是空对象', values({})],
  ['app.getConfig 返回 90500', { code: 90500 }],
];

it.each(NOT_TRUE)(
  '[AC-F1-01z#6] 值为 true 时变灰；%s 时不变灰，页面内容正常、没有未处理的错误',
  async (_name, reply) => {
    const bridge = await grayThenClosed();
    bridge.answer = reply;
    const before = bridge.calls();
    const shown = openShell('/rules');
    await expectRead(bridge, before);
    await expectPlainPage(shown);
  },
  45_000,
);

it('[AC-F1-01z#7] 值为 true 时变灰；桥没有声明 app.getConfig 时不变灰，也不调用它', async () => {
  await grayThenClosed();
  const bridge = configBridge(grayscale(true), ['ui.setNavBar']);
  const shown = openShell('/rules');
  await expectPlainPage(shown);
  expect(bridge.calls(), 'app.getConfig 次数').toBe(0);
}, 45_000);

it('[AC-F1-01z#8] 值为 true 时变灰；没有桥（App 外打开）时不变灰，页面内容正常', async () => {
  await grayThenClosed();
  vi.unstubAllGlobals();
  expect(Reflect.get(globalThis, '__REBATE_BRIDGE__'), '桥已移除').toBeUndefined();
  const shown = openShell('/rules');
  await expectPlainPage(shown);
}, 45_000);

it('[AC-F1-01z#9] 值为 true 时变灰；app.getConfig 一直不返回时页面内容照常出现，不变灰', async () => {
  const bridge = await grayThenClosed();
  bridge.answer = new Promise<Reply>(() => {});
  const before = bridge.calls();
  const shown = openShell('/rules');
  await expectRead(bridge, before);
  await expectPlainPage(shown);
}, 45_000);

it('[AC-F1-01z#10] 第一次打开为 true 变灰，关闭后没有滤镜；值改成 false 再打开，不变灰', async () => {
  const bridge = configBridge(grayscale(true));
  const first = openShell('/rules');
  await expectGray();
  await expectContent(first);
  first.unmount();
  await expectPlain();

  bridge.answer = grayscale(false);
  const before = bridge.calls();
  const second = openShell('/rules');
  await expectRead(bridge, before);
  await expectPlainPage(second);
}, 45_000);

it('[AC-F1-01z#11] 第一次打开为 false 不变灰；值改成 true 再打开，变灰', async () => {
  const bridge = configBridge(grayscale(false));
  const first = openShell('/rules');
  await expectPlainPage(first);
  first.unmount();

  bridge.answer = grayscale(true);
  const second = openShell('/rules');
  await expectGray();
  await expectContent(second);
}, 45_000);

it('[AC-F1-01z#12] 值为 true 时变灰；读取还没返回就关闭外壳，之后才返回 true，没有滤镜', async () => {
  const bridge = await grayThenClosed();
  const late = Promise.withResolvers<Reply>();
  bridge.answer = late.promise;
  const before = bridge.calls();
  const shown = openShell('/rules');
  await expectRead(bridge, before);
  await expectContent(shown);
  shown.unmount();

  late.resolve(grayscale(true));
  await frames(2);
  expect(rootFilter(), '迟到的结果返回两帧后').toBe(PLAIN);
  await expectHolds(PLAIN);
}, 45_000);

it('[AC-F1-01z#13] App 页值为 true 时变灰；同样的桥下渲染分享中间页，不变灰，也不读 app.getConfig', async () => {
  await grayThenClosed();
  const bridge = configBridge(grayscale(true));
  const landing = render(createLandingShell());
  await expectPlainPage(landing);
  expect(bridge.calls(), '分享中间页的 app.getConfig 次数').toBe(0);
}, 45_000);
