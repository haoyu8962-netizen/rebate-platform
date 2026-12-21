// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ordersTexts as t } from '../../../../apps/admin/src/texts/orders.ts';
import { ROUTE, createServer, detail, type Detail } from '../admin-orders/orders-fixtures.ts';
import { FLOW_TIMEOUT, loaded, mount, section } from '../admin-orders/orders-helpers.ts';

const names = vi.hoisted(() => ({
  detail: '测试详情场景',
  search: '测试搜索场景',
}));

vi.mock('../../../../contracts/texts.admin.default.json', () => ({
  default: {
    texts: Object.fromEntries(
      Object.entries(names).map(([code, name]) => [`admin_dict.scene.${code}`, name]),
    ),
  },
}));

it(
  '[AC-F1-08czb-SCENE#2] 订单详情转链记录场景列主文字是字典名，同格保留编码，未知场景只显示编码',
  async () => {
    const logs: Detail['link_logs'] = [
      { at: '2026-10-07T01:05:02+08:00', event: 'open', scene: 'detail' },
      { at: '2026-10-07T01:04:02+08:00', event: 'convert', scene: 'search' },
      {
        at: '2026-10-07T01:03:02+08:00',
        event: 'convert',
        scene: 'example_scene' as Detail['link_logs'][number]['scene'],
      },
    ];
    await mount(createServer(undefined, detail({ link_logs: logs })), ROUTE);
    await loaded();
    const scope = within(section(t.detail.links.title));
    const index = scope
      .getAllByRole('columnheader')
      .findIndex((header) => header.textContent?.trim() === t.detail.links.scene);
    expect(index, '场景列').toBeGreaterThanOrEqual(0);
    const cells = scope.queryAllByRole('row').flatMap((entry) => {
      const cell = within(entry).queryAllByRole('cell')[index];
      return cell === undefined ? [] : [cell.textContent?.trim() ?? ''];
    });
    expect(cells).toHaveLength(logs.length);
    expect(cells).toContain('example_scene');
    for (const [code, name] of Object.entries(names)) {
      const matches = cells.filter((text) => text.includes(code));
      expect(matches, code).toHaveLength(1);
      expect(matches[0]).toContain(name);
      expect(matches[0]!.indexOf(name)).toBeLessThan(matches[0]!.indexOf(code));
    }
  },
  FLOW_TIMEOUT,
);
