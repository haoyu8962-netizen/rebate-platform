// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  LIST,
  MENU,
  V4_RULES,
  VERSIONS,
  createServer,
  detailPath,
  detailRoute,
  error,
  v3,
  v4,
} from './fixtures.ts';
import {
  A,
  B,
  C,
  S,
  FLOW_TIMEOUT,
  FORBIDDEN,
  action,
  actions,
  click,
  copy,
  disabled,
  listed,
  main,
  matrix,
  mount,
  pending,
  row,
} from './helpers.ts';

function percentage(bp: number): string {
  return Math.floor(bp / 100) + '.' + String(bp % 100).padStart(2, '0') + '%';
}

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

it('[AC-F1-08cj-002#3] 有菜单权限的账号收到 10403 也看到整页权限提示', async () => {
  const server = createServer();
  server.once(
    'GET',
    LIST,
    () => error(403, 10403, { reason: 'admin_permission_denied' }),
    ({ query }) => !query.has('status'),
  );
  await mount(server);
  await waitFor(() => expect(copy()).toContain(FORBIDDEN));
  expect(action(main(), '回到工作台')).toBeDefined();
  expect(server.listReads()).not.toHaveLength(0);
});

it(
  '[AC-F1-08cj-003#1] [AC-F1-08cj-003#2] [AC-F1-08cj-003#3] [AC-F1-08cj-003#5] 财务只能查看列表、待生效条和草稿详情',
  async () => {
    const server = createServer();
    await mount(server, { account: B });
    await listed(v4);
    for (const item of VERSIONS) {
      const line = row(item);
      expect(action(line, '查看')).toBeDefined();
      expect(actions(line, /^(编辑|试算|删除草稿|撤销)$/)).toEqual([]);
    }
    expect(actions(main(), /^(新建草稿|编辑|试算|删除草稿|撤销)$/)).toEqual([]);
    expect(action(pending(), '查看')).toBeDefined();
    expect(actions(pending(), '撤销')).toEqual([]);
    await click(action(row(v4), '查看'));
    await waitFor(() => {
      expect(server.reads(detailPath(v4))).not.toHaveLength(0);
      expect(copy()).toContain('草稿');
      matrix(main());
    });
    const rows = matrix(main());
    const header = rows[0]!.closest('table')?.tHead;
    const headings = [...(header?.querySelectorAll('th') ?? [])].map(copy);
    const platformNames = { taobao: '淘宝', jd: '京东', pdd: '拼多多' };
    const orderNames = { self: '自购', share: '分享' };
    for (const rule of V4_RULES) {
      const platform = platformNames[rule.platform];
      const order = orderNames[rule.order_type];
      const matching = rows.filter(
        (line) => copy(line).includes(platform) && copy(line).includes(order),
      );
      expect(matching, platform + order).toHaveLength(1);
      const levelLabel = new RegExp('\\b' + rule.level + '\\b');
      const column = headings.findIndex((heading) => levelLabel.test(heading));
      expect(column, rule.level).toBeGreaterThanOrEqual(0);
      const ratios = matching[0]!.cells[column];
      expect(ratios, platform + order + rule.level).toBeDefined();
      const shown = copy(ratios).match(/(?:本人|直推|间推)\d+\.\d{2}%/g);
      expect(shown, platform + order + rule.level).toHaveLength(3);
      expect(shown, platform + order + rule.level).toEqual(
        expect.arrayContaining([
          '本人' + percentage(rule.r_own_bp),
          '直推' + percentage(rule.r_direct_bp),
          '间推' + percentage(rule.r_indirect_bp),
        ]),
      );
    }
    expect([...main().querySelectorAll('tr')].map(copy)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^淘宝12\.34%/),
        expect.stringMatching(/^京东5\.00%/),
        expect.stringMatching(/^拼多多0\.05%/),
      ]),
    );
    expect(main().querySelector('input, textarea, [contenteditable="true"]')).toBeNull();
    expect(server.requests.some(({ path }) => path.endsWith('/validation'))).toBe(false);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it.each([
  ['超管', S],
  [
    '同时有业务配置与资金查看权限的账号',
    { isSuper: false, permissions: ['config.business', 'fund.view'] },
  ],
] as const)(
  '[AC-F1-08cj-003#1] %s 可以使用列表的草稿和撤销操作',
  async (_name, account) => {
    await mount(createServer(), { account });
    await listed(v4);
    for (const control of [
      action(main(), '新建草稿'),
      action(row(v4), '编辑'),
      action(row(v4), '试算'),
      action(row(v4), '删除草稿'),
      action(row(v3), '撤销'),
    ]) {
      expect(disabled(control)).toBe(false);
    }
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-003#4] 只读账号直接打开新建地址时能返回版本列表',
  async () => {
    const server = createServer();
    await mount(server, { account: B, route: MENU + '/new' });
    expect(copy()).toContain('当前账号只能查看分佣规则，没有编辑权限');
    await click(action(main(), '回版本列表'));
    await listed(v4);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-039#1] planned 写操作的按钮禁用、带提示并且点击不提交',
  async () => {
    const server = createServer();
    await mount(server, {
      planned: new Set(['adminRevokeCommissionRuleVersion', 'adminDeleteCommissionRuleDraft']),
    });
    await listed(v4);
    for (const button of [
      action(row(v3), '撤销'),
      action(pending(), '撤销'),
      action(row(v4), '删除草稿'),
    ]) {
      expect(disabled(button)).toBe(true);
      expect([button.title, button.getAttribute('aria-description')]).toContain('功能开发中');
      await click(button);
    }
    expect(within(document.body).queryAllByRole('dialog')).toEqual([]);
    expect(server.writes()).toEqual([]);
  },
  FLOW_TIMEOUT,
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
