// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  LIST,
  PRIMARY,
  READY,
  TARGET,
  createServer,
  failure,
  item,
  ok,
  payload,
  rows,
} from '../admin-app-versions/fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  change,
  click,
  editor,
  expectDefaultStore,
  field,
  fill,
  listedVersion,
  loaded,
  mainElement,
  mount,
  row,
  save,
  settled,
  storeName,
} from '../admin-app-versions/helpers.ts';
import {
  agc,
  android,
  appstore,
  channels,
  harmony,
  huawei,
  ios,
  official,
  platform,
} from './choices.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const add = /^新\s*增$/;
const empty = /暂无|没有.*版本|无数据/;

function entries() {
  return within(mainElement()).queryAllByRole('button', { name: add });
}

// 只在标记所在区域找入口，不能一路扩大到同时包含标题和列表内容的容器。
function nearby(marker: HTMLElement, other: HTMLElement): HTMLElement {
  let area = marker;
  while (area.parentElement && !area.parentElement.contains(other)) area = area.parentElement;
  return button(area, add);
}

async function titleEntry() {
  await loaded();
  expect(entries()).toHaveLength(1);
  const title = within(mainElement()).getByRole('heading', { name: /版本管理/ });
  return nearby(title, row());
}

async function emptyEntries() {
  await waitFor(() => expect(mainElement().textContent).toMatch(empty));
  expect(entries()).toHaveLength(2);
  const scope = within(mainElement());
  const title = scope.getByRole('heading', { name: /版本管理/ });
  const message = scope.getByText(empty);
  return { title: nearby(title, message), empty: nearby(message, title) };
}

async function open(trigger: HTMLElement) {
  trigger.focus();
  await click(trigger);
  return screen.findByRole('dialog');
}

function next(dialog: HTMLElement, enabled: boolean) {
  const action = button(dialog, /^下\s*一\s*步$/);
  expect(action.matches(':disabled, [aria-disabled="true"]')).toBe(!enabled);
  return action;
}

// 真实外壳根据子页路径生成面包屑，编辑页再按路径中的端和渠道读取单行。
function expectEditor(platformName: string, channelName: string) {
  expect(screen.getByRole('banner').textContent).toContain('编辑版本');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(editor()).getByLabelText<HTMLInputElement>('端').value).toBe(platformName);
  expect(field('channel', editor()).value).toBe(channelName);
}

it(
  '[AC-F1-10ha#1] 空表标题和空态均可新增，从空态选鸿蒙自动选 AGC，首次保存后列表出现新行',
  async () => {
    const server = createServer([]);
    const path = `${LIST}/harmony/agc`;
    const first = item({
      platform: 'harmony',
      channel: 'agc',
      latest_version: '1.2.0',
      min_supported_version: null,
      recommended_version: '1.1.0',
      update_title: '首次登记',
      update_notes: '首次更新说明',
      store_url: 'https://stores.example.test/first',
      default_store: PRIMARY,
      store_listings: [{ store: PRIMARY, listed_version: '1.2.0' }],
      row_version: 0,
    });
    // 空表的 GET 由共享夹具返回 30701。夹具新增时默认写成 android/official，
    // 这里只为这一次鸿蒙 PUT 指定响应和随后列表能读到的行。
    server.once('PUT', path, () => {
      server.state.push(first);
      return ok(first);
    });
    await mount(server, { defaultRoute: true });
    const dialog = await open((await emptyEntries()).empty);
    await platform(dialog, harmony);
    await channels(dialog, [agc]);
    expect(server.requests('GET', path)).toHaveLength(0);
    await click(next(dialog, true));
    await waitFor(() => expect(mainElement().textContent).toMatch(/新建/));
    expect(server.requests('GET', path)).toHaveLength(1);
    expectEditor(harmony, agc);
    await change('latest_version', first.latest_version);
    await change('recommended_version', first.recommended_version!);
    await change('update_title', first.update_title);
    await change('update_notes', first.update_notes);
    await change('store_url', first.store_url);
    if (within(editor()).queryAllByLabelText(storeName).length === 0)
      await click(button(editor(), /新增商店|添加商店/));
    await fill(within(editor()).getAllByLabelText(storeName)[0]!, PRIMARY);
    await fill(within(editor()).getAllByLabelText(listedVersion)[0]!, first.latest_version);
    await change('default_store', PRIMARY);
    expect(server.requests('PUT')).toHaveLength(0);
    await save();
    await loaded(first.latest_version);
    await settled(server);
    expect(server.requests('PUT')).toHaveLength(1);
    expect(server.requests('PUT')[0]).toMatchObject({
      path,
      body: payload(first, { expected_row_version: null }),
    });
    const created = row(first.latest_version);
    expect(created.textContent).toContain(harmony);
    expect(created.textContent).toContain(agc);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10ha#2] 有行时从标题新增，只给三端，Android 需选渠道，切换端重新确定渠道',
  async () => {
    const server = createServer();
    await mount(server, { defaultRoute: true });
    const entry = await titleEntry();
    const before = [...server.log];
    const dialog = await open(entry);
    next(dialog, false);
    await platform(dialog, android);
    next(dialog, false);
    await channels(dialog, [official, huawei], huawei);
    next(dialog, true);
    await platform(dialog, ios, android);
    await channels(dialog, [appstore]);
    next(dialog, true);
    await platform(dialog, android, ios);
    await channels(dialog, [official, huawei]);
    next(dialog, false);
    expect(server.log).toEqual(before);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10ha#3] 选已有的 Android 通用包，打开原行全部字段且没有保存请求',
  async () => {
    // 邻行的文案、商店等不能冒充所选行的数据。
    const original = item({
      min_supported_version: '1.0.0',
      recommended_version: '3.8.1',
      update_title: '通用包更新',
      update_notes: '通用包说明\n保留第二行',
      store_url: 'https://stores.example.test/official',
      default_store: READY,
      store_listings: [
        { store: READY, listed_version: '4.12.3' },
        { store: PRIMARY, listed_version: '4.0.0' },
      ],
    });
    const server = createServer([...rows().filter((r) => r.channel === 'huawei'), original]);
    await mount(server, { defaultRoute: true });
    const dialog = await open(await titleEntry());
    await platform(dialog, android);
    await channels(dialog, [official, huawei], official);
    expect(server.requests('GET', TARGET)).toHaveLength(0);
    await click(next(dialog, true));
    await waitFor(() => expect(field('latest_version').value).toBe(original.latest_version));
    expectEditor(android, official);
    expect(field('min_supported_version').value).toBe(original.min_supported_version);
    expect(field('recommended_version').value).toBe(original.recommended_version);
    expect(field('update_title').value).toBe(original.update_title);
    expect(field('update_notes').value).toBe(original.update_notes);
    expect(field('store_url').value).toBe(original.store_url);
    expectDefaultStore(original.default_store);
    const scope = within(editor());
    const names = scope.getAllByLabelText<HTMLInputElement>(storeName);
    const versions = scope.getAllByLabelText<HTMLInputElement>(listedVersion);
    expect(names.map((input) => input.value)).toEqual(original.store_listings.map((s) => s.store));
    expect(versions.map((input) => input.value)).toEqual(
      original.store_listings.map((s) => s.listed_version),
    );
    await settled(server);
    expect(server.requests('GET', TARGET)).toHaveLength(1);
    expect(server.requests('PUT')).toHaveLength(0);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10ha#4] 列表加载时没有新增，收到成功响应才出现',
  async () => {
    const server = createServer();
    const release = server.hold('GET', LIST);
    try {
      await mount(server, { defaultRoute: true });
      await waitFor(() => expect(server.requests('GET', LIST)).toHaveLength(1));
      expect(entries()).toHaveLength(0);
    } finally {
      release();
    }
    await loaded();
    expect(entries()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10ha#4] 读取失败时没有新增，重试成功后出现',
  async () => {
    const server = createServer();
    server.once('GET', LIST, () => Promise.reject(new Error('offline')));
    await mount(server, { defaultRoute: true });
    await waitFor(() => expect(mainElement().textContent).toMatch(/失败|网络/));
    expect(entries()).toHaveLength(0);
    await click(button(mainElement(), /重试|重新加载/));
    await loaded();
    expect(entries()).toHaveLength(1);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10ha#4] 读取成功有新增，重新挂载收到 10403 时没有新增',
  async () => {
    const server = createServer();
    await mount(server, { defaultRoute: true });
    await loaded();
    expect(entries()).toHaveLength(1);
    cleanup();
    server.once('GET', LIST, () =>
      failure(10403, { reason: 'admin_permission_denied' }, '没有操作权限'),
    );
    await mount(server, { defaultRoute: true });
    await waitFor(() => expect(mainElement().textContent).toMatch(/无权限|没有.*权限|权限不足/));
    expect(entries()).toHaveLength(0);
  },
  FLOW_TIMEOUT,
);

async function expectClosed(trigger: HTMLElement) {
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
}

it(
  '[AC-F1-10ha#5] 说明已有行会打开原信息，打开、选择、取消与 Esc 均无请求，焦点回到各自入口',
  async () => {
    const server = createServer([]);
    const { directFetch } = await mount(server, { defaultRoute: true });
    const triggers = await emptyEntries();
    const before = [...server.log];
    const dialog = await open(triggers.empty);
    expect(dialog.textContent).toContain('已有的端与渠道会打开原来的版本信息');
    await platform(dialog, android);
    await channels(dialog, [official, huawei], huawei);
    // fireEvent.click 不会自动移动焦点，先让焦点离开入口再验证恢复。
    const cancel = button(dialog, /^取\s*消$/);
    cancel.focus();
    await click(cancel);
    await expectClosed(triggers.empty);
    expect(server.log).toEqual(before);
    const reopened = await open(triggers.title);
    const inside = button(reopened, /^取\s*消$/);
    inside.focus();
    await act(async () => {
      fireEvent.keyDown(inside, { key: 'Escape', code: 'Escape', keyCode: 27 });
    });
    await expectClosed(triggers.title);
    expect(server.log).toEqual(before);
    expect(directFetch).not.toHaveBeenCalled();
  },
  FLOW_TIMEOUT,
);
