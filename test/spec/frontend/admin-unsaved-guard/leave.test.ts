// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { BASE_URL, EDITED, HOME, VERSIONS, createServer } from '../admin-home-config/fixtures.ts';
import {
  button,
  click,
  editor,
  enabled,
  input,
  loaded,
  mainElement,
  message,
  settled,
} from '../admin-home-config/helpers.ts';
import { createServer as versionServer, item } from '../admin-app-versions/fixtures.ts';
import { change, field } from '../admin-app-versions/helpers.ts';
import {
  createServer as searchServer,
  ORDER,
  USER,
  ORDER_NUMBER,
} from '../admin-search/search-fixtures.ts';
import { options, submit } from '../admin-search/search-helpers.ts';
import { panelOf, selectTab } from '../admin-payouts-readonly/helpers.ts';
import {
  LABEL,
  TAB,
  SAMPLE,
  fenOfShown,
  serverFor,
} from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  disabled,
  fill,
  input as payoutInput,
  itemReads,
  settled as payoutSettled,
} from '../admin-withdrawal-auto-payout-settings/helpers.ts';

const FLOW_TIMEOUT = 90_000;
const sessions: AdminAuthProvider[] = [];

function unmount(): void {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
}
afterEach(unmount);

// The real browser router and default route components run over HTTP fixtures only.
async function mount(path: string, pageFetch: typeof globalThis.fetch) {
  installMediaQuery();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
  const auth = harness().create();
  sessions.push(auth);
  await signIn(auth);
  const search = searchServer({ items: [ORDER, USER], truncated: false });
  const reads: string[] = [];
  const fetch: typeof globalThis.fetch = (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const method = init?.method ?? (request instanceof Request ? request.method : 'GET');
    if (method === 'GET') reads.push(url.pathname + url.search);
    if (
      url.pathname === '/admin/v1/dashboard' ||
      url.pathname === '/admin/v1/search' ||
      url.pathname.startsWith('/admin/v1/users')
    ) {
      return search.fetch(request, init);
    }
    return pageFetch(request, init);
  };
  window.history.replaceState(null, '', path);
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        authProvider: auth,
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        account: { username: 'example-admin', displayName: 'example-admin' },
        environment: 'test',
        onLogout: vi.fn(),
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch,
          getToken: () => 'example-admin-token',
          onError: vi.fn(),
        }),
      }),
    );
  });
  return { reads, search };
}

function menu(name: string): HTMLElement {
  return within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', {
    name,
    exact: true,
  });
}

function address(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

async function confirmation(leave: () => Promise<void>): Promise<HTMLElement> {
  const before = screen.queryAllByRole('dialog');
  await leave();
  await waitFor(() =>
    expect(screen.queryAllByRole('dialog'), '离开前新增一个确认框').toHaveLength(before.length + 1),
  );
  const added = screen.getAllByRole('dialog').filter((dialog) => !before.includes(dialog));
  expect(added).toHaveLength(1);
  const dialog = added[0]!;
  expect(dialog.textContent).toContain('未保存');
  expect(
    within(dialog).queryByRole('button', { name: /^(继续编辑|留在此页|留下|取消)/ }),
  ).not.toBeNull();
  expect(
    within(dialog).queryByRole('button', { name: /^(放弃修改|离开|确定离开)/ }),
  ).not.toBeNull();
  return dialog;
}

async function stay(dialog: HTMLElement): Promise<void> {
  await click(within(dialog).getByRole('button', { name: /^(继续编辑|留在此页|留下|取消)/ }));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]));
}

async function depart(dialog: HTMLElement): Promise<void> {
  await click(within(dialog).getByRole('button', { name: /^(放弃修改|离开|确定离开)/ }));
  await waitFor(() => expect(address()).toBe('/dashboard'));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]));
}

async function mountHome() {
  const server = createServer();
  const shell = await mount('/pages', server.fetch);
  await loaded();
  await settled(server);
  expect(enabled(button(mainElement(), /保存草稿/))).toBe(true);
  expect(editor().readOnly).toBe(false);
  expect(address()).toBe('/pages');
  return { server, ...shell };
}

async function editHome(): Promise<void> {
  expect(editor().value).not.toBe(EDITED);
  await input(editor(), EDITED);
  expect(editor().value).toBe(EDITED);
}

function beforeUnloadPrevented(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it(
  '[AC-F1-08cv-LEAVE#1] 首页配置改动后侧栏离开先确认，留下保留修改且不重读，离开才跳转',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server, reads } = await mountHome();
    await editHome();
    const count = reads.length;
    const leave = () => click(menu('工作台'));
    const first = await confirmation(leave);
    expect(address()).toBe('/pages');
    expect(editor().value).toBe(EDITED);
    await stay(first);
    await settled(server);
    expect(address()).toBe('/pages');
    expect(editor().value).toBe(EDITED);
    expect(reads).toHaveLength(count);
    await depart(await confirmation(leave));
    expect(within(mainElement()).queryByRole('textbox', { name: /JSON/i })).toBeNull();
    expect(server.requests('POST')).toEqual([]);
  },
);

it(
  '[AC-F1-08cv-LEAVE#2] 未保存时点击当前首页配置菜单也要确认，留下不重挂载',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server, reads } = await mountHome();
    await editHome();
    const count = reads.length;
    await stay(await confirmation(() => click(menu('首页配置'))));
    await settled(server);
    expect(address()).toBe('/pages');
    expect(editor().value).toBe(EDITED);
    expect(reads).toHaveLength(count);
  },
);

it(
  '[AC-F1-08cv-LEAVE#3] 未保存时顶栏搜索打开用户先确认，留下保留编辑',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { search, reads } = await mountHome();
    await editHome();
    await submit(ORDER_NUMBER);
    const hits = await options();
    expect(search.log).toHaveLength(1);
    const user = hits.find((hit) => hit.textContent?.includes(USER.summary));
    expect(user).toBeDefined();
    const count = reads.length;
    const dialog = await confirmation(() => click(user!));
    expect(address()).toBe('/pages');
    await stay(dialog);
    expect(address()).toBe('/pages');
    expect(editor().value).toBe(EDITED);
    expect(reads).toHaveLength(count);
  },
);

it(
  '[AC-F1-08cv-LEAVE#4] 版本编辑未保存时侧栏离开先确认，留下保留版本号，离开才跳转',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const path = '/app-versions/android/official';
    const server = versionServer();
    const { reads } = await mount(path, server.fetch);
    await waitFor(() => expect(field('latest_version').value).toBe(item().latest_version));
    expect(field('latest_version').disabled).toBe(false);
    expect(field('latest_version').readOnly).toBe(false);
    await change('latest_version', '99.88.77');
    expect(field('latest_version').value).toBe('99.88.77');
    const count = reads.length;
    const leave = () => click(menu('工作台'));
    await stay(await confirmation(leave));
    expect(address()).toBe(path);
    expect(field('latest_version').value).toBe('99.88.77');
    expect(reads).toHaveLength(count);
    await depart(await confirmation(leave));
    expect(within(mainElement()).queryByLabelText(/最新版本/)).toBeNull();
    expect(server.requests('PUT')).toEqual([]);
  },
);

async function mountPayout() {
  const server = serverFor();
  const { reads } = await mount('/withdrawals', server.fetch);
  const panel = await panelOf(await selectTab(mainElement(), TAB.auto));
  await waitFor(() => expect(itemReads(server).length).toBeGreaterThan(0));
  await payoutSettled(server);
  await waitFor(() =>
    expect(fenOfShown(payoutInput(panel, LABEL.maxAmount).value)).toBe(SAMPLE.maxAmount),
  );
  expect(disabled(payoutInput(panel, LABEL.maxAmount))).toBe(false);
  return { panel, reads, server };
}

it(
  '[AC-F1-08cv-LEAVE#5] 自动到账设置未保存时拦侧栏离开及刷新，留下保留金额',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { panel, reads, server } = await mountPayout();
    await fill(payoutInput(panel, LABEL.maxAmount), '300.01');
    expect(fenOfShown(payoutInput(panel, LABEL.maxAmount).value)).toBe(30001);
    const originalAddress = address();
    const count = reads.length;
    await stay(await confirmation(() => click(menu('工作台'))));
    await payoutSettled(server);
    expect(address()).toBe(originalAddress);
    const tab = within(mainElement()).getByRole('tab', { name: TAB.auto });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    const current = await panelOf(tab);
    expect(fenOfShown(payoutInput(current, LABEL.maxAmount).value)).toBe(30001);
    expect(reads).toHaveLength(count);
    expect(beforeUnloadPrevented()).toBe(true);
  },
);

it(
  '[AC-F1-08cv-LEAVE#6] 无修改或草稿保存成功照旧直接跳转，保留侧栏链接与无修改时的刷新行为',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = await mountHome();
    await editHome();
    await stay(await confirmation(() => click(menu('工作台'))));
    const before = server.requests('GET', HOME).length;
    await click(button(mainElement(), /保存草稿/));
    await message(/草稿\s*v9|v9\s*草稿/);
    await waitFor(() => expect(server.requests('GET', HOME).length).toBeGreaterThan(before));
    await settled(server);
    expect(server.requests('POST', VERSIONS)).toHaveLength(1);
    expect(beforeUnloadPrevented()).toBe(false);
    for (const [name, href] of [
      ['工作台', '/dashboard'],
      ['首页配置', '/pages'],
      ['版本管理', '/app-versions'],
    ] as const) {
      const link = menu(name);
      expect(link).toBeInstanceOf(HTMLAnchorElement);
      expect(link.getAttribute('href')).toBe(href);
    }
    await click(menu('工作台'));
    await waitFor(() => expect(address()).toBe('/dashboard'));
    expect(screen.queryAllByRole('dialog')).toEqual([]);
    unmount();

    await mountHome();
    expect(beforeUnloadPrevented()).toBe(false);
    await click(menu('工作台'));
    await waitFor(() => expect(address()).toBe('/dashboard'));
    expect(screen.queryAllByRole('dialog')).toEqual([]);
    unmount();

    await mountPayout();
    expect(beforeUnloadPrevented()).toBe(false);
  },
);
