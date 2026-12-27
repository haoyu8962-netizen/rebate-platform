// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import {
  getAdminMenuGroups,
  selectAdminMenuGroups,
} from '../../../../apps/admin/src/resources/index.ts';
import { ME, harness } from '../admin-auth/fixtures.ts';
import {
  click as loginClick,
  code,
  credentials,
  installMediaQuery,
  mountShell,
} from '../admin-auth-qr/helpers.ts';
import { ENDPOINT, createServer, failure, ok } from './dashboard-fixtures.ts';
import { FLOW_TIMEOUT, loaded, mainElement, mount, settled } from './dashboard-helpers.ts';

const AGREEMENTS = '/admin/v1/agreements';
/** The dashboard server, which also answers the agreement list with the contract's example. */
function serverWithAgreements(): ReturnType<typeof createServer> {
  const server = createServer();
  const base = server.fetch;
  server.fetch = async (input, init) => {
    const answer = await base(input, init);
    const { pathname, searchParams } = new URL(String(input));
    if (pathname !== AGREEMENTS) return answer;
    const type = searchParams.get('type');
    const version = {
      type: 'labor_agreement',
      version: 2,
      min_version: 2,
      requires_resign: true,
      article_id: '0199a3b4-0000-7000-8000-000000000003',
      article_version: 2,
      text_sha256: '0'.repeat(64),
      url: 'https://cdn.example.test/legal/labor-agreement-v2.html',
      legal_confirmed_by: 'legal-zhang',
      legal_confirm_note: '劳务协议第 2 版需重签',
      published_at: '2026-10-02T09:00:00+08:00',
      published_by: '0199a3b4-0000-7000-8000-00000000000a',
    };
    const items = type === null || type === version.type ? [version] : [];
    return ok({ items, page: 1, page_size: 20, total: items.length });
  };
  return server;
}
/** The real content page of an account with content.agreement only: its agreements, as read. */
async function agreementsShown(): Promise<void> {
  const main = within(mainElement());
  await waitFor(() => expect(main.queryByText('legal-zhang')).not.toBeNull());
  expect(main.queryByRole('heading', { name: '内容管理' })).not.toBeNull();
  expect(main.queryByText('legal-zhang')?.closest('tr')?.textContent).toContain('劳务协议');
  expect(mainElement().textContent).not.toContain('尚未接入');
}

const sessions: AdminAuthProvider[] = [];
afterEach(() => {
  cleanup();
  for (const auth of sessions.splice(0)) auth.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('[AC-F1-14a-MENU#1] 目录工作台置顶且只由 dashboard.view 或超管授予，侧栏同序', async () => {
  const full = getAdminMenuGroups().flatMap(({ items }) => items);
  expect(full[0]).toMatchObject({
    id: 'dashboard',
    label: '工作台',
    access: { kind: 'any', permissions: ['dashboard.view'] },
  });
  for (const permissions of [
    [],
    ['fund.view'],
    ['dashboard'],
    ['dashboard.*'],
    ['dashboard.view.extra'],
  ]) {
    expect(
      selectAdminMenuGroups({ isSuper: false, permissions })
        .flatMap(({ items }) => items)
        .some(({ id }) => String(id) === 'dashboard'),
    ).toBe(false);
  }
  expect(
    selectAdminMenuGroups({ isSuper: false, permissions: ['dashboard.view'] }).flatMap(
      ({ items }) => items,
    )[0]?.id,
  ).toBe('dashboard');
  await mount();
  await loaded();
  const sidebar = within(screen.getByRole('navigation', { name: '主导航' }));
  expect(sidebar.getAllByRole('link')[0]?.textContent).toContain('工作台');
  expect(sidebar.getAllByRole('link')[0]?.getAttribute('aria-current')).toBe('page');
});

it(
  '[AC-F1-14a-MENU#2] 实际完成登录：有工作台权限优先；无则按侧栏顺序；零权限仍暂无权限',
  async () => {
    installMediaQuery();
    // One journey matrix keeps the unchanged zero-permission regression in the new landing test.
    for (const [isSuper, permissions, destination] of [
      [false, ['dashboard.view', 'order.view'], 'dashboard'],
      [true, [], 'dashboard'],
      [false, ['order.view', 'withdraw.review'], 'orders'],
      [false, ['fund.view'], 'ledger'],
      [false, [], null],
    ] as const) {
      const me = {
        ...ME,
        is_super: isSuper,
        permissions: permissions.map((key) => ({
          key,
          step_up_tier: null,
          step_up_operations: [],
        })),
      };
      const h = mountShell(sessions, harness('totp', me));
      await credentials();
      await code();
      await loginClick('登录');
      if (destination === null) {
        await waitFor(() => expect(screen.queryByText('还没有分配权限')).not.toBeNull());
        expect(window.location.pathname).toBe('/');
        expect(screen.queryByText(/^page:/)).toBeNull();
      } else {
        await waitFor(() => expect(screen.queryByText(`page:${destination}`)).not.toBeNull());
        expect(window.location.pathname).toBe(`/${destination}`);
        expect(
          within(screen.getByRole('navigation', { name: '主导航' }))
            .getAllByRole('link')[0]
            ?.getAttribute('href'),
        ).toBe(`/${destination}`);
      }
      h.view.unmount();
      h.auth.dispose();
    }
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-14a-MENU#3] 直接打开工作台但没有权限：落第一个获准业务菜单且不请求 dashboard', async () => {
  const server = serverWithAgreements();
  await mount(server, {
    permissionsProvider: async () => ({
      isSuper: false,
      permissions: ['config.business', 'content.agreement'],
    }),
  });
  await waitFor(() => expect(window.location.pathname).toBe('/content'));
  await agreementsShown();
  expect(
    within(screen.getByRole('navigation', { name: '主导航' })).queryByRole('link', {
      name: '工作台',
    }),
  ).toBeNull();
  await settled(server);
  // Only the page's own reads: never the dashboard.
  expect([...new Set(server.log.map(({ method, path }) => `${method} ${path}`))]).toEqual([
    `GET ${AGREEMENTS}`,
  ]);
});

it('[AC-F1-14a-MENU#4] 服务端 10403 权限已撤回，跳过工作台落首个获准菜单，不重试循环', async () => {
  const server = serverWithAgreements();
  server.once(() => failure(10403, { reason: 'admin_permission_denied' }));
  await mount(server, {
    permissionsProvider: async () => ({
      isSuper: false,
      permissions: ['dashboard.view', 'content.agreement', 'config.business'],
    }),
  });
  await waitFor(() => expect(window.location.pathname).toBe('/content'));
  await agreementsShown();
  await settled(server);
  expect(server.log.map(({ path }) => path).filter((path) => path !== AGREEMENTS)).toEqual([
    ENDPOINT,
  ]);
  // The agreements are read once each, not over and over.
  const reads = server.log.filter(({ path }) => path === AGREEMENTS).map(({ search }) => search);
  expect(reads.length).toBeGreaterThan(0);
  expect(new Set(reads).size).toBe(reads.length);
  expect(within(mainElement()).queryByRole('button', { name: '重试' })).toBeNull();
});
