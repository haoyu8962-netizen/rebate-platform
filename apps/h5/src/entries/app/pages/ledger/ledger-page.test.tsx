import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { createApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { t } from '../../../../shared/texts.ts';
import { ledgerTexts } from '../../../../texts/ledger.ts';
import { LedgerPage } from './index.ts';

// 单元测试：HTTP 边界用假的 fetch（不联网、不 listen），哨兵用可手动触发的 IntersectionObserver。

const clients: ReturnType<typeof createQueryClient>[] = [];
const observers = new Set<FakeObserver>();

class FakeObserver {
  readonly targets = new Set<Element>();
  readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    observers.add(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.targets.clear();
    observers.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  observers.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

function reply(data: unknown, code = 0, status = 200): Response {
  return new Response(JSON.stringify({ code, msg: '', data, trace_id: 't' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function entry(amountFen: number) {
  return {
    ledger_type: 'REBATE_CREDIT',
    sub_type: null,
    amount_fen: amountFen,
    accounting_date: '2026-10-12',
    link_type: null,
    link_id: null,
    masked: false,
    balance_after_fen: 100_000,
  };
}

function page(amountFen: number, next: string | null = null) {
  return reply({ items: [entry(amountFen)], next_cursor: next });
}

/** 记录每个请求，并统计同一时间最多有几个请求在途。 */
function fakeApi(handler: (url: URL, count: number) => Response | Promise<Response>) {
  const requests: URL[] = [];
  let open = 0;
  let maxOpen = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    requests.push(url);
    open += 1;
    maxOpen = Math.max(maxOpen, open);
    try {
      return await handler(url, requests.length);
    } finally {
      open -= 1;
    }
  };
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch,
  });
  return {
    api,
    requests,
    maxOpen: () => maxOpen,
  };
}

function mount(api: ReturnType<typeof fakeApi>['api']) {
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  const client = createQueryClient();
  clients.push(client);
  return render(
    createQueryProvider(
      <ApiProvider api={api}>
        <LedgerPage />
      </ApiProvider>,
      client,
    ),
  );
}

function pullDown(): void {
  const main = screen.getByRole('main');
  act(() => {
    fireEvent.touchStart(main, { touches: [{ identifier: 1, clientX: 100, clientY: 30 }] });
    fireEvent.touchMove(main, { touches: [{ identifier: 1, clientX: 100, clientY: 200 }] });
    fireEvent.touchEnd(main, { touches: [] });
  });
}

function reachBottom(): void {
  act(() => {
    for (const observer of observers) {
      observer.callback(
        Array.from(
          observer.targets,
          (target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry,
        ),
        observer as unknown as IntersectionObserver,
      );
    }
  });
}

it('a failed pull-to-refresh keeps the loaded rows, shows an alert and retries once on demand', async () => {
  const http = fakeApi((_url, count) => {
    if (count === 1) return page(101);
    if (count === 2) return reply(null, 50001, 500);
    return page(202);
  });
  mount(http.api);
  await screen.findByText(/1\.01/);
  expect(screen.queryByRole('alert')).toBeNull();

  pullDown();
  expect((await screen.findByRole('alert')).textContent).toBe(ledgerTexts.refreshFailed);
  expect(screen.getByText(/1\.01/)).toBeTruthy();
  expect(http.requests).toHaveLength(2);

  fireEvent.click(screen.getByRole('button', { name: ledgerTexts.retry }));
  await screen.findByText(/2\.02/);
  expect(http.requests).toHaveLength(3);
  expect(http.requests[2]!.searchParams.has('cursor')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('a refresh answering 10405 shows the 10405 text and is never replayed automatically', async () => {
  const http = fakeApi((_url, count) => (count === 1 ? page(101) : reply(null, 10405, 403)));
  mount(http.api);
  await screen.findByText(/1\.01/);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  pullDown();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(screen.getByRole('alert').textContent).toBe(t('error.10405'));
  expect(screen.getByText(/1\.01/)).toBeTruthy();
  expect(screen.getByRole('button', { name: ledgerTexts.retry })).toBeTruthy();
  expect(http.requests).toHaveLength(2);
});

/** 模拟手机断网再恢复（TanStack 的 onlineManager 恢复时会触发 refetchOnReconnect）。 */
async function dropAndRestoreNetwork(): Promise<void> {
  await act(async () => {
    onlineManager.setOnline(false);
    await Promise.resolve();
  });
  await act(async () => {
    onlineManager.setOnline(true);
    await vi.advanceTimersByTimeAsync(10_000);
  });
}

it('after a refresh answers 10405, going offline and back online sends no new request', async () => {
  const http = fakeApi((_url, count) => (count === 1 ? page(101) : reply(null, 10405, 403)));
  mount(http.api);
  await screen.findByText(/1\.01/);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  pullDown();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(screen.getByRole('alert').textContent).toBe(t('error.10405'));
  expect(http.requests).toHaveLength(2);

  await dropAndRestoreNetwork();
  expect(http.requests).toHaveLength(2);
  expect(screen.getByRole('alert').textContent).toBe(t('error.10405'));
});

it('after the first page answers 10405, going offline and back online sends no new request', async () => {
  const http = fakeApi(() => reply(null, 10405, 403));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  mount(http.api);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(http.requests).toHaveLength(1);

  await dropAndRestoreNetwork();
  expect(http.requests).toHaveLength(1);
});

it('a refresh while the next page is in flight waits for it, so only one request is ever open', async () => {
  const more = Promise.withResolvers<Response>();
  const http = fakeApi((url, count) => {
    if (url.searchParams.has('cursor')) return more.promise;
    return count === 1 ? page(101, 'c1') : page(303);
  });
  mount(http.api);
  await screen.findByText(/1\.01/);

  reachBottom();
  await waitFor(() => expect(http.requests).toHaveLength(2));
  pullDown();
  pullDown();
  await act(async () => {});
  expect(http.requests).toHaveLength(2);

  await act(async () => {
    more.resolve(page(202));
  });
  await screen.findByText(/3\.03/);
  await act(async () => {});
  expect(http.requests).toHaveLength(3);
  expect(http.requests[2]!.searchParams.has('cursor')).toBe(false);
  expect(http.maxOpen()).toBe(1);
  expect(screen.queryByText(/2\.02/)).toBeNull();
});

it('reaching the bottom during a refresh does not start a next-page request', async () => {
  const refresh = Promise.withResolvers<Response>();
  const http = fakeApi((_url, count) => (count === 1 ? page(101, 'c1') : refresh.promise));
  mount(http.api);
  await screen.findByText(/1\.01/);

  pullDown();
  await waitFor(() => expect(http.requests).toHaveLength(2));
  reachBottom();
  await act(async () => {});
  expect(http.requests).toHaveLength(2);
  await act(async () => {
    refresh.resolve(page(404));
  });
  await screen.findByText(/4\.04/);
  expect(http.maxOpen()).toBe(1);
});

it('[AC-B4-08-LEDGER-UNIT#6] 行内重试成功保留翻页失败栏，触底不重发，手动重试才能继续', async () => {
  const http = fakeApi((_url, count) => {
    if (count === 1) {
      return reply({
        items: [{ ...entry(101), amount_fen: null, balance_after_fen: null }],
        next_cursor: 'second',
      });
    }
    if (count === 2) return reply(null, 50001, 500);
    if (count === 3) return page(101, 'second');
    return page(202);
  });
  mount(http.api);
  const retry = await screen.findByRole('button', { name: ledgerTexts.retry });
  reachBottom();
  expect((await screen.findByRole('alert')).textContent).toBe(t('state.load_failed.title'));
  fireEvent.click(retry);
  await screen.findByText(/1\.01/);
  reachBottom();
  await act(async () => {});
  expect(http.requests.map((url) => url.searchParams.get('cursor'))).toEqual([
    null,
    'second',
    null,
  ]);
  expect(screen.getByRole('alert').textContent).toBe(t('state.load_failed.title'));
  fireEvent.click(screen.getByRole('button', { name: ledgerTexts.retry }));
  await screen.findByText(/2\.02/);
  expect(http.requests[3]?.searchParams.get('cursor')).toBe('second');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-F1-12b-LEDGER#14] 下拉刷新禁用加载更早，失败后移除按钮和继续加载的提示', async () => {
  const refresh = Promise.withResolvers<Response>();
  const http = fakeApi((_url, count) => (count === 1 ? page(101, 'c1') : refresh.promise));
  mount(http.api);
  fireEvent.click(await screen.findByRole('button', { name: ledgerTexts.filters.self }));
  const earlier = () => screen.queryByRole('button', { name: ledgerTexts.loadEarlier });
  expect(earlier()?.hasAttribute('disabled')).toBe(false);
  expect(screen.getByText(ledgerTexts.partial)).toBeTruthy();
  pullDown();
  expect(earlier()?.hasAttribute('disabled')).toBe(true);
  refresh.resolve(reply(null, 50001, 500));
  await screen.findByText(ledgerTexts.refreshFailed);
  expect(earlier()).toBeNull();
  expect(screen.queryByText(ledgerTexts.partial)).toBeNull();
  expect(screen.getByText('+¥1.01')).toBeTruthy();
});

it('[AC-F1-12b-LEDGER#15] 两次骨架各播报一次，翻页失败只显示标题和重试，刷新中禁用重试', async () => {
  const first = Promise.withResolvers<Response>();
  const more = Promise.withResolvers<Response>();
  const refresh = Promise.withResolvers<Response>();
  const http = fakeApi((_url, count) => [first, more, refresh][count - 1]!.promise);
  mount(http.api);
  const loading = () => screen.queryAllByText(t('state.loading'));
  expect(loading()).toHaveLength(1);
  first.resolve(page(101, 'c1'));
  await screen.findByText('+¥1.01');
  expect(loading()).toHaveLength(0);
  reachBottom();
  await waitFor(() => expect(loading()).toHaveLength(1));
  more.resolve(reply(null, 50001, 500));
  const retry = await screen.findByRole('button', { name: t('state.retry') });
  expect(loading()).toHaveLength(0);
  expect(screen.getByRole('alert').textContent).toBe(t('state.load_failed.title'));
  expect(screen.queryByText(t('state.load_failed.desc'))).toBeNull();
  expect(retry.hasAttribute('disabled')).toBe(false);
  pullDown();
  expect(retry.hasAttribute('disabled')).toBe(true);
  refresh.resolve(page(202));
  await screen.findByText('+¥2.02');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-F1-12c-LEDGER#6] 邀请入账用返利强调色，当天会计日与说明同一行', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-10-11T16:00:00Z'));
  const item = { ...entry(101), ledger_type: 'REFERRAL_CREDIT', sub_type: 'DIRECT', masked: true };
  mount(fakeApi(() => reply({ items: [item], next_cursor: null })).api);
  const amount = await screen.findByText('+¥1.01');
  expect(amount.classList.contains('text-couli-rebate-text')).toBe(true);
  expect(screen.getByText(`${ledgerTexts.referralHint} · 10-12`)).toBeTruthy();
});

it('断网加载更早立刻报失败并放开请求锁，联网下拉刷新发出请求后可以再加载更早', async () => {
  const http = fakeApi((_url, count) => {
    if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
    return page(count === 1 ? 101 : 202, 'c1');
  });
  mount(http.api);
  fireEvent.click(await screen.findByRole('button', { name: ledgerTexts.filters.self }));
  act(() => onlineManager.setOnline(false));
  fireEvent.click(screen.getByRole('button', { name: ledgerTexts.loadEarlier }));
  expect((await screen.findByRole('alert')).textContent).toBe(t('state.load_failed.title'));
  expect(http.requests).toHaveLength(2);

  act(() => onlineManager.setOnline(true));
  pullDown();
  await screen.findByText('+¥2.02');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: ledgerTexts.loadEarlier }));
  await waitFor(() => expect(http.requests).toHaveLength(4));
  expect(http.requests.map((url) => url.searchParams.get('cursor'))).toEqual([
    null,
    'c1',
    null,
    'c1',
  ]);
  await waitFor(() => expect(screen.getAllByText('+¥2.02')).toHaveLength(2));
});
