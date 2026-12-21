// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createAdminShell, type AdminAppOptions } from '../../../../apps/admin/src/App.tsx';
import { shellTexts as t } from '../../../../apps/admin/src/texts/shell.ts';

const WAIT = { timeout: 10_000 };
const CASE_TIMEOUT = 60_000;
const ERROR_DETAIL = 'fixture-private-detail-9f3';
const ACCOUNT = { username: 'example-admin', displayName: '测试管理员' };

function preventUnhandledError(event: ErrorEvent): void {
  event.preventDefault();
}

beforeEach(() => {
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
  const state = { attempts: 0 };
  function Page({ id }: { id: string }) {
    if (id === 'ledger') {
      state.attempts += 1;
      throw new Error(ERROR_DETAIL);
    }
    return createElement('div', null, `page:${id}`);
  }
  render(
    createAdminShell({
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: ACCOUNT,
      environment: 'test',
      onLogout: vi.fn(),
      initialRoute: { menuId: 'dashboard' },
      renderPage: (id) => createElement(Page, { id, key: id }),
    }),
  );
  return state;
}

async function waitForInitialFailure(state: { attempts: number }): Promise<void> {
  await waitFor(() => {
    expect(state.attempts).toBeGreaterThan(0);
    const main = screen.queryByRole('main');
    expect(main === null || within(main).queryByRole('alert') !== null).toBe(true);
  }, WAIT);
}

function menuLink(id: string): HTMLAnchorElement {
  const nav = screen.queryByRole('navigation', { name: t.mainNavigation });
  expect(nav).not.toBeNull();
  const link = nav!.querySelector<HTMLAnchorElement>(`a[href="/${id}"]`);
  expect(link, `侧栏有 /${id} 入口`).not.toBeNull();
  return link!;
}

function errorPage() {
  const main = screen.queryByRole('main');
  expect(main).not.toBeNull();
  const alert = within(main!).queryByRole('alert');
  expect(alert?.textContent).toContain(t.pageErrorTitle);
  const retry = within(alert!).queryByRole('button', { name: t.retry });
  expect(retry).not.toBeNull();
  return { alert: alert!, retry: retry! };
}

it(
  '[AC-F1-08cz-ERROR#1] 出错说明与重试后再次出错都将焦点移入说明或重试按钮',
  async () => {
    const state = mountBrokenLedger();
    await waitFor(() => expect(screen.queryByText('page:dashboard')).not.toBeNull(), WAIT);
    const link = menuLink('ledger');
    link.focus();
    fireEvent.click(link);
    await waitForInitialFailure(state);
    const first = errorPage();
    const firstFocus = [first.alert, first.retry].includes(document.activeElement as HTMLElement);

    const attempts = state.attempts;
    first.retry.focus();
    fireEvent.click(first.retry);
    await waitFor(() => {
      expect(state.attempts).toBeGreaterThan(attempts);
      errorPage();
    }, WAIT);
    const second = errorPage();
    expect(firstFocus, '首次出错说明出现后焦点在说明或重试按钮').toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect([second.alert, second.retry]).toContain(document.activeElement);
  },
  CASE_TIMEOUT,
);

it(
  '[AC-F1-08cz-ERROR#2] 外壳自身渲染抛错时显示整页兜底，错误详情不泄露',
  async () => {
    const options: AdminAppOptions = {
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: ACCOUNT,
      environment: 'test',
      onLogout: vi.fn(),
      get authProvider(): never {
        throw new Error(ERROR_DETAIL);
      },
    };
    const container = document.createElement('div');
    document.body.append(container);
    // React 19's act can rethrow an uncaught render error synchronously. Treat that as an
    // assertion failure too, instead of letting it escape the test as an unhandled error.
    expect(() => render(createAdminShell(options), { container })).not.toThrow();
    const scope = within(container);
    expect(container.childElementCount).toBeGreaterThan(0);
    const alert = scope.queryByRole('alert');
    expect(alert?.textContent).toContain(t.shellErrorTitle);
    expect(within(alert!).queryByRole('button', { name: t.reloadPage })).not.toBeNull();
    expect(container.textContent).not.toContain(ERROR_DETAIL);
  },
  CASE_TIMEOUT,
);
