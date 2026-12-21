// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell, type AdminAppOptions } from '../../../../apps/admin/src/App.tsx';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';
import { shellTexts as t } from '../../../../apps/admin/src/texts/shell.ts';

const ERROR_DETAIL = 'fixture-private-shell-detail';
const THEME_ERROR_DETAIL = 'fixture-private-theme-detail';
const moduleUrl = import.meta.url;
const tokenCss = readFileSync(
  new URL('../../../../packages/ui-tokens/src/tokens.gen.css', moduleUrl),
  'utf8',
);
// Use the admin package's installed antd, as in admin-dark/theme.test.ts.
const fromAdmin = createRequire(new URL('../../../../apps/admin/package.json', moduleUrl));
type ThemeConfig = ReturnType<typeof createAntdTheme>;
const { Button, ConfigProvider } = fromAdmin('antd') as {
  Button: ComponentType<{ type: 'primary'; children?: ReactNode }>;
  ConfigProvider: ComponentType<{ theme: ThemeConfig; children?: ReactNode }>;
};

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

function themeClass(button: HTMLElement): string {
  const names = [...button.classList].filter((name) => name.startsWith('css-'));
  expect(names).toHaveLength(1);
  return names[0]!;
}

it(
  '[AC-F1-08czb-SHELL#1] 外壳自身抛错时，整页兜底的刷新页面按钮用后台主题',
  { timeout: 60_000 },
  () => {
    const root = document.documentElement;
    const oldTheme = root.getAttribute('data-theme');
    const sheet = document.createElement('style');
    expect(tokenCss.trim()).not.toBe('');
    sheet.textContent = tokenCss;
    document.head.append(sheet);
    root.setAttribute('data-theme', 'light');
    try {
      const plain = createElement(Button, { type: 'primary' }, '默认参照按钮');
      const themed = createElement(Button, { type: 'primary' }, '后台参照按钮');
      const admin = createElement(ConfigProvider, { theme: createAntdTheme(root) }, themed);
      const references = render(createElement('div', null, plain, admin));
      const referenceScope = within(references.container);
      const defaultButton = referenceScope.getByRole('button', { name: '默认参照按钮' });
      const adminButton = referenceScope.getByRole('button', { name: '后台参照按钮' });
      const defaultClass = themeClass(defaultButton);
      const adminClass = themeClass(adminButton);
      expect(adminClass).not.toBe(defaultClass);

      const options: AdminAppOptions = {
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        account: { username: 'example-admin', displayName: '测试管理员' },
        environment: 'test',
        onLogout: vi.fn(),
        get authProvider(): never {
          throw new Error(ERROR_DETAIL);
        },
      };
      const container = document.createElement('div');
      document.body.append(container);
      expect(() => render(createAdminShell(options), { container })).not.toThrow();
      const alert = within(container).queryByRole('alert');
      expect(alert?.textContent).toContain(t.shellErrorTitle);
      const reload = within(alert!).queryByRole('button', { name: t.reloadPage });
      expect(reload).not.toBeNull();
      expect(container.textContent).not.toContain(ERROR_DETAIL);
      expect(themeClass(reload!)).toBe(adminClass);
      expect(themeClass(reload!)).not.toBe(defaultClass);

      cleanup();
      const readStyle = window.getComputedStyle.bind(window);
      const styleSpy = vi
        .spyOn(window, 'getComputedStyle')
        .mockImplementation((element, pseudo) => {
          if (element === root) throw new Error(THEME_ERROR_DETAIL);
          return readStyle(element, pseudo);
        });
      try {
        const fallbackContainer = document.createElement('div');
        document.body.append(fallbackContainer);
        expect(() =>
          render(createAdminShell(options), { container: fallbackContainer }),
        ).not.toThrow();
        expect(styleSpy.mock.calls.some(([element]) => element === root)).toBe(true);
        styleSpy.mockRestore();
        expect(fallbackContainer.childElementCount).toBeGreaterThan(0);
        const fallbackAlert = within(fallbackContainer).queryByRole('alert');
        expect(fallbackAlert?.textContent).toContain(t.shellErrorTitle);
        expect(within(fallbackAlert!).queryByRole('button', { name: t.reloadPage })).not.toBeNull();
        expect(fallbackContainer.textContent).not.toContain(ERROR_DETAIL);
        expect(fallbackContainer.textContent).not.toContain(THEME_ERROR_DETAIL);
      } finally {
        styleSpy.mockRestore();
      }
    } finally {
      sheet.remove();
      if (oldTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', oldTheme);
    }
  },
);
