/// <reference types="@vitest/browser-playwright" />
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createAdminShell } from '../../../../apps/admin/src/App.tsx';
import type { AdminAuthProvider } from '../../../../apps/admin/src/providers/auth/index.ts';
import { createDataProvider } from '../../../../apps/admin/src/providers/data/index.ts';
import { harness, signIn } from '../admin-auth/fixtures.ts';
import {
  ADJ,
  ADJUST_GRANTS,
  BASE_URL,
  COLUMN,
  createServer,
  snapshot,
} from '../admin-adjustments-readonly/fixtures.ts';

let root: Root | undefined;
let auth: AdminAuthProvider | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
  auth?.dispose();
  auth = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

it(
  '[AC-F1-08cr-BROWSER#1] 1280 宽调账单首屏完整显示首行创建时间到秒，整格在表格可视区域内且不被操作列遮挡',
  { timeout: 120_000 },
  async () => {
    await page.viewport(1280, 800);
    const server = createServer({ permissions: ADJUST_GRANTS });
    auth = harness().create();
    await signIn(auth);
    window.history.replaceState(null, '', '/adjustments');
    const container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    root.render(
      createAdminShell({
        router: 'browser',
        authProvider: auth,
        permissionsProvider: async () => snapshot(server.permissions),
        account: { username: 'fin-adjust', displayName: '财务' },
        environment: 'test',
        onLogout: () => {},
        dataProvider: createDataProvider({
          baseUrl: BASE_URL,
          fetch: server.fetch,
          getToken: () => 'example-admin-token',
          onError: () => {},
        }),
      }),
    );

    const main = page.getByRole('main');
    const row = main.getByRole('row').filter({ hasText: ADJ.prefilled });
    await expect.element(row, { timeout: 10_000 }).toBeVisible();
    const table = main.getByRole('table');
    await expect.element(table).toBeVisible();
    const header = table.element().querySelector('thead tr');
    expect(header, '调账单表格有列标题').not.toBeNull();
    const titles = Array.from(header!.children, (cell) => (cell.textContent ?? '').trim());
    const cells = Array.from(row.element().children);
    const created = cells[titles.indexOf(COLUMN.created)];
    const actions = cells[titles.indexOf('操作')];
    expect(created, '首行有创建时间格').toBeDefined();
    expect(actions, '首行有操作格').toBeDefined();
    expect((created!.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe('2026-12-01 02:00:00');

    const tableArea =
      table.element().closest('.ant-table-content, .ant-table-body') ??
      table.element().closest('.ant-table');
    expect(tableArea, '调账单表格可视区域').not.toBeNull();
    const visible = tableArea!.getBoundingClientRect();
    const createdRect = created!.getBoundingClientRect();
    const actionsRect = actions!.getBoundingClientRect();
    const right = Math.min(
      visible.right,
      main.element().getBoundingClientRect().right,
      document.documentElement.clientWidth,
    );
    expect(createdRect.left, '创建时间整格从可视区域内开始').toBeGreaterThanOrEqual(visible.left);
    expect(createdRect.right, '创建时间整格右边界在可视区域内').toBeLessThanOrEqual(right);
    expect(
      Math.min(createdRect.right, actionsRect.right) - Math.max(createdRect.left, actionsRect.left),
      '创建时间与操作格在水平方向不重叠',
    ).toBeLessThanOrEqual(0);

    expect(created!.classList.contains('ant-table-cell-ellipsis')).toBe(false);
    for (const element of [created!, ...created!.querySelectorAll('*')]) {
      expect(getComputedStyle(element).textOverflow, '创建时间不可省略显示').not.toBe('ellipsis');
    }
    expect(created!.scrollWidth, '创建时间格没有被隐藏的横向溢出').toBeLessThanOrEqual(
      created!.clientWidth,
    );

    const style = getComputedStyle(created!);
    const contentLeft =
      createdRect.left +
      Number.parseFloat(style.borderLeftWidth) +
      Number.parseFloat(style.paddingLeft);
    const contentRight =
      createdRect.right -
      Number.parseFloat(style.borderRightWidth) -
      Number.parseFloat(style.paddingRight);
    const walker = document.createTreeWalker(created!, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node.textContent?.trim() === '') continue;
      range.selectNodeContents(node);
      const textRect = range.getBoundingClientRect();
      expect(textRect.width, '创建时间文字实际可见').toBeGreaterThan(0);
      expect(textRect.left, '创建时间文字左边界在格子内容区内').toBeGreaterThanOrEqual(
        contentLeft - 1,
      );
      expect(textRect.right, '创建时间文字右边界在格子内容区内').toBeLessThanOrEqual(
        contentRight + 1,
      );
    }
  },
);
