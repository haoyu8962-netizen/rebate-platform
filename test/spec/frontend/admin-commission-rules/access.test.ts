// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  OWN,
  editable,
  fill,
  saveButton,
  saved,
  submit,
} from '../admin-commission-rules-save/page.ts';
import { rulesServer } from '../admin-commission-rules-save/server.ts';
import { MENU, createServer, detailRoute, v3, v4 } from './fixtures.ts';
import { A, B, C, S, FLOW_TIMEOUT, FORBIDDEN, action, copy, main, mount } from './helpers.ts';

it(
  '[AC-F1-08cj-001#1] [AC-F1-08cj-001#2] 规则发布者、财务和超管有分佣规则菜单，运营没有',
  async () => {
    for (const account of [A, S, C, B]) {
      const view = await mount(createServer(), { account, route: 'reports' });
      const nav = within(document.body).getByRole('navigation', { name: '主导航' });
      const scope = within(nav);
      if (account === C) {
        expect(scope.queryByRole('link', { name: '分佣规则' })).toBeNull();
        expect(scope.getByRole('link', { name: '首页配置' })).toBeDefined();
      } else {
        const heading = scope.queryByRole('heading', { name: '规则与配置' });
        expect(heading).not.toBeNull();
        const group = heading!.closest('.ant-menu-item-group, [role="group"]');
        expect(group?.contains(scope.queryByRole('link', { name: '分佣规则' }))).toBe(true);
      }
      view.unmount();
    }
  },
  FLOW_TIMEOUT,
);

it.each([MENU, MENU + '/new', detailRoute(v4)])(
  '[AC-F1-08cj-002#1] [AC-F1-08cj-002#2] 无权限直接进入 %s 时整页拒绝且不读取',
  async (route) => {
    const server = createServer();
    await mount(server, { account: C, route });
    expect(copy()).toContain(FORBIDDEN);
    expect(action(main(), '回到工作台')).toBeDefined();
    expect(server.requests).toEqual([]);
  },
);

it('[AC-F1-08cj-039#2] planned 详情接口在版本子页显示占位并且零请求', async () => {
  const server = createServer();
  await mount(server, {
    route: detailRoute(v3),
    planned: new Set(['adminGetCommissionRuleVersion']),
  });
  expect(copy()).toContain('功能开发中');
  expect(server.requests).toEqual([]);
});

it.each([
  ['超管', S],
  ['兼有两项权限', { isSuper: false, permissions: ['config.business', 'fund.view'] }],
] as const)(
  '[AC-F1-08czn-014#2] %s 可以直接修改并保存比例',
  async (_, account) => {
    const server = rulesServer();
    await mount(server, { account });
    editable(OWN, '22.78');
    expect(saveButton()).toBeDefined();
    await fill('34.56');
    await submit();
    await saved(server);
    editable(OWN, '34.56');
  },
  FLOW_TIMEOUT,
);
