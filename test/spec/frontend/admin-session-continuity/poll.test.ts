// @vitest-environment jsdom
import { act } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import { createAdminApi } from '../../../../apps/admin/src/providers/admin-api.ts';
import { ME, NOW, TITLES, harness, signIn } from '../admin-auth/fixtures.ts';
import {
  DONE_PATCH,
  PAGE_SIZE,
  createServer,
  exportRow,
  ids,
  listQuery,
  series,
  update,
  type ExportRow,
} from '../admin-exports-filters/exports-fixtures.ts';
import {
  chooseTab,
  nextPage,
  reads,
  readsDone,
  rowsAre,
  settled,
  statusOf,
  tick,
} from '../admin-exports-filters/exports-helpers.ts';
import { MINUTE, PERMISSIONS, reminder, track } from './helpers.ts';

const POLL = 15_000;

async function openExports(tasks?: ExportRow[]) {
  // The auth and page clock both read fake Date, which advances with the timers.
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  vi.setSystemTime(NOW);
  const running = exportRow('exp_ExampleRunning01', 'running', {
    created_at: new Date(NOW).toISOString(),
  });
  const initialTasks = tasks ?? [running];
  const server = createServer(undefined, initialTasks);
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
  await rowsAre(ids(initialTasks.slice(0, Number(PAGE_SIZE))));
  expect(statusOf(initialTasks[0]!.id)).toContain('生成中');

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
    const warnedAtOldDeadline = reminder() !== null;
    await h.advanceTo(48 * MINUTE);
    const warnedAtNewReminder = reminder() !== null;
    await h.advanceTo(50 * MINUTE - 1000);
    const pathBeforeNewDeadline = window.location.pathname;
    const loggedOutBeforeNewDeadline = screen.queryByRole('heading', { name: TITLES.credentials });

    await h.advanceTo(50 * MINUTE);
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
    expect(window.location.pathname).toBe('/login');
    expect(pathAtOldDeadline).toBe('/exports');
    expect(loggedOutAtOldDeadline).toBeNull();
    expect(warnedAtOldDeadline).toBe(false);
    expect(warnedAtNewReminder).toBe(true);
    expect(pathBeforeNewDeadline).toBe('/exports');
    expect(loggedOutBeforeNewDeadline).toBeNull();
  },
);

it(
  '[AC-F1-08cs-POLL#3] 静默重读发现当前页已空而退回末页时，两次读取均不续空闲',
  { timeout: 120_000 },
  async () => {
    const tasks = series('exp_ExamplePageRun', Number(PAGE_SIZE) + 1, 'running', {
      created_at: new Date(NOW).toISOString(),
    });
    const firstPage = ids(tasks.slice(0, Number(PAGE_SIZE)));
    const lastRow = tasks[tasks.length - 1]!;
    const pageOne = listQuery({ status: 'running' });
    const pageTwo = listQuery({ page: '2', status: 'running' });
    const h = await openExports(tasks);
    await chooseTab(h.server, '生成中');
    await h.advanceTo(MINUTE);
    await nextPage(h.server);
    await rowsAre([lastRow.id]);
    expect(statusOf(lastRow.id)).toContain('生成中');
    expect(reads(h.server).at(-1)).toEqual(pageTwo);
    // The page turn is the last operator action. Its successful read sets the idle deadline.
    const lastAction = Date.now() - NOW;
    const afterTurn = reads(h.server).length;

    await h.advanceTo(lastAction + 10 * MINUTE);
    const beforeBack = reads(h.server).length;
    update(h.server, lastRow.id, DONE_PATCH);
    await h.advanceTo(lastAction + 10 * MINUTE + POLL);
    await rowsAre(firstPage);
    expect(reads(h.server).slice(beforeBack)).toEqual([pageTwo, pageOne]);
    const afterBack = reads(h.server).length;

    await h.advanceTo(lastAction + 30 * MINUTE - 1000);
    const pathBeforeDeadline = window.location.pathname;
    await h.advanceTo(lastAction + 30 * MINUTE);
    expect(screen.queryByRole('heading', { name: TITLES.credentials })).not.toBeNull();
    expect(window.location.pathname).toBe('/login');
    expect(pathBeforeDeadline).toBe('/exports');
    expect(Math.abs(beforeBack - afterTurn - (10 * MINUTE) / POLL)).toBeLessThanOrEqual(1);
    const finished = reads(h.server).length;
    expect(Math.abs(finished - afterBack - (20 * MINUTE - POLL) / POLL)).toBeLessThanOrEqual(1);
    const ongoingReads = reads(h.server).slice(afterBack);
    expect(ongoingReads.every((query) => query.page === '1')).toBe(true);
    expect(reminder()).toBeNull();
    await h.advanceTo(lastAction + 31 * MINUTE);
    expect(reads(h.server)).toHaveLength(finished);
  },
);
