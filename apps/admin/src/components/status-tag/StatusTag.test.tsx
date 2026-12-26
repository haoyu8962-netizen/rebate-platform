import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { StatusTag, type StatusMapping } from './index.ts';

afterEach(cleanup);

const MAPPING = {
  PAYING: { label: '打款中', color: 'processing' },
} satisfies StatusMapping;

it('[AC-ADMUI-S10-UNIT#1] 编码写在标签之外；字典没有的值只显示一次', () => {
  const view = render(<StatusTag value="PAYING" mapping={MAPPING} code="PAYING" />);
  const tag = screen.getByText('打款中');
  expect(tag.classList.contains('ant-tag-processing')).toBe(true);
  expect(tag.textContent).toBe('打款中');
  expect(screen.getByText('PAYING')).toBeTruthy();

  view.rerender(<StatusTag value="NEW_CODE" mapping={MAPPING} code="NEW_CODE" />);
  expect(screen.getAllByText('NEW_CODE')).toHaveLength(1);
});

it('[AC-ADMUI-S10-UNIT#2] 五种颜色以外的颜色按默认色显示', () => {
  render(<StatusTag value="x" mapping={{ x: { label: '状态', color: 'orange' } }} />);
  const tag = screen.getByText('状态');
  expect(tag.classList.contains('ant-tag-orange')).toBe(false);
  expect(tag.classList.contains('ant-tag-default')).toBe(true);
});
