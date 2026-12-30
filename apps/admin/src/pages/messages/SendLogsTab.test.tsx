// The send log's default window: read from the page's clock, and again on a reset past midnight.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { messagesTexts } from '../../texts/messages.ts';
import { MessagesPage } from './MessagesPage.tsx';
import { LIST_URL } from './model.ts';
import { SEND_LOGS_URL } from './send-logs-model.ts';
import { SendLogsTab } from './SendLogsTab.tsx';

vi.setConfig({ testTimeout: 60_000 });

const shared = componentsTexts.listState;
const NAME = messagesTexts.tabs.logs;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('[AC-F1-10q-UNIT#8] 页面开着过了零点，【重置条件】与【重置】都按当时重算最近 7 天，不算筛选过、不写进网址', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T10:00:00+08:00'));
  window.history.replaceState(null, '', '/?log_status=failed');
  const queries: unknown[] = [];
  const custom = async ({ query }: { query?: unknown }) => {
    queries.push(query);
    return { data: { items: [], page: 1, page_size: 20, total: 0 } };
  };
  render(
    <MemoryRouter>
      <Refine dataProvider={{ default: { custom } } as never} options={{ disableTelemetry: true }}>
        <SendLogsTab items={[]} canRead linkUser={false} restoreScroll={false} />
      </Refine>
    </MemoryRouter>,
  );
  const resetEmpty = await screen.findByRole('button', { name: shared.resetFilters });
  expect(queries.at(-1)).toMatchObject({ status: 'failed', to: '2026-12-29T16:00:00.000Z' });

  const press = async (button: HTMLElement, now: string, window7: object) => {
    clock.mockReturnValue(Date.parse(now));
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: 1, page_size: 20, ...window7 }));
    expect(await screen.findByText(shared.empty(NAME))).toBeTruthy();
    expect(screen.queryByRole('button', { name: shared.resetFilters })).toBeNull();
    expect(window.location.search).toBe('');
  };
  await press(resetEmpty, '2026-12-30T09:00:00+08:00', {
    from: '2026-12-23T16:00:00.000Z',
    to: '2026-12-30T16:00:00.000Z',
  });
  await press(
    screen.getByRole('button', { name: componentsTexts.filterBar.reset }),
    '2026-12-31T09:00:00+08:00',
    { from: '2026-12-24T16:00:00.000Z', to: '2026-12-31T16:00:00.000Z' },
  );
});

it('[AC-F1-10q-UNIT#10] 进页与【重置】都按页面注入的时钟算默认时间，不另读系统时间', async () => {
  // The system clock is a year off: a window read from it would show.
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-12-29T10:00:00+08:00'));
  let now = Date.parse('2026-12-29T23:55:00+08:00');
  window.history.replaceState(null, '', '/?tab=logs');
  const queries: unknown[] = [];
  const custom = async ({ url, query }: { url: string; query?: unknown }) => {
    if (url === LIST_URL) return { data: { items: [] } };
    if (url !== SEND_LOGS_URL) return { data: { verify_phone_masked: null } };
    queries.push(query);
    return { data: { items: [], page: 1, page_size: 20, total: 0 } };
  };
  render(
    <MemoryRouter>
      <Refine dataProvider={{ default: { custom } } as never} options={{ disableTelemetry: true }}>
        <MessagesPage access={{ can: () => true } as never} clock={{ now: () => now }} />
      </Refine>
    </MemoryRouter>,
  );
  const reset = await screen.findByRole('button', { name: componentsTexts.filterBar.reset });
  await waitFor(() =>
    expect(queries).toEqual([
      {
        page: 1,
        page_size: 20,
        from: '2026-12-22T16:00:00.000Z',
        to: '2026-12-29T16:00:00.000Z',
      },
    ]),
  );
  now = Date.parse('2026-12-30T00:05:00+08:00');
  await act(async () => {
    fireEvent.click(reset);
  });
  await waitFor(() =>
    expect(queries.at(-1)).toMatchObject({
      from: '2026-12-23T16:00:00.000Z',
      to: '2026-12-30T16:00:00.000Z',
    }),
  );
});
