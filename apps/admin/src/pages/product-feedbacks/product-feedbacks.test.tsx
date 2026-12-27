// @vitest-environment jsdom
// Product feedback: shown only with its permission, and the conditions as the request sends them.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { selectAdminMenuGroups } from '../../resources/index.ts';
import { agentTracesTexts } from '../../texts/agent-traces.ts';
import { productFeedbacksTexts as t } from '../../texts/product-feedbacks.ts';
import { AgentTracesPage } from '../agent-traces/index.ts';
import { NO_FILTERS, addressOf, queryOf, startOf, windowValid } from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

const ROW = {
  id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c01',
  platform: 'jd',
  product_key: 'jd:100',
  item_ref: null,
  link_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c02',
  shown_final_price_fen: 12345,
  shown_rebate_fen: null,
  quoted_at: '2026-12-01T02:00:00Z',
  reason: 'price',
  note: '实际更贵',
  user_id: null,
  created_at: '2026-12-01T02:05:00Z',
};
let paths: string[] = [];
const server: typeof globalThis.fetch = async (input) => {
  const { pathname } = new URL(String(input));
  paths.push(pathname);
  const items = pathname.endsWith('/product-feedbacks') ? [ROW] : [];
  return Response.json({
    code: 0,
    msg: '',
    data: { items, page: 1, page_size: 20, total: items.length },
    trace_id: 't',
  });
};

beforeEach(() => {
  paths = [];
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
  vi.unstubAllGlobals();
});

function mount(...points: string[]) {
  render(
    <MemoryRouter initialEntries={['/agent-traces']}>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: server,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <AgentTracesPage access={{ can: (point: string) => points.includes(point) } as never} />
      </Refine>
    </MemoryRouter>,
  );
}

it('[F1-10m-OPS-UNIT#22] 有反馈权限才有页签，打开后显示原因、说明、当时价格与访客', async () => {
  mount('agent.trace');
  expect(screen.queryByRole('tab', { name: agentTracesTexts.tabs.feedbacks })).toBeNull();
  cleanup();
  mount('agent.trace', 'feedback.view');
  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: agentTracesTexts.tabs.feedbacks }));
  });
  expect(await screen.findByText('实际更贵')).toBeTruthy();
  for (const text of [t.reasons['price']!, t.guest, t.noRebate, '¥123.45'])
    expect(screen.getByText(text)).toBeTruthy();
  expect(paths.filter((path) => path === '/admin/v1/product-feedbacks')).toHaveLength(1);
});

it('[F1-10m-OPS-UNIT#23] 条件按北京时间提交，写进网址后能原样读回，时间倒置不查询', () => {
  const filters = {
    platform: 'jd',
    reason: 'rebate',
    from: '2026-12-01 00:00:00',
    to: '2026-12-02 00:00:00',
  };
  expect(queryOf(filters, 2)).toEqual({
    page: 2,
    page_size: 20,
    platform: 'jd',
    reason: 'rebate',
    from: '2026-12-01T00:00:00+08:00',
    // The second picked is included; the server leaves out `to` itself.
    to: '2026-12-01T16:00:01.000Z',
  });
  expect(startOf(addressOf(filters, 2) as Record<string, string>, ['jd'])).toEqual({
    filters,
    page: 2,
  });
  expect(startOf({ fb_platform: 'x', fb_from: 'y' }, ['jd'])).toEqual({
    filters: NO_FILTERS,
    page: 1,
  });
  expect(windowValid({ from: filters.to, to: filters.from })).toBe(false);
});

it('[F1-10m-REVIEW-UNIT#4] 只有反馈权限的账号：菜单里有入口，进来直接是商品反馈，不出现读不了的页签', async () => {
  const menus = selectAdminMenuGroups({ isSuper: false, permissions: ['feedback.view'] });
  expect(menus.flatMap(({ items }) => items.map(({ id }) => String(id)))).toContain('agent-traces');
  mount('feedback.view');
  expect(await screen.findByText('实际更贵')).toBeTruthy();
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    agentTracesTexts.tabs.feedbacks,
  ]);
});
