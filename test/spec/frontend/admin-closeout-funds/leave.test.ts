// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { createServer as versionServer, item } from '../admin-app-versions/fixtures.ts';
import { change, field } from '../admin-app-versions/helpers.ts';
import { harness, signIn } from '../admin-auth/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import { BASE_URL, EDITED, config, createServer } from '../admin-home-config/fixtures.ts';
import {
  choosePage,
  click,
  editor,
  input,
  loaded,
  mainElement,
  settled,
} from '../admin-home-config/helpers.ts';
import { panelOf, selectTab } from '../admin-payouts-readonly/helpers.ts';
import { createServer as searchServer, ORDER, USER } from '../admin-search/search-fixtures.ts';
import {
  LABEL,
  SAMPLE,
  TAB,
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

const FLOW = { timeout: 90_000 };
const sessions: AdminAuthProvider[] = [];

function unmount(): void {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
}
afterEach(unmount);

// Real browser router and fake HTTP server, as in admin-unsaved-guard/leave.test.ts.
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
  const fetch: typeof globalThis.fetch = (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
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
}

function menu(name: string): HTMLElement {
  return within(screen.getByRole('navigation', { name: '主导航' })).getByRole('link', { name });
}

const STAY = /^(继续编辑|留在此页|留下|取消)/;
const LEAVE = /^(放弃修改|离开|确定离开)/;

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
  expect(within(dialog).queryByRole('button', { name: STAY })).not.toBeNull();
  expect(within(dialog).queryByRole('button', { name: LEAVE })).not.toBeNull();
  return dialog;
}

async function assertStayPrimary(dialog: HTMLElement): Promise<void> {
  const stay = within(dialog).getByRole('button', { name: STAY });
  const leave = within(dialog).getByRole('button', { name: LEAVE });
  expect(stay.classList.contains('ant-btn-primary'), '继续编辑为主按钮').toBe(true);
  expect(leave.classList.contains('ant-btn-primary'), '放弃修改为次按钮').toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(stay));
}

async function editPayout(server: ReturnType<typeof serverFor>): Promise<void> {
  const panel = await panelOf(await selectTab(mainElement(), TAB.auto));
  await waitFor(() => expect(itemReads(server).length).toBeGreaterThan(0));
  await payoutSettled(server);
  await waitFor(() =>
    expect(fenOfShown(payoutInput(panel, LABEL.maxAmount).value)).toBe(SAMPLE.maxAmount),
  );
  expect(disabled(payoutInput(panel, LABEL.maxAmount))).toBe(false);
  await fill(payoutInput(panel, LABEL.maxAmount), '300.01');
  expect(fenOfShown(payoutInput(panel, LABEL.maxAmount).value)).toBe(30001);
}

it.each(['自动到账设置', '首页配置', '版本编辑'])(
  '[AC-F1-08cy-LEAVE#1] %s 离开确认框的继续编辑为主按钮并获得焦点',
  FLOW,
  async (page) => {
    let dialog: HTMLElement;
    if (page === '自动到账设置') {
      const server = serverFor();
      await mount('/withdrawals', server.fetch);
      await editPayout(server);
      dialog = await confirmation(() => click(menu('工作台')));
    } else if (page === '首页配置') {
      const server = createServer([config(), config({ page_key: 'custom:second' })]);
      await mount('/pages', server.fetch);
      await loaded();
      await settled(server);
      await input(editor(), EDITED);
      expect(editor().value).toBe(EDITED);
      dialog = await confirmation(() => choosePage('custom:second'));
    } else {
      const server = versionServer();
      await mount('/app-versions/android/official', server.fetch);
      await waitFor(() => expect(field('latest_version').value).toBe(item().latest_version));
      await change('latest_version', '99.88.77');
      expect(field('latest_version').value).toBe('99.88.77');
      dialog = await confirmation(() =>
        click(within(mainElement()).getByRole('button', { name: /^返回列表$/ })),
      );
    }
    await assertStayPrimary(dialog);
  },
);

it(
  '[AC-F1-08cy-LEAVE#2] 离开确认框显示时浏览器后退关闭确认框，回到上一页且不增加历史',
  FLOW,
  async () => {
    const server = serverFor();
    await mount('/dashboard', server.fetch);
    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'));
    await click(menu('提现审核'));
    await waitFor(() => expect(window.location.pathname).toBe('/withdrawals'));
    await editPayout(server);
    await confirmation(() => click(menu('首页配置')));
    expect(window.location.pathname).toBe('/withdrawals');
    const length = window.history.length;

    await act(async () => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'));
    await waitFor(() =>
      expect(within(mainElement()).queryByRole('tab', { name: TAB.auto })).toBeNull(),
    );
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toEqual([]));
    expect(window.history.length).toBe(length);
    expect(window.location.pathname).not.toBe('/pages');
  },
);
