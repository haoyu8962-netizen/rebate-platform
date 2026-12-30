import { cleanup, configure, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { createApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { guideTexts, lessons, platformLessons } from '../../../../texts/guide.ts';
import { helpActions, helpTexts, orderHelp } from '../../../../texts/help.ts';
import { HelpPage } from './help-page.tsx';
import type { HelpBridge } from './parts.tsx';
import { MemoryRouter } from './router.ts';

vi.setConfig({ testTimeout: 60_000 });
// The guide is loaded on the first tap; a cold start takes longer than the 1 s default.
configure({ asyncUtilTimeout: 10_000 });

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

function mount(native = false) {
  const calls = vi.fn(async (method: string) => {
    if (method === 'app.getConfig')
      return {
        values: {
          features: {
            platform_status: { taobao: 'maintenance', jd: 'on', pdd: 'on' },
            search_status: { taobao: 'on', jd: 'on', pdd: 'off' },
          },
        },
      };
    return { opened: false };
  });
  const bridge = {
    isInApp: () => native,
    has: (method: string) => (method === 'cs.open' ? null : method),
    call: calls,
  } as unknown as HelpBridge;
  const requests: string[] = [];
  const api = createApiClient({
    baseUrl: 'https://example.invalid',
    headers: () => ({}),
    fetch: async (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      requests.push(path);
      const list = path === '/v1/articles';
      const data = list
        ? {
            items: [
              {
                article_id: 'help-article',
                category: 'help',
                title: 'article',
                version: 1,
                published_at: '2026-10-01T00:00:00Z',
              },
            ],
            next_cursor: null,
          }
        : null;
      return new Response(
        JSON.stringify({ code: list ? 0 : 30701, data, msg: '', trace_id: 't' }),
        { status: list ? 200 : 404, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });
  const client = createQueryClient();
  clients.push(client);
  const tree = (epoch: number) =>
    createQueryProvider(
      <ApiProvider api={api}>
        <MemoryRouter initialEntries={['/help']}>
          <HelpPage key={epoch} bridge={bridge} />
        </MemoryRouter>
      </ApiProvider>,
      client,
    );
  const view = render(tree(0));
  const user = userEvent.setup();
  return {
    calls,
    remount: () => view.rerender(tree(1)),
    requests,
    tap: async (name: string) => user.click(await screen.findByRole('button', { name })),
  };
}

it('[AC-F1-12b-HELP#21] 订单未同步只做自查，其他问题可去本人订单，取消后不重发', async () => {
  const { calls, requests, tap } = mount(true);
  await screen.findByText('article');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /查询订单|找回订单|查看我的订单/ })).toBeNull();
  for (const issue of orderHelp.issues.slice(1)) {
    await tap(issue.label);
    expect(screen.getByText(issue.heading)).toBeTruthy();
    if (issue.label === '还没结算') expect(screen.getByText(/等待联盟结算/)).toBeTruthy();
  }
  await tap(helpActions.orders.label);
  await screen.findByText(helpActions.orders.path);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(calls).toHaveBeenCalledWith('nav.open', { route: 'OrderList', params: { scope: 'self' } });
  expect(requests).toEqual(['/v1/articles']);
});

it('[AC-B4-GUIDE-UNIT#1] 登录重挂保留已读编号，切课和返回目录恢复焦点', async () => {
  const { calls, tap, remount } = mount();
  await screen.findByText('article');
  expect(document.activeElement).toBe(document.body);
  await tap(helpActions.guide);
  await tap(guideTexts.begin);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: lessons[0].title }));
  expect(screen.getByText(helpActions.search.path(guideTexts.query))).toBeTruthy();
  await tap(helpActions.backGuide);
  expect(await screen.findByText(guideTexts.progress(0, 5))).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: /第 1 课，在凑狸找商品/ }),
  );
  await tap(guideTexts.resume(1));
  await tap(guideTexts.mark);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: lessons[1].title }));
  await tap(helpActions.backGuide);
  expect(await screen.findByText(guideTexts.progress(1, 5))).toBeTruthy();
  const recent = screen.getByRole('button', { name: /第 2 课.*上次阅读/ });
  expect(screen.getByText('上次').closest('button')).toBe(recent);
  expect(document.activeElement).toBe(recent);
  await tap(guideTexts.resume(2));
  remount();
  await screen.findByRole('heading', { name: lessons[1].title });
  expect(document.activeElement).toBe(document.body);
  await tap(helpActions.backGuide);
  expect(await screen.findByText(guideTexts.progress(1, 5))).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /第 2 课，看懂优惠券/ }));
  expect(screen.queryByText('上次')).toBeNull();
  await tap(guideTexts.resume(2));
  for (const item of lessons.slice(1)) {
    await screen.findByRole('heading', { name: item.title });
    await tap(item === lessons[4] ? guideTexts.finish : guideTexts.mark);
  }
  expect(await screen.findByText(guideTexts.complete)).toBeTruthy();
  expect(screen.queryByText('上次')).toBeNull();
  expect(calls).not.toHaveBeenCalled();
});

it('[AC-B4-GUIDE-UNIT#2] 按开关显示平台练习，取消留在原课，返回恢复焦点，已下线文章可回目录', async () => {
  const { calls, tap, requests } = mount(true);
  await tap(helpActions.guide);
  await tap(platformLessons[1].name);
  expect(document.activeElement).toBe(
    screen.getByRole('heading', { name: platformLessons[1].title }),
  );
  await tap(helpActions.search.label(platformLessons[1].query));
  await screen.findByText(helpActions.search.path(platformLessons[1].query));
  expect(calls).toHaveBeenCalledWith('nav.open', {
    route: 'Search',
    params: { q: platformLessons[1].query, platform: 'jd' },
  });
  expect(screen.getByRole('heading', { name: platformLessons[1].title })).toBeTruthy();
  await tap(helpActions.backGuide);
  await screen.findByText(guideTexts.chapters);
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: platformLessons[1].name }),
  );
  expect(screen.queryByText(platformLessons[0].name)).toBeNull();
  expect(screen.queryByText(platformLessons[2].name)).toBeNull();
  await tap('article');
  await screen.findByText(helpTexts.notFoundTitle);
  await tap(helpActions.backGuide);
  await waitFor(() => expect(screen.getByText(guideTexts.chapters)).toBeTruthy());
  expect(requests).toEqual(['/v1/articles', '/v1/articles/help-article']);
});

it('[AC-F1-12b-HELP#20] 没有 API 客户端时可以离线展开阅读，不调用原生', async () => {
  const call = vi.fn();
  render(
    <ApiProvider api={null}>
      <HelpPage bridge={{ isInApp: () => false, has: () => null, call }} />
    </ApiProvider>,
  );
  await screen.findByText(helpActions.manual);
  const user = userEvent.setup();
  const last = screen.getByText(new RegExp(lessons[4].title));
  await user.click(last);
  expect(last.closest('details')?.open).toBe(true);
  expect(screen.getByText(/等待联盟结算/)).toBeTruthy();
  expect(screen.getByText(/优惠券金额和券后价/).textContent).not.toContain('有效期');
  expect(call).not.toHaveBeenCalled();
});
