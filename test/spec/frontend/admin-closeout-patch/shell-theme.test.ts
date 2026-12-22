// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, type ComponentType, type ReactNode } from 'react';
import { act, cleanup, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell, type AdminAppOptions } from '../../../../apps/admin/src/App.tsx';
import { createAntdTheme } from '../../../../apps/admin/src/theme.ts';
import { shellTexts as t } from '../../../../apps/admin/src/texts/shell.ts';
import { emulateSystemDark } from '../admin-dark/fixtures.ts';

const ERROR_DETAIL = 'fixture-private-shell-detail';
const moduleUrl = import.meta.url;
const tokenCss = readFileSync(
  new URL('../../../../packages/ui-tokens/src/tokens.gen.css', moduleUrl),
  'utf8',
);
const fromAdmin = createRequire(new URL('../../../../apps/admin/package.json', moduleUrl));
type ThemeConfig = ReturnType<typeof createAntdTheme>;
const { Button, ConfigProvider } = fromAdmin('antd') as {
  Button: ComponentType<{ type: 'primary'; children?: ReactNode }>;
  ConfigProvider: ComponentType<{ theme: ThemeConfig; children?: ReactNode }>;
};

const darkMedia = '(prefers-color-scheme: dark)';
const queries = new Set<EventTarget>();
const sheets: HTMLStyleElement[] = [];
let systemDark = false;
let oldTheme: string | null;

function preventUnhandledError(event: ErrorEvent): void {
  event.preventDefault();
}

beforeEach(() => {
  oldTheme = document.documentElement.getAttribute('data-theme');
  const sheet = document.createElement('style');
  expect(tokenCss.trim()).not.toBe('');
  sheet.textContent = tokenCss;
  document.head.append(sheet);
  sheets.push(sheet);
  window.addEventListener('error', preventUnhandledError);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('matchMedia', (media: string) => {
    const target = new EventTarget();
    if (media === darkMedia) queries.add(target);
    return {
      get matches() {
        return media === darkMedia && systemDark;
      },
      media,
      onchange: null,
      addListener: (listener: EventListener) => target.addEventListener('change', listener),
      removeListener: (listener: EventListener) => target.removeEventListener('change', listener),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
});

afterEach(() => {
  cleanup();
  for (const sheet of sheets.splice(0)) sheet.remove();
  if (oldTheme === null) document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', oldTheme);
  queries.clear();
  systemDark = false;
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

function referenceClasses(): { light: string; dark: string } {
  const root = document.documentElement;
  root.setAttribute('data-theme', 'light');
  const light = createAntdTheme(root);
  root.setAttribute('data-theme', 'dark');
  const dark = createAntdTheme(root);
  root.setAttribute('data-theme', 'light');
  const references = render(
    createElement(
      'div',
      null,
      createElement(
        ConfigProvider,
        { theme: light },
        createElement(Button, { type: 'primary' }, '浅色参照按钮'),
      ),
      createElement(
        ConfigProvider,
        { theme: dark },
        createElement(Button, { type: 'primary' }, '深色参照按钮'),
      ),
    ),
  );
  const scope = within(references.container);
  const lightClass = themeClass(scope.getByRole('button', { name: '浅色参照按钮' }));
  const darkClass = themeClass(scope.getByRole('button', { name: '深色参照按钮' }));
  expect(lightClass).not.toBe(darkClass);
  return { light: lightClass, dark: darkClass };
}

function mountFallback(): () => HTMLElement {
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
  return () => {
    const alert = within(container).getByRole('alert');
    expect(alert.textContent).toContain(t.shellErrorTitle);
    return within(alert).getByRole('button', { name: t.reloadPage });
  };
}

function changeSystem(dark: boolean): void {
  systemDark = dark;
  for (const target of queries) {
    target.dispatchEvent(Object.assign(new Event('change'), { matches: dark, media: darkMedia }));
  }
}

it(
  '[AC-F1-08czd-SHELL#1] 外壳出错后整页兜底随 data-theme 浅色切深色再切回浅色',
  { timeout: 60_000 },
  async () => {
    const references = referenceClasses();
    const reload = mountFallback();
    expect(themeClass(reload())).toBe(references.light);

    await act(async () => document.documentElement.setAttribute('data-theme', 'dark'));
    await waitFor(() => expect(themeClass(reload())).toBe(references.dark));

    await act(async () => document.documentElement.setAttribute('data-theme', 'light'));
    await waitFor(() => expect(themeClass(reload())).toBe(references.light));
  },
);

it(
  '[AC-F1-08czd-SHELL#2] 外壳出错后无 data-theme 时整页兜底随系统媒体事件切换深浅色',
  { timeout: 60_000 },
  async () => {
    const references = referenceClasses();
    const root = document.documentElement;
    root.removeAttribute('data-theme');
    const reload = mountFallback();
    expect(themeClass(reload())).toBe(references.light);

    // jsdom does not evaluate this media condition. As in admin-dark, apply the real
    // token CSS media block, then deliver the media change event without changing data-theme.
    const sheet = emulateSystemDark(tokenCss);
    sheets.push(sheet);
    expect(getComputedStyle(root).getPropertyValue('color-scheme').trim()).toBe('dark');
    expect(root.hasAttribute('data-theme')).toBe(false);
    await act(async () => changeSystem(true));
    await waitFor(() => expect(themeClass(reload())).toBe(references.dark));

    sheet.remove();
    expect(getComputedStyle(root).getPropertyValue('color-scheme').trim()).toBe('light');
    expect(root.hasAttribute('data-theme')).toBe(false);
    await act(async () => changeSystem(false));
    await waitFor(() => expect(themeClass(reload())).toBe(references.light));
  },
);
