// @vitest-environment jsdom
import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loaded, mount, row, settled } from '../admin-kill-switches/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-B3-03v#1][BR-AI-14][BR-AI-21] 路由只读行指明由运维切换已评测路由或回退无模型，不承诺页面可直接操作', async () => {
  const { server } = await mount();
  await loaded();
  const route = row('agent.model_route');
  const copy = route.textContent ?? '';
  expect(copy).toContain('demo_primary');
  expect(copy).toMatch(/只读|不可.*修改|不.*支持.*修改/u);
  // 权限列也可能单独含「运维」。只在说明所在的单元格核对执行人和已评测限制。
  const impact = within(route).getByRole('cell', { name: /无模型|不调用模型/u }).textContent ?? '';
  expect(impact).toMatch(/运维|值班人员|\bops\b/iu);
  expect(impact).toMatch(/已(?:通过)?评测|评测(?:已)?通过|通过评测|评估通过/u);
  expect(impact).not.toContain('可切换为备用模型，或无模型降级');
  for (const role of ['button', 'switch', 'combobox']) {
    for (const element of within(route).queryAllByRole(role)) {
      expect(element.matches(':disabled, [aria-disabled="true"]')).toBe(true);
    }
  }
  await settled(server);
  expect(server.requests('PUT')).toEqual([]);
});
