// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { NUMBER, OID, createServer as orders } from '../admin-orders/orders-fixtures.ts';
import {
  FLOW_TIMEOUT,
  OPS,
  click,
  mainElement,
  mount,
  planned,
  recorder,
  routes,
  settled,
} from '../admin-planned/kit.ts';
import { ORDER, USER, WITHDRAWAL, createServer } from '../admin-search/search-fixtures.ts';
import { key, options, submit } from '../admin-search/search-helpers.ts';
import { ID, NO, createServer as withdrawals } from '../admin-withdrawals/fixtures.ts';

it(
  '[AC-F1-08czl#4] 搜索未上线时顶栏没有搜索框，也不请求搜索接口',
  async () => {
    const server = recorder(createServer().fetch);
    const { directFetch } = await mount({
      route: '/orders',
      planned: planned(OPS.search),
      fetch: server.fetch,
      renderPage: () => createElement('p', null, '订单查询'),
    });
    await waitFor(() => expect(mainElement().textContent).toContain('订单查询'));
    await settled(server);
    const banner = within(screen.getByRole('banner'));
    expect(server.log).toHaveLength(0);
    expect(directFetch).not.toHaveBeenCalled();
    expect(banner.queryByRole('search')).toBeNull();
    expect(banner.queryAllByRole('textbox')).toHaveLength(0);
    expect(banner.queryAllByRole('searchbox')).toHaveLength(0);
  },
  FLOW_TIMEOUT,
);

const targets = [
  {
    title: '订单详情',
    hit: { ...ORDER, id: OID, summary: `订单 ${NUMBER}` },
    number: NUMBER,
    route: `/orders/${OID}`,
  },
  {
    title: '提现单详情',
    hit: { ...WITHDRAWAL, id: ID.pending, summary: `提现单 ${NO.pending}` },
    number: NO.pending,
    route: `/withdrawals/${ID.pending}`,
  },
];

it.each(targets.flatMap((target) => ['点击', '回车'].map((by) => ({ ...target, by }))))(
  '[AC-F1-08czl#4] $by 打开 $title，地址和唯一一次详情读取都指向所选记录',
  async ({ title, hit, number, route, by }) => {
    const search = createServer({ items: [USER, hit], truncated: false });
    const server = recorder(
      routes([
        [/^\/admin\/v1\/search$/, search.fetch],
        [/^\/admin\/v1\/withdrawals\//, withdrawals().fetch],
        [/^\/admin\/v1\/order/, orders().fetch],
      ]),
    );
    await mount({ route: '/orders', fetch: server.fetch });
    await submit(number);
    const entries = await options();
    expect(entries).toHaveLength(2);
    expect(entries[1]!.textContent).toContain(number);
    await settled(server);
    expect(server.hits('GET', `/admin/v1${route}`)).toHaveLength(0);
    if (by === '点击') await click(entries[1]!);
    else {
      await key('{ArrowDown}');
      expect(entries[1]!.getAttribute('aria-selected')).toBe('true');
      await key('{Enter}');
    }
    await settled(server);
    expect(window.location.pathname).toBe(route);
    expect(server.hits('GET', /^\/admin\/v1\/(orders|withdrawals)\//)).toEqual([
      { method: 'GET', path: `/admin/v1${route}` },
    ]);
    expect(search.log).toHaveLength(1);
    expect(search.log[0]).toMatchObject({ method: 'GET', query: { q: number } });
    expect(screen.getByRole('navigation', { name: '面包屑' }).textContent).toContain(title);
    await waitFor(() => expect(mainElement().textContent).toContain(number));
  },
  FLOW_TIMEOUT,
);
