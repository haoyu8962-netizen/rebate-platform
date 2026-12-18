// @vitest-environment jsdom
import { act } from 'react';
import { screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ME, harness, ok } from '../admin-auth/fixtures.ts';
import { click } from '../admin-auth-qr/helpers.ts';
import { detailPath, samples } from '../admin-withdrawals/fixtures.ts';
import { expectPage, expire, login, mount, unmount } from './helpers.ts';

const SEARCH = '?user_id=c1000001-0000-4000-8000-000000000001';
const LEDGER = `/ledger${SEARCH}`;

async function enterLedger(): Promise<void> {
  mount(harness(), LEDGER);
  await login();
  await expectPage('ledger', SEARCH);
  expect(screen.queryByText('page:withdrawals')).toBeNull();
}

it('[AC-F1-08cs-RETURN#1] 登录后恢复有权访问的非默认菜单地址和查询串，也恢复详情地址', async () => {
  await enterLedger();
  unmount();

  const item = samples()[0]!;
  const h = harness();
  h.queue(detailPath(item.withdrawal_id), () => ok(item));
  const detail = `/withdrawals/${item.withdrawal_id}`;
  mount(h, detail);
  await login();
  await waitFor(() => expect(window.location.pathname).toBe(detail));
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: item.out_biz_no })).not.toBeNull(),
  );
  expect(screen.queryByText('page:withdrawals')).toBeNull();
});

it('[AC-F1-08cs-RETURN#2] 会话结束后同账号登录恢复原地址，换账号按新权限落页', async () => {
  const me = { ...ME };
  const h = mount(harness('totp', me));
  await login();
  await expectPage('withdrawals');
  // Simulate opening a new browser history entry while the shell is mounted.
  await act(async () => {
    window.history.pushState(null, '', LEDGER);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expectPage('ledger', SEARCH);
  await expire(h.auth);
  await login();
  await expectPage('ledger', SEARCH);

  await expire(h.auth);
  Object.assign(me, {
    admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b02',
    username: 'example-other-admin',
    permissions: [{ key: 'user.list', step_up_tier: null, step_up_operations: [] }],
  } satisfies Partial<typeof ME>);
  await login(me.username);
  await expectPage('users');
  expect(screen.queryByText('page:ledger')).toBeNull();
});

it(
  '[AC-F1-08cs-RETURN#3] 默认、登录、无权、未知及畸形地址均安全落到默认菜单',
  { timeout: 120_000 },
  async () => {
    await enterLedger();
    unmount();

    const origin = window.location.origin;
    for (const address of [
      '/',
      '/login?x=1',
      '/example-missing-page',
      '/users',
      '//evil.example/x',
      // Even if stripping leading slashes would match a permitted menu, reject this spelling.
      '//ledger',
      '/https://evil.example/',
      '/https:%2F%2Fevil.example',
      '/%2F%2Fevil.example',
      '/%5Cevil.example',
      // A literal slash followed by a backslash is normalized to // by the URL parser.
    ]) {
      mount(harness(), address);
      await login();
      await expectPage('withdrawals');
      expect(window.location.origin, address).toBe(origin);
      expect(screen.queryByText('page:users')).toBeNull();
      expect(screen.queryByText('page:ledger')).toBeNull();
      unmount();
    }

    // A signed-out OAuth callback offers 去登录. Even an account with union permission must
    // land on its default menu afterwards, without returning to the callback.
    mount(
      harness('totp', {
        ...ME,
        permissions: [
          ...ME.permissions,
          { key: 'union.account_auth', step_up_tier: null, step_up_operations: [] },
        ],
      }),
      '/unions/oauth-callback?state=example-state&code=example-code',
    );
    await click('去登录');
    await login();
    await expectPage('withdrawals');
    expect(window.location.origin).toBe(origin);
  },
);
