import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { messagesTexts } from '../../../../texts/messages.ts';
import type { InboxMessage, MessagesListData } from './format.ts';
import { MessagesPage } from './index.ts';

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  onlineManager.setOnline(true);
});

function message(code: string, title: string): InboxMessage {
  return {
    message_id: `${code}-${title}`,
    code,
    title,
    body: 'body',
    created_at: '2026-10-22T09:05:33+08:00',
    read_at: null,
    route: null,
  };
}

function pullDown(): void {
  const main = screen.getByRole('main');
  fireEvent.touchStart(main, { touches: [{ clientY: 30 }] });
  fireEvent.touchMove(main, { touches: [{ clientY: 200 }] });
  fireEvent.touchEnd(main);
}

// jsdom 没有 IntersectionObserver：「全部」下没有翻页按钮，先选一类才有【加载更多消息】。
it('断网翻页立刻报失败并放开请求锁，联网下拉刷新发出请求后可以再翻页', async () => {
  let version = 0;
  const request = vi.fn().mockImplementation(() => {
    if (!onlineManager.isOnline()) return Promise.reject(new TypeError('Failed to fetch'));
    version += 1;
    return Promise.resolve<MessagesListData>({
      items: [
        message('ORDER_TRACKED', `order ${version}`),
        message('WD_SUCCESS', `paid ${version}`),
      ],
      next_cursor: 'c1',
    });
  });
  const client = createQueryClient();
  clients.push(client);
  render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <MessagesPage />
      </ApiProvider>,
      client,
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: messagesTexts.categories.orders }));
  act(() => onlineManager.setOnline(false));
  fireEvent.click(screen.getByRole('button', { name: messagesTexts.more }));
  expect((await screen.findByRole('alert')).textContent).toBe(messagesTexts.moreFailed);
  expect(request).toHaveBeenCalledTimes(2);

  act(() => onlineManager.setOnline(true));
  pullDown();
  await screen.findByText('order 2');
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/messages', {
    params: { query: { limit: 20 } },
  });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: messagesTexts.more }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith('GET', '/v1/messages', {
      params: { query: { limit: 20, cursor: 'c1' } },
    }),
  );
  expect(await screen.findByText('order 3')).toBeTruthy();
});
