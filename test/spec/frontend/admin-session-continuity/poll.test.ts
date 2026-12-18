// @vitest-environment jsdom
import { act } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import { createAdminApi } from '../../../../apps/admin/src/providers/admin-api.ts';
import { ME, NOW, TITLES, harness, signIn } from '../admin-auth/fixtures.ts';
import { createServer, exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import {
  reads,
  readsDone,
  rowsAre,
  settled,
  statusOf,
  tick,
} from '../admin-exports-filters/exports-helpers.ts';
import { MINUTE, PERMISSIONS, reminder, track } from './helpers.ts';

const POLL = 15_000;

async function openExports() {
  // The auth and page clock both read fake Date, which advances with the timers.
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  vi.setSystemTime(NOW);
  const running = exportRow('exp_ExampleRunning01', 'running', {
    created_at: new Date(NOW).toISOString(),
  });
  const server = createServer(undefined, [running]);
  const loginServer = harness('totp', {
    ...ME,
    permissions: [{ key: 'export', step_up_tier: null, step_up_operations: [] }],
  });
  const api = createAdminApi({
    baseUrl: loginServer.options.api.baseUrl,
    fetch: (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      return path.startsWith('/admin/v1/auth/') || path === PERMISSIONS
        ? loginServer.fetch(input, init)
        : server.fetch(input, init);
    },
    storage: loginServer.storage,
    clock: { now: () => Date.now() },
  });
  track(api.auth);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(() => Promise.reject(new Error('unexpected direct fetch'))),
  );
  await signIn(api.auth);
  window.history.replaceState(null, '', '/exports');
  await act(async () => {
    render(
      createAdminShell({
        router: 'browser',
        authProvider: api.auth,
        dataProvider: api.data,
        permissionsProvider: async () => (await api.loadPermissions()).snapshot,
        account: { username: ME.username, displayName: ME.username },
        environment: 'test',
        clock: { now: () => Date.now() },
        onLogout: async () => {
          await api.auth.logout({});
        },
      }),
    );
  });
  await readsDone(server, 1);
  await rowsAre([running.id]);
  expect(statusOf(running.id)).toContain('生成中');

  let elapsed = 0;
  return {
    server,
    async advanceTo(ms: number) {
      // One act per interval: the real page schedules the next reread after the previous
      // response commits. Jumping the whole half hour in one act would artificially stop it.
      while (elapsed < ms) {
        const step = Math.min(POLL, ms - elapsed);
        await tick(step);
        elapsed += step;
        await settled(server);
      }
    },
  };
}

it(
  '[AC-F1-08cs-POLL#1] 在途导出每十五秒静默重读但不续空闲，会话到期退出并停止轮询',
  { timeout: 120_000 },
  async () => {
    const h = await openExports();
    await h.advanceTo(28 * MINUTE);
    const warned = reminder() !== null;
    const rereadsAtWarning = reads(h.server).length - 1;
    await h.advanceTo(30 * MINUTE);
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
    expect(window.location.pathname).toBe('/login');
    expect(warned).toBe(true);
    expect(Math.abs(rereadsAtWarning - (28 * MINUTE) / POLL)).toBeLessThanOrEqual(1);
    const finished = reads(h.server).length;
    expect(Math.abs(finished - 1 - (30 * MINUTE) / POLL)).toBeLessThanOrEqual(1);
    expect(reminder()).toBeNull();
    await h.advanceTo(31 * MINUTE);
    expect(reads(h.server)).toHaveLength(finished);
  },
);

it(
  '[AC-F1-08cs-POLL#2] 管理员主动查询会续空闲，之后的静默重读仍不续期',
  { timeout: 120_000 },
  async () => {
    const h = await openExports();
    await h.advanceTo(20 * MINUTE);
    const before = reads(h.server).length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '查询' }));
    });
    await readsDone(h.server, before + 1);
    await h.advanceTo(30 * MINUTE);
    const pathAtOldDeadline = window.location.pathname;
    const loggedOutAtOldDeadline = screen.queryByRole('heading', { name: TITLES.credentials });
    await h.advanceTo(50 * MINUTE - 1000);
    const pathBeforeNewDeadline = window.location.pathname;
    const loggedOutBeforeNewDeadline = screen.queryByRole('heading', { name: TITLES.credentials });

    await h.advanceTo(50 * MINUTE);
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
    expect(window.location.pathname).toBe('/login');
    expect(pathAtOldDeadline).toBe('/exports');
    expect(loggedOutAtOldDeadline).toBeNull();
    expect(pathBeforeNewDeadline).toBe('/exports');
    expect(loggedOutBeforeNewDeadline).toBeNull();
  },
);
