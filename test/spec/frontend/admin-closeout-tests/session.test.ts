// @vitest-environment jsdom
import { act, createElement } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ME, NOW, TITLES, harness, ok } from '../admin-auth/fixtures.ts';
import {
  MINUTE,
  PERMISSIONS,
  expectPage,
  login,
  mount,
  reminder,
  expire,
  track,
  unmount,
} from '../admin-session-continuity/helpers.ts';

import { createAdminShell, returnTargetOf } from '../../../../apps/admin/src/App.tsx';
import {
  createAccessControl,
  permissionsFromMe,
} from '../../../../apps/admin/src/providers/access-control/index.ts';
import { findMenuItem, selectAdminMenuGroups } from '../../../../apps/admin/src/resources/index.ts';
import { click } from '../admin-auth-qr/helpers.ts';
import { createServer, exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import * as exportsUi from '../admin-exports-filters/exports-helpers.ts';

async function signedIn() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  const h = mount();
  await login();
  await expectPage('withdrawals');
  let elapsed = 0;
  return {
    ...h,
    async advanceTo(ms: number) {
      await act(async () => {
        h.setNow(NOW + ms);
        await vi.advanceTimersByTimeAsync(ms - elapsed);
      });
      elapsed = ms;
    },
  };
}

async function expectLoggedOut(): Promise<void> {
  await waitFor(() => expect(window.location.pathname).toBe('/login'));
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
  expect(screen.queryByText('page:withdrawals')).toBeNull();
  expect(reminder()).toBeNull();
}

async function keepActive(h: Awaited<ReturnType<typeof signedIn>>): Promise<void> {
  for (let minute = 20; minute < 480; minute += 20) {
    await h.advanceTo(minute * MINUTE);
    await act(async () => h.auth.recordSuccessfulRequest());
  }
}

it('[AC-F1-08cza-SESSION#1] 空闲到期前一秒仍登录，到期才退出', { timeout: 120_000 }, async () => {
  const h = await signedIn();
  await h.advanceTo(30 * MINUTE - 1000);
  await expectPage('withdrawals');
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).toBeNull();
  await h.advanceTo(30 * MINUTE);
  await expectLoggedOut();
});

it('[AC-F1-08cza-SESSION#2] 满时限前一秒仍登录，到期才退出', { timeout: 120_000 }, async () => {
  const h = await signedIn();
  await keepActive(h);
  await h.advanceTo(480 * MINUTE - 1000);
  await expectPage('withdrawals');
  expect(screen.queryByRole('heading', { name: TITLES.credentials })).toBeNull();
  await h.advanceTo(480 * MINUTE);
  await expectLoggedOut();
});

it('[AC-F1-08cza-SESSION#3] 导出主动查询后仍每十五秒静默读取', { timeout: 120_000 }, async () => {
  const task = exportRow('exp_CloseoutRunning01', 'running', {
    created_at: new Date(NOW).toISOString(),
  });
  const server = createServer(undefined, [task]);
  await exportsUi.mount(server, { fakeTimers: true });
  await exportsUi.readsDone(server, 1);
  await exportsUi.rowsAre([task.id]);
  await exportsUi.query(server);
  const count = exportsUi.reads(server).length;
  for (let cycle = 1; cycle <= 2; cycle += 1) {
    await exportsUi.tick(14_999);
    expect(exportsUi.statusOf(task.id)).toContain('生成中');
    expect(exportsUi.reads(server)).toHaveLength(count + cycle - 1);
    await exportsUi.tick(1);
    await exportsUi.readsDone(server, count + cycle);
    expect(exportsUi.reads(server)).toHaveLength(count + cycle);
  }
});

function back(pathname: string, permissions: string[], search = '') {
  const account = { isSuper: false, permissions };
  return returnTargetOf(
    { pathname, search },
    selectAdminMenuGroups(account),
    createAccessControl(account),
  );
}

it('[AC-F1-08cza-SESSION#4] 原地址有字面反斜杠时拒绝回跳', async () => {
  const permissions = ['fund.view'];
  expect(back('/audit-logs/example', permissions)).toBe('/audit-logs/example');
  expect(back('/audit-logs/example\\x', permissions)).toBeUndefined();
  expect(back('/withdrawals/example\\x', permissions)).toBeUndefined();
  expect(back('/withdrawals\\x', permissions)).toBeUndefined();
  // Browser history normalizes literal backslashes. Keep the raw spelling in a memory entry
  // so the actual login flow receives the same address as the direct rule above.
  const h = harness();
  const auth = track(h.create());
  render(
    createAdminShell({
      router: 'memory',
      initialRoute: { menuId: 'withdrawals\\x' },
      authProvider: auth,
      account: { username: 'example-admin', displayName: 'example-admin' },
      environment: 'test',
      permissionsProvider: async () => permissionsFromMe(ME),
      onLogout: async () => {
        await auth.logout({});
      },
      renderPage: (id) => createElement('div', null, `page:${id}`),
    }),
  );
  await login();
  await waitFor(() => expect(screen.queryByText('page:withdrawals')).not.toBeNull());
});

it('[AC-F1-08cza-SESSION#5] 只读坏账核销也能回到调账页', () => {
  expect(back('/adjustments', ['fund.writeoff'], '?tab=writeoffs')).toBe(
    '/adjustments?tab=writeoffs',
  );
});

it('[AC-F1-08cza-SESSION#6] 菜单可见但不能读平台资金台账时拒绝回跳', () => {
  const account = { isSuper: false, permissions: ['fund.cash_entry'] };
  const groups = selectAdminMenuGroups(account);
  expect(findMenuItem(groups, 'fund-ledger')).toBeDefined();
  expect(
    returnTargetOf({ pathname: '/fund-ledger', search: '' }, groups, createAccessControl(account)),
  ).toBeUndefined();
});

it('[AC-F1-08cza-SESSION#7] 落页前主动退出清除原地址', { timeout: 120_000 }, async () => {
  const h = harness();
  const gate = Promise.withResolvers<Response>();
  h.queue(PERMISSIONS, () => gate.promise);
  mount(h, '/ledger');
  try {
    await login();
    await waitFor(() =>
      expect(h.requests.some((request) => request.path === PERMISSIONS)).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: '退出' })).not.toBeNull());
    expect(screen.queryByText('page:ledger')).toBeNull();
    await click('退出');
    await expectLoggedOut();
  } finally {
    await act(async () => gate.resolve(ok(ME)));
  }
  await login();
  await expectPage('withdrawals');
});

function mountMarked(h: ReturnType<typeof harness>, address: string, mark: object): void {
  const auth = track(h.create());
  window.history.replaceState({ adminList: mark }, '', address);
  render(
    createAdminShell({
      authProvider: auth,
      environment: 'test',
      router: 'browser',
      account: { username: 'example-admin', displayName: 'example-admin' },
      permissionsProvider: async () => {
        const me = await auth.getIdentity();
        return me === null ? { isSuper: false, permissions: [] } : permissionsFromMe(me);
      },
      onLogout: async () => {
        await auth.logout({});
      },
      renderPage: (id) => createElement('div', null, `page:${id}`),
    }),
  );
}

it('[AC-F1-08cza-SESSION#8] 仅回到原地址时恢复列表标记', { timeout: 120_000 }, async () => {
  const address = '/ledger?page=2';
  const mark = { path: '/ledger', search: '?page=2', scroll: 120 };
  mountMarked(harness(), address, mark);
  await login();
  await expectPage('ledger', '?page=2');
  expect(window.history.state).toHaveProperty('adminList', mark);
  unmount();

  const me = {
    ...ME,
    permissions: [{ key: 'user.list', step_up_tier: null, step_up_operations: [] }],
  };
  mountMarked(harness('totp', me), address, mark);
  await login();
  await expectPage('users');
  expect(window.history.state).not.toHaveProperty('adminList');
});

const reasons = ['没有操作', '最长时限', '登录已失效'] as const;
it.each(reasons)(
  '[AC-F1-08cza-SESSION#9] 退出说明只包含本种原因：%s',
  { timeout: 120_000 },
  async (reason) => {
    const h = await signedIn();
    if (reason === '没有操作') await h.advanceTo(30 * MINUTE);
    else if (reason === '最长时限') {
      await keepActive(h);
      await h.advanceTo(480 * MINUTE);
    } else await expire(h.auth);
    await expectLoggedOut();
    const notes = screen
      .getAllByRole('note')
      .map((note) => note.textContent)
      .join('');
    expect(notes).toContain(reason);
    for (const other of reasons.filter((value) => value !== reason)) {
      expect(notes).not.toContain(other);
    }
  },
);
