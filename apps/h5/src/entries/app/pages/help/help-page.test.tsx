import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { createApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { t } from '../../../../shared/texts.ts';
import { helpTexts } from '../../../../texts/help.ts';
import { HelpPage } from './index.ts';
import type { HelpBridge } from './parts.tsx';
import { MemoryRouter, useNavigate } from './router.ts';

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.useRealTimers();
});

/** Past the page's five-minute staleTime. */
const AFTER_STALE_MS = 6 * 60 * 1000;

function reply(data: unknown, code = 0, status = 200): Response {
  return new Response(JSON.stringify({ code, msg: '', data, trace_id: 't' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const summary = {
  article_id: 'a',
  category: 'help',
  title: 'title a',
  version: 1,
  published_at: '2026-10-01T00:00:00Z',
};
const body = JSON.stringify({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'body a' }] }],
});

/** Fake HTTP boundary: the list holds article a; the article answers from `details` in turn. */
function fakeApi(details: (() => Response)[]) {
  const requests: URL[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    requests.push(url);
    if (url.pathname === '/v1/articles') return reply({ items: [summary], next_cursor: null });
    const next = details.shift();
    return next === undefined ? reply(null, 50001, 500) : next();
  };
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch,
  });
  return { api, requests };
}

function GoHome() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate('/help')}>
      go-home
    </button>
  );
}

const outsideApp: HelpBridge = {
  isInApp: () => false,
  has: () => null,
  call: () => Promise.reject(new Error('unexpected call')),
};

function mount(
  api: ReturnType<typeof fakeApi>['api'],
  route = '/help?article_id=a',
  bridge = outsideApp,
) {
  const client = createQueryClient();
  clients.push(client);
  return render(
    createQueryProvider(
      <ApiProvider api={api}>
        <MemoryRouter initialEntries={[route]}>
          <HelpPage bridge={bridge} />
          <GoHome />
        </MemoryRouter>
      </ApiProvider>,
      client,
    ),
  );
}

/** Loads article a, goes home, lets the cache go stale, then opens article a again. */
async function reopenAfterStale(): Promise<void> {
  const user = userEvent.setup();
  await screen.findByText('body a');
  await user.click(screen.getByRole('button', { name: 'go-home' }));
  const entry = await screen.findByRole('button', { name: 'title a' });
  vi.setSystemTime(Date.now() + AFTER_STALE_MS);
  await user.click(entry);
}

it('an article taken offline after it was cached shows the offline state, not the stale body', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const http = fakeApi([() => reply({ ...summary, body }), () => reply(null, 30701, 404)]);
  mount(http.api);
  await reopenAfterStale();
  await screen.findByText(helpTexts.notFoundTitle);
  expect(screen.queryByText('body a')).toBeNull();
  expect(screen.getByRole('button', { name: helpTexts.backHome })).toBeTruthy();
  expect(http.requests.filter((url) => url.pathname === '/v1/articles/a')).toHaveLength(2);
});

it('another failure of a stale refetch keeps the article already loaded', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const http = fakeApi([() => reply({ ...summary, body }), () => reply(null, 50001, 500)]);
  mount(http.api);
  await reopenAfterStale();
  await waitFor(() =>
    expect(http.requests.filter((url) => url.pathname === '/v1/articles/a')).toHaveLength(2),
  );
  await screen.findByText('body a');
  expect(screen.queryByText(helpTexts.notFoundTitle)).toBeNull();
});

const sections = [
  'getting_started',
  'rebate_settlement',
  'orders_claims',
  'withdraw',
  'invite',
  'account_privacy',
];

it('[AC-B4-HELP-UNIT#2] 首页筛选按钮依次显示全部和六个分类名', async () => {
  mount(fakeApi([]).api, '/help');
  await screen.findByText(summary.title);
  const group = screen.getByRole('group', { name: helpTexts.filters });
  const labels = within(group)
    .getAllByRole('button')
    .map((button) => button.textContent);
  expect(labels).toEqual(['全部', ...sections.map((key) => t(`help.section.${key}.name`))]);
});

it('[AC-B4-HELP-UNIT#3] 首页筛选组不显示分类说明', async () => {
  mount(fakeApi([]).api, '/help');
  await screen.findByText(summary.title);
  const group = screen.getByRole('group', { name: helpTexts.filters });
  for (const key of sections) {
    expect(group.textContent).not.toContain(t(`help.section.${key}.desc`));
  }
});

it('[AC-B4-HELP-UNIT#1] 分类按契约请求，分开缓存、翻页，分类出错可重试和返回全部', async () => {
  const user = userEvent.setup();
  const requests: Record<string, string>[] = [];
  const page = (title: string, next_cursor: string | null = null) =>
    reply({ items: [{ ...summary, article_id: title, title }], next_cursor });
  const replies = [
    page('全部列表', 'all-next'),
    page('提现规则', 'withdraw-next'),
    page('另一篇', 'invite-next'),
    reply(null, 50001, 500),
    page('不含任何关键词'),
    page('邀请列表第二页'),
    reply(null, 50001, 500),
    reply({ items: [], next_cursor: null }),
    page('全部第二页'),
  ];
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      requests.push(Object.fromEntries(url.searchParams));
      return replies.shift()!;
    },
  });
  mount(api, '/help');
  const tap = async (name: string) => user.click(await screen.findByRole('button', { name }));
  await screen.findByText('全部列表');
  for (const name of [
    '新手教程',
    '返利与结算',
    t('help.section.orders_claims.name'),
    '提现',
    '邀请好友',
    '账号与隐私',
  ]) {
    expect(screen.getByRole('button', { name })).toBeTruthy();
  }
  await tap('提现');
  await screen.findByText('提现规则');
  expect(screen.queryByText('全部列表')).toBeNull();
  await tap('邀请好友');
  await screen.findByText('另一篇');
  await tap('提现');
  await tap(helpTexts.loadMore);
  await screen.findByText(helpTexts.moreFailed);
  expect(screen.getByText('提现规则')).toBeTruthy();
  await tap(helpTexts.loadMore);
  await screen.findByText('不含任何关键词');
  expect(screen.queryByText(helpTexts.loadMore)).toBeNull();
  await tap('邀请好友');
  await tap(helpTexts.loadMore);
  await screen.findByText('邀请列表第二页');
  await tap('账号与隐私');
  await screen.findByText(helpTexts.loadFailedTitle);
  expect(screen.getByRole('alert').textContent).toBe(
    t('state.load_failed.title') + t('error.50001'),
  );
  await tap(helpTexts.retry);
  await screen.findByText(helpTexts.emptyTitle);
  await tap(helpTexts.all);
  await tap(helpTexts.loadMore);
  await screen.findByText('全部第二页');
  expect(screen.getByText('全部列表')).toBeTruthy();
  const all = { category: 'help', limit: '20' };
  const withdraw = { ...all, help_section: 'withdraw' };
  const invite = { ...all, help_section: 'invite' };
  const account = { ...all, help_section: 'account_privacy' };
  expect(requests).toEqual([
    all,
    withdraw,
    invite,
    { ...withdraw, cursor: 'withdraw-next' },
    { ...withdraw, cursor: 'withdraw-next' },
    { ...invite, cursor: 'invite-next' },
    account,
    account,
    { ...all, cursor: 'all-next' },
  ]);
});

it('[AC-F1-12b-HELP#23] 客服卡和文章入口沿用帮助字典', async () => {
  const bridge = {
    ...outsideApp,
    isInApp: () => true,
    has: (method: string) => (method === 'cs.open' ? method : null),
  } as unknown as HelpBridge;
  const http = fakeApi([() => reply({ ...summary, body })]);
  mount(http.api, '/help', bridge);
  await screen.findByText('title a');
  expect(screen.getByText(t('help.no_answer.title'))).toBeTruthy();
  expect(screen.getByText(t('help.no_answer.desc'))).toBeTruthy();
  expect(screen.getByRole('button', { name: t('help.contact_cs') })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'title a' }));
  expect(await screen.findByRole('button', { name: t('help.article.more_help') })).toBeTruthy();
});

it('[AC-F1-12b-HELP#41] 首页无错误码用加载失败说明，重试有原因码时只显示对应说明', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 502 }))
    .mockResolvedValueOnce(reply({ reason: 'bank_vendor' }, 50301, 503));
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch,
  });
  mount(api, '/help');
  const title = t('state.load_failed.title');
  expect((await screen.findByRole('alert')).textContent).toBe(title + t('state.load_failed.desc'));
  await userEvent.click(screen.getByRole('button', { name: t('state.retry') }));
  await screen.findByText(t('error.50301.bank_vendor'));
  expect(screen.getByRole('alert').textContent).toBe(title + t('error.50301.bank_vendor'));
  expect(fetch).toHaveBeenCalledTimes(2);
});
