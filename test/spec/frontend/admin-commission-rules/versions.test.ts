// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  AFTER_V3,
  DRAFTER,
  PUBLISHER,
  LIST,
  MENU,
  VERSIONS,
  createServer,
  detailPath,
  detailRoute,
  error,
  v1,
  v2,
  v3,
  v4,
  v5,
  version,
} from './fixtures.ts';
import {
  B,
  FLOW_TIMEOUT,
  action,
  actions,
  cell,
  chooseStatus,
  click,
  copy,
  current,
  disabled,
  expectTime,
  listed,
  main,
  mount,
  row,
  selectedStatus,
} from './helpers.ts';

it(
  '[AC-F1-08cj-004#1] [AC-F1-08cj-004#2] [AC-F1-08cj-004#3] 列表按服务端版本渲染状态、列、备注与空值',
  async () => {
    const server = createServer();
    await mount(server);
    await listed(v4);
    const headings = row(v4).closest('table')?.tHead?.querySelectorAll('th') ?? [];
    expect([...headings].map(copy)).toEqual([
      '版本/备注',
      '状态',
      '生效时间',
      '基准版本',
      '间推',
      '起草人',
      '发布人',
      '发布时间',
      '操作',
    ]);
    expect(server.listReads()).not.toHaveLength(0);
    expect(server.listReads('published', 1, 200)).not.toHaveLength(0);
    expect(copy()).toContain('共5条');
    expect(action(main(), '新建草稿')).toBeDefined();
    for (const [item, status] of [
      [v4, '草稿'],
      [v3, '待生效'],
      [v2, '生效中'],
      [v1, '已被取代'],
      [v5, '已撤销'],
    ] as const) {
      expect(copy(cell(item, '状态'))).toBe(status);
    }
    const versionAndNote = within(cell(v4, '版本/备注'));
    expect(versionAndNote.getByText('v4')).toBeDefined();
    expect(versionAndNote.getByText('十一月调整')).toBeDefined();
    expect(copy(cell(v1, '起草人'))).toBe('系统种子');
    expect(copy(cell(v4, '起草人'))).toBe(DRAFTER);
    expect(copy(cell(v2, '发布人'))).toBe(PUBLISHER);
    expect(copy(cell(v4, '发布人'))).toBe('—');
    expect(copy(cell(v4, '发布时间'))).toBe('—');
    expect(copy(cell(v4, '基准版本'))).toBe('v3');
    expect(copy(cell(v1, '基准版本'))).toBe('—');
    expect(copy(cell(v4, '间推'))).toBe('开启');
    expectTime(cell(v4, '生效时间'), v4.effective_from);
    for (const name of ['编辑', '试算', '删除草稿']) {
      expect(action(row(v4), name)).toBeDefined();
    }
    for (const item of [v1, v2, v3, v5]) {
      expect(action(row(item), '查看')).toBeDefined();
      expect(actions(row(item), /^(编辑|试算|删除草稿)$/)).toEqual([]);
    }
    for (const item of [v1, v2, v5]) {
      expect(actions(row(item), '撤销')).toEqual([]);
    }
    expect(action(row(v3), '撤销')).toBeDefined();
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-004#4] 注入时钟超过生效时间时，仍以服务端 in_effect 派生版本状态',
  async () => {
    await mount(createServer(), { now: AFTER_V3 });
    await listed(v3);
    expect(copy(cell(v3, '状态'))).toBe('待生效');
    expect(copy(cell(v2, '状态'))).toBe('生效中');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-004#4] 没有生效版本时，已发布版本仍按待生效展示',
  async () => {
    await mount(createServer([v3]));
    await listed(v3);
    expect(copy(cell(v3, '状态'))).toBe('待生效');
    expect(copy()).toContain('暂无生效版本');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-004#5] 已发布列表超过 200 条时继续翻页读取生效版本',
  async () => {
    const historical = Array.from({ length: 200 }, (_, index) =>
      version(50 + index, {
        created_at: new Date(Date.parse(v2.created_at) + (index + 1) * 1000).toISOString(),
        effective_from: new Date(Date.parse(v2.effective_from) - (index + 1) * 1000).toISOString(),
      }),
    );
    const server = createServer([v2, ...historical]);
    await mount(server);
    await waitFor(() => {
      expect(server.listReads('published', 1, 200)).not.toHaveLength(0);
      expect(server.listReads('published', 2, 200)).not.toHaveLength(0);
      expect(server.reads(detailPath(v2))).not.toHaveLength(0);
      expect(current()).toBeDefined();
    });
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-008#1] [AC-F1-08cj-008#2] 状态查询为空时保留生效卡，重置清掉 status',
  async () => {
    const server = createServer(VERSIONS.filter((item) => item !== v5));
    await mount(server);
    await listed(v4);
    const offered = await chooseStatus('已撤销');
    expect(offered).toEqual(expect.arrayContaining(['全部', '草稿', '已发布', '已撤销']));
    await click(action(main(), '查询'));
    await waitFor(() => {
      expect(server.listReads('revoked')).not.toHaveLength(0);
      expect(copy()).toContain('当前条件下没有版本');
      expect(copy()).toContain('共0条');
      expect(current()).toBeDefined();
    });
    expect(action(main(), '重置筛选')).toBeDefined();
    const reads = server.listReads().length;
    await click(action(main(), '重置'));
    await listed(v4);
    expect(server.listReads().length).toBeGreaterThan(reads);
    expect(selectedStatus()).toContain('全部');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-008#3] 财务从第 2 页草稿详情返回后按原状态与页码查询',
  async () => {
    const newer = Array.from({ length: 20 }, (_, index) =>
      version(30 + index, {
        status: 'draft',
        created_at: new Date(Date.parse(v4.created_at) + (index + 1) * 1000).toISOString(),
        published_at: null,
        publisher_id: null,
      }),
    );
    const server = createServer([...VERSIONS, ...newer]);
    await mount(server, { account: B, browser: true });
    await listed(newer[19]!);
    await chooseStatus('草稿');
    await click(action(main(), '查询'));
    await waitFor(() => expect(copy()).toContain('共21条'));
    const next = main().querySelector<HTMLElement>(
      '[title="下一页"], [title="Next Page"], [aria-label="下一页"], .ant-pagination [title="2"]',
    );
    expect(next, '第 2 页入口').not.toBeNull();
    await click(next!);
    const draft = await listed(v4);
    expect(window.location.pathname).toBe('/commission-rules');
    const queryBeforeDetail = new URLSearchParams(window.location.search);
    expect(queryBeforeDetail.get('status')).toBe('draft');
    expect(queryBeforeDetail.get('page')).toBe('2');
    await click(action(draft, '查看'));
    await waitFor(() => expect(server.reads(detailPath(v4))).not.toHaveLength(0));
    const reads = server.listReads('draft', 2).length;
    expect(reads).toBeGreaterThan(0);
    await click(action(main(), '返回'));
    await listed(v4);
    await waitFor(() => expect(server.listReads('draft', 2).length).toBeGreaterThan(reads));
    expect(selectedStatus()).toContain('草稿');
    expect(window.location.pathname).toBe('/commission-rules');
    const returnedQuery = new URLSearchParams(window.location.search);
    expect(returnedQuery.get('status')).toBe('draft');
    expect(returnedQuery.get('page')).toBe('2');
    const activePage = main().querySelector('.ant-pagination-item-active, [aria-current="page"]');
    expect(activePage?.textContent?.trim()).toBe('2');
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-008#4] 状态参数被服务端拒绝时显示读取出错与重新加载',
  async () => {
    const server = createServer();
    server.once(
      'GET',
      LIST,
      () => error(400, 20001, { fields: ['status'] }),
      ({ query }) => query.get('status') === 'revoked',
    );
    await mount(server);
    await listed(v4);
    await chooseStatus('已撤销');
    await click(action(main(), '查询'));
    await waitFor(() => expect(action(main(), '重新加载')).toBeDefined());
    expect(server.listReads('revoked')).not.toHaveLength(0);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08cj-009#1] [AC-F1-08cj-009#2] 列表加载和出错时不能新建，重新加载会重读',
  async () => {
    const server = createServer();
    const answer = Promise.withResolvers<Response>();
    server.once(
      'GET',
      LIST,
      () => answer.promise,
      ({ query }) => !query.has('status'),
    );
    try {
      await mount(server);
      await waitFor(() => {
        expect(server.listReads()).not.toHaveLength(0);
        expect(copy()).toContain('加载中');
        expect(disabled(action(main(), '新建草稿'))).toBe(true);
      });
    } finally {
      await act(async () => answer.resolve(error(500, 50001)));
    }
    await waitFor(() => {
      expect(copy()).toContain('出了点问题，请稍后再试（4f5a6b）');
      expect(copy()).toContain('已发布的规则照常按订单付款时间选用，不受影响');
      expect(disabled(action(main(), '新建草稿'))).toBe(true);
    });
    const reads = server.listReads().length;
    await click(action(main(), '重新加载'));
    await listed(v4);
    expect(server.listReads().length).toBeGreaterThan(reads);
  },
  FLOW_TIMEOUT,
);

it.each([MENU, MENU + '/new', detailRoute(v3)])(
  '[AC-F1-08cj-009#3] 列表 operationId 在 planned 时 %s 显示占位且零请求',
  async (route) => {
    const server = createServer();
    await mount(server, { route, planned: new Set(['adminListCommissionRuleVersions']) });
    expect(copy()).toContain('功能开发中');
    expect(server.requests).toEqual([]);
  },
);
