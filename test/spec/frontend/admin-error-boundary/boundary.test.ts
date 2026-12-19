// @vitest-environment jsdom
import { createElement, useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import {
  ALL_GRANTS,
  BASE_URL,
  createServer,
  samples,
  snapshot,
} from '../admin-withdrawals/fixtures.ts';

const WAIT = { timeout: 10_000 };
const CASE_TIMEOUT = 60_000;
const ERROR_DETAIL = 'SECRET-DETAIL-9f3 订单 E2E-0001';
const ACCOUNT = { username: 'example-admin', displayName: '测试管理员' };

function preventUnhandledError(event: ErrorEvent): void {
  event.preventDefault();
}

beforeEach(() => {
  // React 19 reports an uncaught render error through window. On trunk, let the
  // resulting empty DOM reach the assertions without Vitest recording an unhandled error.
  window.addEventListener('error', preventUnhandledError);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
});

afterEach(() => {
  cleanup();
  window.removeEventListener('error', preventUnhandledError);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function mountBrokenLedger() {
  const state = { broken: true, mounts: 0, attempts: 0 };
  const onLogout = vi.fn();

  function Page({ id }: { id: string }) {
    useEffect(() => {
      state.mounts += 1;
    }, []);
    if (id === 'ledger') {
      state.attempts += 1;
      if (state.broken) throw new Error(ERROR_DETAIL);
    }
    return createElement('div', null, `page:${id}`);
  }

  render(
    createAdminShell({
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: ACCOUNT,
      environment: 'test',
      onLogout,
      initialRoute: { menuId: 'ledger' },
      renderPage: (id) => createElement(Page, { id, key: id }),
    }),
  );
  return { state, onLogout };
}

// The permission promise resolves outside an explicit act(), so the uncaught
// render error on trunk takes React's window-error path. Wait for the attempted
// render and its committed outcome (the alert or the removed tree).
async function waitForInitialFailure(state: { attempts: number }): Promise<void> {
  await waitFor(() => {
    expect(state.attempts).toBeGreaterThan(0);
    const main = screen.queryByRole('main');
    expect(main === null || within(main).queryByRole('alert') !== null).toBe(true);
  }, WAIT);
}

function sidebar(): HTMLElement {
  const nav = screen.queryByRole('navigation', { name: '主导航' });
  expect(nav, '页面出错后主导航仍在').not.toBeNull();
  return nav!;
}

function menuLink(id: string): HTMLAnchorElement {
  const link = sidebar().querySelector<HTMLAnchorElement>(`a[href="/${id}"]`);
  expect(link, `侧栏有 /${id} 入口`).not.toBeNull();
  return link!;
}

function logoutButton(): HTMLElement {
  const banner = screen.queryByRole('banner');
  expect(banner).not.toBeNull();
  const button = within(banner!).queryByRole('button', { name: '退出' });
  expect(button).not.toBeNull();
  return button!;
}

function content(): HTMLElement {
  const main = screen.queryByRole('main');
  expect(main, '页面出错后内容区仍在').not.toBeNull();
  return main!;
}

function expectErrorPage(): HTMLElement {
  const main = within(content());
  expect(main.queryByRole('alert')?.textContent).toContain('出错');
  const retry = main.queryByRole('button', { name: /^重试/ });
  expect(retry).not.toBeNull();
  return retry!;
}

function expectPage(id: string): HTMLElement {
  const main = within(content());
  const page = main.queryByText(`page:${id}`);
  expect(page).not.toBeNull();
  expect(main.queryByRole('alert')).toBeNull();
  return page!;
}

it(
  '[AC-F1-08cw-BOUNDARY#1] 页面抛错时外壳还在，内容区是出错说明',
  async () => {
    const { state, onLogout } = mountBrokenLedger();
    await waitForInitialFailure(state);

    expect(sidebar().querySelector('a[href="/dashboard"]')).not.toBeNull();
    expect(sidebar().querySelector('a[href="/ledger"]')).not.toBeNull();
    fireEvent.click(logoutButton());
    expect(onLogout).toHaveBeenCalledTimes(1);

    expectErrorPage();
    expect(document.body.textContent).not.toContain('SECRET-DETAIL-9f3');
    expect(document.body.textContent).not.toContain('E2E-0001');
    expect(content().textContent).not.toContain('page:ledger');
  },
  CASE_TIMEOUT,
);

it(
  '[AC-F1-08cw-BOUNDARY#2] 从出错页点别的菜单能正常显示，回来仍是出错',
  async () => {
    const { state } = mountBrokenLedger();
    await waitForInitialFailure(state);
    expectErrorPage();

    fireEvent.click(menuLink('dashboard'));
    await waitFor(() => {
      const page = expectPage('dashboard');
      expect(menuLink('dashboard').getAttribute('aria-current')).toBe('page');
      // The trunk's ListInstance is a Fragment, so a healthy page is a direct child of main.
      expect(page.parentElement).toBe(content());
    }, WAIT);

    fireEvent.click(menuLink('ledger'));
    await waitFor(() => {
      expectErrorPage();
      sidebar();
    }, WAIT);
  },
  CASE_TIMEOUT,
);

it(
  '[AC-F1-08cw-BOUNDARY#3] 【重试】重新挂载本页',
  async () => {
    const { state } = mountBrokenLedger();
    await waitForInitialFailure(state);
    const retry = expectErrorPage();

    const attempts = state.attempts;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(state.attempts).toBeGreaterThan(attempts);
      expectErrorPage();
      sidebar();
    }, WAIT);

    state.broken = false;
    const mounts = state.mounts;
    fireEvent.click(expectErrorPage());
    await waitFor(() => {
      expectPage('ledger');
      expect(state.mounts).toBeGreaterThan(mounts);
    }, WAIT);
  },
  CASE_TIMEOUT,
);

it(
  '[AC-F1-08cw-BOUNDARY#4] 再点当前菜单也能从出错里出来',
  async () => {
    const { state } = mountBrokenLedger();
    await waitForInitialFailure(state);
    expectErrorPage();

    state.broken = false;
    fireEvent.click(menuLink('ledger'));
    await waitFor(() => {
      expectPage('ledger');
      expect(menuLink('ledger').getAttribute('aria-current')).toBe('page');
    }, WAIT);
  },
  CASE_TIMEOUT,
);

function withdrawalPageShown(main: HTMLElement): boolean {
  const scope = within(main);
  return (
    scope.queryAllByRole('alert').some((alert) => alert.textContent?.includes('出错')) ||
    scope.queryAllByRole('table').length > 0
  );
}

it(
  '[AC-F1-08cw-BOUNDARY#5] 真实页面拿到不合契约的金额：不白屏',
  async () => {
    const rows = samples();
    const server = createServer(
      rows.map((row, index) =>
        index === 0 ? { ...row, amount_fen: null as unknown as number } : row,
      ),
      { permissions: ALL_GRANTS },
    );
    render(
      createAdminShell({
        permissionsProvider: async () => snapshot(server.permissions),
        account: ACCOUNT,
        environment: 'test',
        onLogout: vi.fn(),
        initialRoute: { menuId: 'withdrawals' },
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch: server.fetch,
          getToken: () => 'example-admin-token',
          onError: vi.fn(),
        }),
      }),
    );

    // Wait for the actual list read (not just the tab-count requests), then for
    // the result to be rendered or for the uncaught error to unmount the tree.
    await waitFor(() => {
      expect(server.reads().some((read) => read.query['page_size'] !== '1')).toBe(true);
      expect(server.pending).toBe(0);
      const main = screen.queryByRole('main');
      expect(main === null || withdrawalPageShown(main)).toBe(true);
    }, WAIT);

    sidebar();
    logoutButton();
    // The page may also learn to render a missing amount safely in the future.
    expect(withdrawalPageShown(content())).toBe(true);

    fireEvent.click(menuLink('ledger'));
    await waitFor(() => {
      expect(menuLink('ledger').getAttribute('aria-current')).toBe('page');
      logoutButton();
    }, WAIT);
  },
  CASE_TIMEOUT,
);
