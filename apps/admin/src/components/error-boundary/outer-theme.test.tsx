// F1-08cz: the outer fallback (around AdminApp, see createAdminShell) brings its own ConfigProvider
// with the admin theme; when building the theme throws as well it falls back to antd's default and
// still shows the full-page notice instead of breaking in turn.
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { shellTexts } from '../../texts/shell.ts';

vi.setConfig({ testTimeout: 30_000 });

const themeState = vi.hoisted(() => ({ broken: false, detail: 'THEME-DETAIL-4e2' }));

vi.mock('../../theme.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../theme.ts')>();
  return {
    ...actual,
    createAntdTheme: (...args: Parameters<typeof actual.createAntdTheme>) => {
      if (themeState.broken) throw new Error(themeState.detail);
      return actual.createAntdTheme(...args);
    },
  };
});

const ignoreError = (event: ErrorEvent): void => event.preventDefault();

beforeEach(() => {
  window.addEventListener('error', ignoreError);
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
});
afterEach(() => {
  cleanup();
  themeState.broken = false;
  window.removeEventListener('error', ignoreError);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('[AC-F1-08cz-UNIT#7] with a theme that throws, the outer fallback still shows the notice and 【刷新页面】', async () => {
  themeState.broken = true;
  const container = document.createElement('div');
  document.body.append(container);
  expect(() =>
    render(
      createAdminShell({
        router: 'memory',
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        environment: 'test',
        onLogout: () => {},
        renderPage: () => null,
      }),
      { container },
    ),
  ).not.toThrow();
  const alert = await within(container).findByRole('alert');
  expect(alert.textContent).toContain(shellTexts.shellErrorTitle);
  expect(within(alert).queryByRole('button', { name: shellTexts.reloadPage })).not.toBeNull();
  expect(within(container).queryByRole('navigation')).toBeNull();
  expect(container.outerHTML).not.toContain(themeState.detail);
});
