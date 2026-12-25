import { expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { COL, edgePadded, tablePreset } from './index.ts';

it('页面给的分页设置覆盖预设，总数只写在分页器旁', () => {
  const onChange = vi.fn();
  const preset = tablePreset({ total: 60, pagination: { current: 2, pageSize: 20, onChange } });
  expect(preset).toMatchObject({
    size: 'middle',
    scroll: { x: 1010 },
    pagination: {
      position: ['bottomRight'],
      showSizeChanger: false,
      total: 60,
      current: 2,
      onChange,
    },
  });
  const { pagination } = preset;
  expect(pagination !== false && pagination.showTotal?.(60, [21, 40])).toBe(
    componentsTexts.dataTable.total(60),
  );
  expect(tablePreset({ pagination: false, minWidth: 720 })).toMatchObject({
    pagination: false,
    scroll: { x: 720 },
  });
});

it('首尾两列加边距，保留列自己的单元格属性，中间列不动', () => {
  const onClick = vi.fn();
  const middle = { title: 'b', width: COL.user };
  const columns = edgePadded([
    { title: 'a', onCell: () => ({ onClick, style: { whiteSpace: 'nowrap' as const } }) },
    middle,
    { title: 'c' },
  ]);
  expect(columns[0]?.onCell?.({}, 0)).toEqual({
    onClick,
    style: { whiteSpace: 'nowrap', paddingInlineStart: 'var(--space-4)' },
  });
  expect(columns[1]).toBe(middle);
  expect(columns[2]?.onHeaderCell?.({}, 2)).toEqual({
    style: { paddingInlineEnd: 'var(--space-4)' },
  });
  const afterCheckbox = edgePadded([middle, { title: 'c' }], { start: false });
  expect(afterCheckbox[0]).toBe(middle);
  expect(afterCheckbox[1]?.onCell?.({}, 0)).toEqual({
    style: { paddingInlineEnd: 'var(--space-4)' },
  });
});
