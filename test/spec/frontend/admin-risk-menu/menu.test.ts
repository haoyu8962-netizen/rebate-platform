// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { APPEALS } from '../admin-console-complete/risk-stubs.ts';
import { BASE_URL, LIST, TARGET, createServer } from '../admin-risk-rules/fixtures.ts';
import { FLOW_TIMEOUT, click, loaded, mainElement, settled } from '../admin-risk-rules/helpers.ts';
import { mountAt, unmountPage } from '../admin-route-status-param/helpers.ts';

async function openShell(address: string, permissions: string[]) {
  const server = createServer();
  await mountAt(address, server, { isSuper: false, permissions }, BASE_URL);
  const sidebar = await waitFor(() => {
    const nav = screen.queryByRole('navigation', { name: '主导航' });
    expect(nav).not.toBeNull();
    return within(nav!);
  });
  return { server, sidebar };
}

it(
  '[AC-F1-10fb#1] 只持 config.risk 时点击侧栏风控只加载一次规则清单，不展示或请求申诉',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server, sidebar } = await openShell('/', ['config.risk']);
    const link = sidebar.queryByRole('link', { name: '风控' });
    expect(link?.getAttribute('href')).toBe('/risk');
    expect(server.requests('GET', LIST)).toHaveLength(0);
    await click(link!);
    await loaded();
    await settled(server);
    expect(window.location.pathname).toBe('/risk');
    const main = within(mainElement());
    expect(main.queryByRole('table')?.textContent ?? '').toContain(TARGET);
    expect(main.queryByRole('tab', { name: /申诉/ })).toBeNull();
    expect(server.requests('GET', LIST)).toHaveLength(1);
    expect(server.requests('GET', APPEALS)).toHaveLength(0);
  },
);

it(
  '[AC-F1-10fb#2] 只持 config.risk 时直接打开 /risk 留在原地址并显示规则清单',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = await openShell('/risk', ['config.risk']);
    await settled(server);
    expect(window.location.pathname).toBe('/risk');
    await loaded();
    expect(within(mainElement()).queryByRole('table')?.textContent ?? '').toContain(TARGET);
    expect(server.requests('GET', LIST)).toHaveLength(1);
  },
);

it(
  '[AC-F1-10fb#3] 同持 config.risk 和 config.general 可见两个菜单，仅有其他配置权限时不可见风控',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { sidebar } = await openShell('/', ['config.risk', 'config.general']);
    expect(sidebar.queryByRole('link', { name: '配置中心' })).not.toBeNull();
    expect(sidebar.queryByRole('link', { name: '风控' })).not.toBeNull();

    for (const permission of ['config.general', 'config.business']) {
      unmountPage();
      const restricted = await openShell('/risk', [permission]);
      await settled(restricted.server);
      expect(restricted.sidebar.queryByRole('link', { name: '风控' }), permission).toBeNull();
      expect(restricted.server.requests('GET', LIST), permission).toHaveLength(0);
    }
  },
);
