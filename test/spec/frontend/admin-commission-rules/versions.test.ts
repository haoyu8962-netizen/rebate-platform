// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { MENU, createServer, detailRoute, v3 } from './fixtures.ts';
import { copy, mount } from './helpers.ts';

it.each([MENU, MENU + '/new', detailRoute(v3)])(
  '[AC-F1-08cj-009#3] 列表 operationId 在 planned 时 %s 显示占位且零请求',
  async (route) => {
    const server = createServer();
    await mount(server, { route, planned: new Set(['adminListCommissionRuleVersions']) });
    expect(copy()).toContain('功能开发中');
    expect(server.requests).toEqual([]);
  },
);
