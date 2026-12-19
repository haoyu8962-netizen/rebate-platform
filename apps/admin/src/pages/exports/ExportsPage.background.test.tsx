// Which list reads of 导出记录 are background requests (F1-08cs): the timed reread and the read of
// the page it goes back to are; everything the operator starts is not.
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAdminShell } from '../../App.tsx';
import { createDataProvider, isBackgroundRequest } from '../../providers/data/index.ts';
import { exportsTexts as t } from '../../texts/exports.ts';
import { PAGE_SIZE, POLL_MS, type ExportRow } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const START = Date.parse('2026-10-20T02:00:00Z');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function running(id: string): ExportRow {
  return {
    id,
    resource: 'audit_logs',
    filters_summary: `审计记录 ${id}`,
    masked: true,
    created_by: 'adm_0000000000000001',
    created_by_name: '运营甲',
    created_at: '2026-10-19T01:20:00Z',
    status: 'running',
    progress: 40,
    failure_reason: null,
    file_name: null,
    row_count: null,
    expires_at: null,
  };
}

it('[AC-F1-08cs-UNIT#15] only the silent rereads of 导出记录, page back included, are background requests', async () => {
  // As in ExportsPage.test.tsx: Testing Library drives the faked timers while it waits.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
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
  const first = Array.from({ length: PAGE_SIZE }, (_, i) =>
    running(`exp_B1${String(i).padStart(2, '0')}w8Rt5Ym1Zx7N`),
  );
  const lone = running('exp_B2zzw8Rt5Ym1Zx7N');
  let loneDone = false;
  const sent: { page: string | null; background: boolean }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const page = new URL(String(input)).searchParams.get('page');
    sent.push({ page, background: isBackgroundRequest(init) });
    const items = page === '2' ? (loneDone ? [] : [lone]) : first;
    const total = loneDone ? PAGE_SIZE : PAGE_SIZE + 1;
    return Promise.resolve(
      Response.json({
        code: 0,
        msg: '',
        data: { items, page: Number(page), page_size: PAGE_SIZE, total },
        trace_id: 't',
      }),
    );
  };
  render(
    createAdminShell({
      router: 'memory',
      permissionsProvider: async () => ({ isSuper: true, permissions: [] }),
      account: { username: 'ops-yi', displayName: 'ops-yi' },
      environment: 'test',
      onLogout: () => {},
      initialRoute: { menuId: 'exports' },
      clock: { now: () => START },
      dataProvider: createDataProvider({
        baseUrl: 'https://admin.example.test',
        fetch,
        getToken: () => 'admin-token',
        onError: () => {},
      }),
    }),
  );
  await waitFor(() => expect(screen.getByText(first[0]!.id)).toBeTruthy());
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(screen.getByText(lone.id)).toBeTruthy());
  expect(sent.map((one) => one.background)).toEqual(sent.map(() => false));

  loneDone = true;
  const before = sent.length;
  act(() => {
    vi.advanceTimersByTime(POLL_MS);
  });
  await waitFor(() => expect(screen.getByText(first[0]!.id)).toBeTruthy());
  expect(sent.slice(before, before + 2)).toEqual([
    { page: '2', background: true },
    { page: '1', background: true },
  ]);

  const beforeQuery = sent.length;
  fireEvent.click(screen.getByRole('button', { name: t.filters.submit }));
  expect(sent.slice(beforeQuery)).toEqual([{ page: '1', background: false }]);
});
