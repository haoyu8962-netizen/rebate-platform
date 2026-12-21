// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import {
  BASE_URL,
  EDITED,
  HOME,
  createServer,
  config,
  version,
} from '../admin-home-config/fixtures.ts';
import {
  button,
  click,
  editor,
  enabled,
  input,
  loaded,
  mainElement,
  history,
  modal,
  versionRow,
  mount as mountHistory,
  settled,
} from '../admin-home-config/helpers.ts';
import { createServer as versionServer, item } from '../admin-app-versions/fixtures.ts';
import { field } from '../admin-app-versions/helpers.ts';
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
  NOTICE,
  TAB,
  SAMPLE,
  fenOfShown,
  serverFor,
} from '../admin-withdrawal-auto-payout-settings/fixtures.ts';
import {
  disabled,
  typeInto,
  save,
  saveRefused,
  markedInvalid,
  shows,
  input as payoutInput,
  itemReads,
  settled as payoutSettled,
} from '../admin-withdrawal-auto-payout-settings/helpers.ts';

import * as sms from '../admin-messages/helpers.ts';
import { createServer as smsServer } from '../admin-messages/fixtures.ts';
import * as icons from '../admin-platform-icons/helpers.ts';
import * as upload from '../admin-platform-icons-upload/helpers.ts';
import * as switches from '../admin-kill-switches/helpers.ts';

const FLOW_TIMEOUT = 90_000;
const sessions: AdminAuthProvider[] = [];

function unmount(): void {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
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

async function discard(dialog: HTMLElement): Promise<void> {
  await click(within(dialog).getByRole('button', { name: /^(放弃修改|离开|确定离开)/ }));
}

it(
  '[AC-F1-08cza-UNSAVED#1] 顶栏搜索确认放弃后进入命中用户详情并携带路由状态',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { search } = await mountHome();
    await editHome();
    await submit(ORDER_NUMBER);
    const hits = await options();
    expect(search.log).toHaveLength(1);
    const user = hits.find((hit) => hit.textContent?.includes(USER.summary));
    expect(user).toBeDefined();
    await discard(await confirmation(() => click(user!)));
    await waitFor(() => expect(mainElement().textContent).toContain('K7QX2M'));
    expect(mainElement().textContent).toContain(USER.id);
    expect(mainElement().textContent).toContain('基本信息');
    expect(address()).toBe('/users');
    expect(window.history.state).toHaveProperty('usr.searchUser', USER.id);
  },
);

it(
  '[AC-F1-08cza-UNSAVED#1] 当前菜单确认放弃后回到未修改的编辑器',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = await mountHome();
    const original = editor().value;
    await editHome();
    const before = server.requests('GET', HOME).length;
    await discard(await confirmation(() => click(menu('首页配置'))));
    await waitFor(() => expect(server.requests('GET', HOME).length).toBeGreaterThan(before));
    await waitFor(() => expect(editor().value).toBe(original));
    expect(address()).toBe('/pages');
  },
);

it(
  '[AC-F1-08cza-UNSAVED#2] 不合法金额保存被拦后离开仍先询问',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { panel, server } = await mountPayout();
    await typeInto(panel, LABEL.maxAmount, '1.234');
    await saveRefused(server, panel);
    expect(markedInvalid(panel, LABEL.maxAmount)).toBe(true);
    await confirmation(() => click(menu('工作台')));
    expect(window.location.pathname).toBe('/withdrawals');
  },
);

it(
  '[AC-F1-08cza-UNSAVED#3] 自动到账设置保存成功后直接离开',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { panel, server } = await mountPayout();
    await typeInto(panel, LABEL.maxAmount, '300');
    await save(server, panel);
    await shows(panel, NOTICE.saved);
    await payoutSettled(server);
    await click(menu('工作台'));
    await waitFor(() => expect(address()).toBe('/dashboard'));
    expect(screen.queryAllByRole('dialog')).toEqual([]);
  },
);

it('[AC-F1-08cza-UNSAVED#3] 未修改版本编辑器直接离开', { timeout: FLOW_TIMEOUT }, async () => {
  const server = versionServer();
  await mount('/app-versions/android/official', server.fetch);
  await waitFor(() => expect(field('latest_version').value).toBe(item().latest_version));
  await click(menu('工作台'));
  await waitFor(() => expect(address()).toBe('/dashboard'));
  expect(screen.queryAllByRole('dialog')).toEqual([]);
});

async function escape(target: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(target, { key: 'Escape', code: 'Escape', keyCode: 27 });
  });
}

it('[AC-F1-08cza-UNSAVED#4] 短信正文改回原文后Esc可关闭', { timeout: FLOW_TIMEOUT }, async () => {
  await sms.mount(smsServer());
  const drawer = await sms.openDrawer('WD_SUCCESS');
  const field = sms.textbox(drawer, sms.LABEL.preview);
  const original = field.value;
  await sms.fill(field, '测试修改');
  await sms.fill(field, original);
  expect(field.value).toBe(original);
  await escape(field);
  await waitFor(() => expect(sms.openDialogs()).not.toContain(drawer));
});

it('[AC-F1-08cza-UNSAVED#4] 图标只改日期也拦Esc', { timeout: FLOW_TIMEOUT }, async () => {
  installMediaQuery();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-12T10:30:00+08:00'));
  upload.mountUpload();
  await icons.listTable();
  const drawer = await icons.openHistory('wecom', '企业微信');
  const cards = await icons.cardsShown(drawer, '企业微信', [1]);
  await icons.click(icons.button(cards.get(1)!, '修改来源 企业微信 版本 1'));
  const dialog = await icons.dialog('修改来源 · 企业微信 版本 1');
  const date = upload.field(dialog, upload.COPY.dateLabel);
  const original = date.value;
  const changed = original === '2026-10-09' ? '2026-10-10' : '2026-10-09';
  await upload.pickDate(date, changed);
  await escape(dialog);
  expect(sms.openDialogs()).toContain(dialog);
  expect(date.value).toBe(changed);
});

it('[AC-F1-08cza-UNSAVED#4] 开关说明输入又清空后Esc可关闭', { timeout: FLOW_TIMEOUT }, async () => {
  await switches.mount();
  const dialog = await switches.confirm();
  const field = sms.textbox(dialog, /操作说明/);
  await sms.fill(field, '测试操作说明');
  await sms.fill(field, '');
  expect(field.value).toBe('');
  await escape(field);
  await waitFor(() => expect(sms.openDialogs()).not.toContain(dialog));
});

it(
  '[AC-F1-08cza-UNSAVED#5] 从历史发布较早草稿时提示所选版本号',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = createServer([config({ gray_version: null, gray_percent: 0 })]);
    server.history
      .get('home')!
      .push(version(3, { status: 'draft', publisher: null, publish_at: null }));
    await mountHistory(server);
    await loaded();
    await editHome();
    await history(server);
    await click(button(await versionRow(mainElement(), 3), /^发布$/));
    const dialog = await modal();
    const notice = within(dialog).getByRole('note');
    expect(notice.textContent).toContain('未保存');
    expect(notice.textContent).toMatch(/v\s*3(?!\d)/i);
  },
);
