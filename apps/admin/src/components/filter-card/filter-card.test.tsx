// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Input } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { DateRangeField } from '../date-range/index.ts';
import { fitting, freeColumns, isFilled, spanOf } from './cells.ts';
import { FilterCard, FilterField, type FilterCardProps } from './index.ts';

// antd's grid needs matchMedia, which jsdom lacks; nothing matches: the wide tier.
beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const t = componentsTexts.filterBar;

function field(name: string, value = '', filled?: boolean): ReactElement {
  return (
    <FilterField key={name} label={name} htmlFor={name} filled={filled}>
      <Input id={name} value={value} onChange={() => {}} />
    </FilterField>
  );
}

function card(props: Partial<FilterCardProps>): ReactElement {
  return (
    <FilterCard onSubmit={() => {}} onReset={() => {}} {...props}>
      {props.children ?? field('f1')}
    </FilterCard>
  );
}

const many = (last = '', filled?: boolean): ReactElement[] => [
  ...['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7'].map((name) => field(name)),
  field('f8', last, filled),
];

it('【查询】【重置】各报一次；文本框回车不由筛选卡提交', () => {
  const onSubmit = vi.fn();
  const onReset = vi.fn();
  render(card({ onSubmit, onReset }));
  fireEvent.click(screen.getByRole('button', { name: t.submit }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: t.reset }));
  expect(onReset).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'f1' }), { key: 'Enter' });
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('as="form" 时由原生表单提交', async () => {
  const onSubmit = vi.fn();
  const { container } = render(card({ onSubmit, as: 'form' }));
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: t.submit });
  expect(submit.type).toBe('submit');
  fireEvent.submit(container.querySelector('form')!);
  await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
});

it('加载中不能再次提交，按钮名称不变；submitDisabled 置灰', () => {
  const onSubmit = vi.fn();
  const view = render(card({ onSubmit, loading: true }));
  fireEvent.click(screen.getByRole('button', { name: t.submit }));
  expect(onSubmit).not.toHaveBeenCalled();
  view.rerender(card({ onSubmit, submitDisabled: true }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: t.submit }).disabled).toBe(true);
});

it('条件已修改时才显示提示', () => {
  const view = render(card({}));
  expect(screen.queryByText(componentsTexts.filterCard.dirty)).toBeNull();
  view.rerender(card({ dirty: true }));
  expect(screen.getByText(componentsTexts.filterCard.dirty)).toBeTruthy();
});

it('超过 7 格收起其余，【更多条件】展开、【收起】收回', () => {
  render(card({ children: many() }));
  expect(screen.queryByRole('textbox', { name: 'f8' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'f7' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: t.more }));
  expect(screen.getByRole('textbox', { name: 'f8' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: t.collapse }));
  expect(screen.queryByRole('textbox', { name: 'f8' })).toBeNull();
});

it('收起的条件有值时自动展开且不能收起，清空后留在原处、可以收起；collapseAfter 为 Infinity 时不收', () => {
  const view = render(card({ children: many('x') }));
  expect(screen.getByRole('textbox', { name: 'f8' })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: t.collapse }).disabled).toBe(true);
  view.rerender(card({ children: many() }));
  expect(screen.getByRole('textbox', { name: 'f8' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: t.collapse }));
  view.rerender(card({ children: many('all', false) }));
  expect(screen.queryByRole('textbox', { name: 'f8' })).toBeNull();
  view.rerender(card({ children: many(), collapseAfter: Infinity }));
  expect(screen.getByRole('textbox', { name: 'f8' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: t.more })).toBeNull();
});

it('字段的格数、是否有值与换行', () => {
  const range = (start: string, showTime: boolean): ReactElement => (
    <DateRangeField
      label="r"
      startLabel="s"
      endLabel="e"
      value={{ start, end: '' }}
      onChange={() => {}}
      showTime={showTime}
    />
  );
  expect([spanOf(field('a')), spanOf(range('', false)), spanOf(range('', true))]).toEqual([
    1, 1, 2,
  ]);
  expect([isFilled(range('', true)), isFilled(range('2026-01-01', true))]).toEqual([false, true]);
  expect(fitting([1, 1, 1, 1, 1, 1, 2], 7)).toBe(6);
  expect(fitting([1, 1, 1, 1, 1, 2], 7)).toBe(6);
  expect(freeColumns('wide', [1, 1, 1])).toBe(6);
  expect(freeColumns('wide', [1, 1, 1, 2])).toBe(12);
  expect(freeColumns('wide', [1, 1, 1, 1])).toBe(24);
  expect(freeColumns('narrow', [2])).toBe(24);
});
