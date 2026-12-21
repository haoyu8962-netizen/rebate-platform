// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-F1-08cza-BOUNDARY#1] 正常页面与外壳兜底均不增加包裹元素', async () => {
  installMediaQuery();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
  const page = createElement('article', null, '测试页面');
  const baseline = render(createElement('main', null, page));
  const baselineChildren = screen.getByRole('main').innerHTML;
  baseline.unmount();
  const view = render(
    createAdminShell({
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'example-admin', displayName: '测试管理员' },
      environment: 'test',
      onLogout: vi.fn(),
      initialRoute: { menuId: 'ledger' },
      renderPage: () => page,
    }),
  );
  const displayed = await screen.findByText('测试页面');
  const main = screen.getByRole('main');
  expect(displayed.parentElement).toBe(main);
  expect(main.firstElementChild?.outerHTML).toBe(baselineChildren);
  const shell = main.closest('.admin-shell');
  expect(shell).not.toBeNull();
  expect(main.parentElement?.parentElement).toBe(shell);
  expect(shell?.parentElement).toBe(view.container);
}, 60_000);
