// The shell's own links: 「跳到正文」, the breadcrumb's way back to the menu, menus without a page.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../App.tsx';
import { shellTexts } from '../texts/shell.ts';
import { UNCONNECTED_MENUS } from './menu-link.ts';

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(menuId: string, renderPage?: (id: string) => ReactNode): Promise<void> {
  await act(async () => {
    render(
      createAdminShell({
        environment: 'test',
        router: 'memory',
        initialRoute: { menuId },
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
        onLogout: () => undefined,
        ...(renderPage === undefined ? {} : { renderPage }),
      }),
    );
  });
}

it('[AC-ADMUI-SH1-UNIT#1] 「跳到正文」是第一个可聚焦的元素，点它光标进正文、地址不变', async () => {
  await mount('orders', () => 'page');
  const skip = screen.getByRole('link', { name: shellTexts.skipToContent });
  expect(document.querySelector('a[href], button, input, [tabindex]')).toBe(skip);
  const before = window.location.href;
  fireEvent.click(skip);
  expect(document.activeElement).toBe(screen.getByRole('main'));
  expect(window.location.href).toBe(before);
});

it('[AC-ADMUI-SH1-UNIT#2] 子页的面包屑里菜单那一级是链接，点它回到菜单页；菜单页没有链接', async () => {
  await mount('exports', (id) => `page ${id}`);
  const crumbs = screen.getByRole('navigation', { name: shellTexts.breadcrumb });
  const link = within(crumbs).getByRole('link');
  expect(link.getAttribute('href')).toBe('/audit-logs');
  await act(async () => {
    fireEvent.click(link);
  });
  expect(screen.getByRole('main').textContent).toBe('page audit-logs');
  expect(within(crumbs).queryByRole('link')).toBeNull();
});

it.each([...UNCONNECTED_MENUS])(
  '[AC-ADMUI-SH1-UNIT#3] 没接入的菜单 %s：侧栏标出，页面是占位',
  async (id) => {
    await mount(id);
    const nav = screen.getByRole('navigation', { name: shellTexts.mainNavigation });
    const marked = within(nav)
      .getAllByRole('link')
      .filter((link) => link.title === shellTexts.unconnected);
    expect(marked.map((link) => link.getAttribute('href')?.slice(1)).sort()).toEqual(
      [...UNCONNECTED_MENUS].sort(),
    );
    expect(screen.getByRole('main').textContent).toContain(shellTexts.pagePendingDescription);
  },
);
