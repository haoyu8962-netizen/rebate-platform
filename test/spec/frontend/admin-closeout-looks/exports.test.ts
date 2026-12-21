// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { exportsTexts as t } from '../../../../apps/admin/src/texts/exports.ts';
import { createServer, exportRow } from '../admin-exports-filters/exports-fixtures.ts';
import {
  main,
  mount,
  readsDone,
  rowsAre,
  tableTitles,
} from '../admin-exports-filters/exports-helpers.ts';

function columnWidth(title: string): number {
  const index = tableTitles().indexOf(title);
  expect(index, title).toBeGreaterThanOrEqual(0);
  const table = main().querySelector('thead')?.closest('table') ?? null;
  expect(table).not.toBeNull();
  const col = table!.querySelectorAll<HTMLTableColElement>('colgroup > col')[index];
  expect(col, title).toBeDefined();
  const width = col?.style.width || col?.getAttribute('width') || '';
  expect(width, title).toMatch(/^\d+(?:\.\d+)?(?:px)?$/u);
  return Number.parseFloat(width);
}

it(
  '[AC-F1-08cz-EXPORTS#1] 状态列有明确宽度且至少 140，资源列至少 124',
  { timeout: 120_000 },
  async () => {
    const task = exportRow('exp_FixtureLooks0001', 'done', { resource: 'tax_withdrawals' });
    const server = createServer(undefined, [task]);
    await mount(server);
    await readsDone(server, 1);
    await rowsAre([task.id]);
    expect(columnWidth(t.columns.status)).toBeGreaterThanOrEqual(140);
    expect(columnWidth(t.columns.resource)).toBeGreaterThanOrEqual(124);
  },
);
