// The shell's own links: 「跳到正文」, the breadcrumb's way back to the menu, menus without a page.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../App.tsx';
import { reportsTexts } from '../texts/reports.ts';
import { shellTexts } from '../texts/shell.ts';
import { withdrawalsTexts } from '../texts/withdrawals.ts';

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

async function mount(
  menuId: string,
  renderPage?: (id: string) => ReactNode,
  permissions?: readonly string[],
): Promise<void> {
  await act(async () => {
    render(
      createAdminShell({
        environment: 'test',
        router: 'memory',
        initialRoute: { menuId },
        account: { username: 'ops-yi', displayName: 'ops-yi' },
        permissionsProvider: async () => ({
          isSuper: permissions === undefined,
          permissions: [...(permissions ?? [])],
        }),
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

it('[AC-ADMUI-SH1-UNIT#3] 菜单都已接入：侧栏没有未接入标记，报表打开的是页面而不是占位', async () => {
  await mount('reports', undefined, ['user.lookup']);
  const nav = screen.getByRole('navigation', { name: shellTexts.mainNavigation });
  const links = within(nav).getAllByRole('link');
  expect(links.map((link) => link.getAttribute('href'))).toContain('/reports');
  expect(links.filter((link) => link.title === shellTexts.unconnected)).toEqual([]);
  const main = screen.getByRole('main');
  expect(main.textContent).toContain(reportsTexts.notYet);
  expect(main.textContent).not.toContain(shellTexts.pagePendingDescription);
});

it('[AC-ADMUI-SH1-UNIT#4] 没有提现审核菜单的账号打开提现单：面包屑和标签页写提现单详情，菜单名不是链接', async () => {
  await mount('withdrawals/0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a01', undefined, ['fund.view']);
  const crumbs = screen.getByRole('navigation', { name: shellTexts.breadcrumb });
  expect(crumbs.textContent).toContain(withdrawalsTexts.detail.crumb);
  expect(crumbs.textContent).not.toContain(shellTexts.welcomeCrumb);
  expect(within(crumbs).queryByRole('link')).toBeNull();
  expect(document.title).toContain(withdrawalsTexts.detail.crumb);
});
