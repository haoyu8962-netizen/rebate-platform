// @vitest-environment jsdom
import { cleanup, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { actions, main, squash } from '../admin-fund-ledger/helpers.ts';
import { SUPER, VIEW, createServer, snapshot, type Grants } from './fixtures.ts';
import {
  CARDS,
  FLOW_TIMEOUT,
  NOT_CONNECTED,
  REFRESH,
  amounts,
  answered,
  hasCard,
  mount,
  shown,
} from './helpers.ts';

async function noticeShown(): Promise<void> {
  await waitFor(() => expect(squash(main().textContent)).toContain(squash(NOT_CONNECTED)));
}
/** The sidebar links named 「报表」. */
function menuLinks(): HTMLAnchorElement[] {
  const links = document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="主导航"] a');
  return [...links].filter((link) => squash(link.textContent) === '报表');
}

/** withdraw.review alone could read the withdrawal list; the page still does not ask for it. */
const WITHOUT_VIEW: readonly (readonly [string, Grants])[] = [
  ['没有任何权限点', []],
  ['持提现审核、打款与录入权限', ['withdraw.review', 'payout.execute', 'fund.cash_entry']],
];

it.each(WITHOUT_VIEW)(
  '[AC-F1-08gb#15] 没有 fund.view 的账号（%s）：报表页只有「转链与成交漏斗、Agent 看板尚未接入。」，不渲染资金看板与【刷新】，两个接口零请求',
  async (_, grants) => {
    const server = await mount(createServer(), snapshot(grants));
    await noticeShown();
    expect(within(main()).queryAllByRole('heading', { name: '报表' })).toHaveLength(1);
    for (const title of CARDS) expect(hasCard(title), title).toBe(false);
    expect(shown()).not.toContain('资金看板');
    expect(amounts(shown())).toEqual([]);
    expect(actions(main(), REFRESH)).toEqual([]);
    expect(server.log).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#16] 只持 fund.view 与超管都看到标题「报表」、「资金看板」四张卡，以及漏斗与 Agent 看板尚未接入那一句；没有指向这两张看板的链接，也没有图表',
  async () => {
    for (const account of [snapshot(VIEW), SUPER]) {
      const server = await mount(createServer(), account);
      await answered(server, 1);
      await noticeShown();
      expect(within(main()).queryAllByRole('heading', { name: '报表' })).toHaveLength(1);
      expect(shown()).toContain('资金看板');
      for (const title of CARDS) expect(hasCard(title), title).toBe(true);
      const boards = [...main().querySelectorAll('a')].filter((link) =>
        /漏斗|agent|grafana|看板/i.test(`${link.textContent} ${link.getAttribute('href')}`),
      );
      expect(boards, 'no link to a board that is not there').toEqual([]);
      expect(main().querySelectorAll('canvas, [class*="chart"]')).toHaveLength(0);
      cleanup();
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08gb#17] 「报表」菜单照旧登录即可见、地址 /reports，侧栏不再标未接入；没有任何权限点与持 fund.view 的账号一样',
  async () => {
    for (const grants of [[], VIEW]) {
      await mount(createServer(), snapshot(grants));
      await waitFor(() => expect(menuLinks()).toHaveLength(1));
      const [link] = menuLinks();
      expect(link!.getAttribute('href')).toBe('/reports');
      expect(link!.getAttribute('aria-current')).toBe('page');
      expect(`${link!.title} ${link!.getAttribute('aria-label') ?? ''}`).not.toMatch(/未接入/);
      cleanup();
    }
  },
  FLOW_TIMEOUT,
);
