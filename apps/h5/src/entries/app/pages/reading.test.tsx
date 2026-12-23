import { cleanup, fireEvent, waitFor, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../shared/query.ts';
import { ledgerTexts } from '../../../texts/ledger.ts';
import { messagesText, messagesTexts } from '../../../texts/messages.ts';
import { noticesTexts } from '../../../texts/notices.ts';
import { MemoryRouter } from './help/router.ts';
import { LedgerPage } from './ledger/index.ts';
import { MessagesPage } from './messages/index.ts';
import { NoticePage } from './notices/index.ts';

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});
function mount(page: ReactElement, items: unknown[], detail?: unknown) {
  const request = vi.fn(async (_method: string, path: string) =>
    path === '/v1/articles/{article_id}' ? detail : { items, next_cursor: null },
  );
  const client = createQueryClient();
  clients.push(client);
  render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <MemoryRouter>{page}</MemoryRouter>
      </ApiProvider>,
      client,
    ),
  );
  return request;
}

it('余额流水定位已加载会计月后聚焦标题，不改筛选也不另取数据', async () => {
  const user = userEvent.setup();
  const request = mount(
    <LedgerPage />,
    ['2026-10-12', '2026-09-24'].map((accounting_date) => ({
      accounting_date,
      ledger_type: 'REBATE_CREDIT',
      amount_fen: 100,
      balance_after_fen: 100,
      sub_type: null,
      link_type: null,
      link_id: null,
      masked: false,
    })),
  );
  await user.click(await screen.findByRole('button', { name: ledgerTexts.jump }));
  const month = ledgerTexts.month('2026', '9');
  await user.click(screen.getByRole('button', { name: month }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: month }));
  expect(request).toHaveBeenCalledTimes(1);
});

it('[AC-B4-MESSAGES-UNIT#1] 筛选不触发已读，汇总和全部已读覆盖所有类别', async () => {
  const user = userEvent.setup();
  const request = mount(
    <MessagesPage />,
    ['ORDER_TRACKED', 'WD_SUCCESS'].map((code, index) => ({
      code,
      message_id: String(index),
      title: code,
      body: 'body',
      route: null,
      read_at: index === 0 ? '2026-10-12T00:01:00Z' : null,
      created_at: '2026-10-12T00:00:00Z',
    })),
  );
  await user.click(await screen.findByRole('button', { name: messagesTexts.categories.orders }));
  expect(screen.getByText('ORDER_TRACKED')).toBeTruthy();
  expect(screen.getByText(messagesTexts.unreadCount(1, false))).toBeTruthy();
  expect(screen.queryByText('WD_SUCCESS')).toBeNull();
  const action = screen.getByRole('button', { name: '全部已读（所有类别）' });
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(action);
  expect(request).toHaveBeenLastCalledWith('POST', '/v1/messages/read', { body: { all: true } });
  await screen.findByText(messagesTexts.unreadCount(0, false));
  await user.click(screen.getByRole('button', { name: messagesTexts.categories.all }));
  expect(screen.getByText('WD_SUCCESS')).toBeTruthy();
  expect(screen.getByText(messagesTexts.unreadCount(0, false))).toBeTruthy();
  expect(screen.getByRole('button', { name: messagesText('messages.read_all') })).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

it('从列表打开公告后可回原列表，不重复拉取', async () => {
  const user = userEvent.setup();
  const item = {
    article_id: 'a',
    title: 'Notice A',
    category: 'notice',
    notice: { text: 'summary' },
    published_at: '2026-10-01T00:00:00+08:00',
  };
  const detail = {
    ...item,
    body: JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'detail' }] }],
    }),
  };
  const request = mount(<NoticePage />, [item], detail);
  await user.click(await screen.findByRole('button', { name: item.title }));
  await screen.findByText('detail');
  await user.click(screen.getByRole('button', { name: noticesTexts.backToList }));
  expect(await screen.findByText('summary')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

it('[AC-B4-MESSAGES-UNIT#3] 刷新移除当前分类后，再翻页仍展示全部，未读按已加载范围统计', async () => {
  const user = userEvent.setup();
  let end!: () => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        end = () =>
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  const item = (code: string) => ({
    code,
    message_id: code,
    title: code,
    body: 'body',
    route: null,
    created_at: '2026-10-12T00:00:00Z',
    read_at: '2026-10-12T00:00:01Z',
  });
  const first = { items: [item('ORDER_TRACKED'), item('WD_SUCCESS')], next_cursor: 'later' };
  const second = { items: [{ ...item('RISK_STATE_CHANGED'), read_at: null }], next_cursor: null };
  const request = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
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
  await screen.findByText('已加载的消息均已读');
  end();
  await user.click(await screen.findByRole('button', { name: messagesTexts.categories.account }));
  expect(screen.queryByText('ORDER_TRACKED')).toBeNull();
  const page = screen.getByRole('main');
  fireEvent.touchStart(page, { touches: [{ clientY: 10 }] });
  fireEvent.touchMove(page, { touches: [{ clientY: 100 }] });
  fireEvent.touchEnd(page);
  await screen.findByText('已加载的消息均已读');
  const all = () => screen.getByRole('button', { name: messagesTexts.categories.all });
  expect(all().getAttribute('aria-pressed')).toBe('true');
  end();
  await screen.findByText('RISK_STATE_CHANGED');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  expect(all().getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('ORDER_TRACKED')).toBeTruthy();
});
