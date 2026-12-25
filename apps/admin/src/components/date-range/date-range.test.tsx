// @vitest-environment jsdom
// Date fields keep Beijing wall-clock text whatever the browser's time zone. The whole file runs in
// New York, where 2027-03-14 02:00–03:00 does not exist.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { beijingConfig, fromText } from './beijing.ts';
import { DateRangeField, DayField, MonthField, type DateRange, type ShowTime } from './index.ts';

const SKIPPED = '2027-03-14 02:30:00';

beforeAll(() => {
  vi.stubEnv('TZ', 'America/New_York');
});
afterAll(() => {
  vi.unstubAllEnvs();
});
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
  vi.useRealTimers();
});

const names = { label: '操作时间', startLabel: '开始时间', endLabel: '结束时间' };

function Range(props: {
  readonly initial?: DateRange;
  readonly showTime?: ShowTime;
  readonly error?: string;
  readonly report: (value: DateRange) => void;
}): ReactElement {
  const [value, setValue] = useState<DateRange>(props.initial ?? { start: '', end: '' });
  return (
    <DateRangeField
      {...names}
      value={value}
      showTime={props.showTime}
      error={props.error}
      onChange={(next) => {
        setValue(next);
        props.report(next);
      }}
    />
  );
}

const box = (name: string): HTMLInputElement => screen.getByRole('textbox', { name });

function openPanel(input: HTMLInputElement): void {
  fireEvent.mouseDown(input);
  act(() => input.focus());
  fireEvent.click(input);
}

it('夏令时跳过的钟点仍是所写的北京时间', () => {
  // The zone is really in effect: a local date moves to 03:30.
  expect(new Date(2027, 2, 14, 2, 30).getHours()).toBe(3);
  expect(fromText(SKIPPED)?.format('YYYY-MM-DD HH:mm:ss')).toBe(SKIPPED);
  const parsed = beijingConfig.locale.parse('zh_CN', SKIPPED, ['YYYY-MM-DD HH:mm:ss']);
  expect(parsed?.format('YYYY-MM-DD HH:mm:ss')).toBe(SKIPPED);
  const hour = beijingConfig.setHour(fromText('2027-03-14 01:30:00')!, 2);
  expect(hour.format('YYYY-MM-DD HH:mm:ss')).toBe(SKIPPED);
});

it('此刻与今天按北京时间', () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T17:05:00Z'), toFake: ['Date'] });
  expect(beijingConfig.getNow().format('YYYY-MM-DD HH:mm')).toBe('2026-12-26 01:05');
});

it('不存在的日期和格式不全的文字不是值', () => {
  for (const text of ['2026-02-30', '2026-13-01', '2026-01-01 24:00:00', '2026-1-1', 'x', ''])
    expect(fromText(text), text).toBeUndefined();
  expect(fromText('0050-01-02')?.format('YYYY-MM-DD')).toBe('0050-01-02');
  expect(beijingConfig.locale.parse('zh_CN', '2026-01-01', ['YYYY-MM-DD HH:mm:ss'])).toBeNull();
});

it('键入夏令时跳过的钟点，原样显示并报出', () => {
  const report = vi.fn();
  render(<Range showTime report={report} />);
  fireEvent.change(box(names.startLabel), { target: { value: SKIPPED } });
  expect(report.mock.calls).toEqual([[{ start: SKIPPED, end: '' }]]);
  fireEvent.blur(box(names.startLabel));
  expect(box(names.startLabel).value).toBe(SKIPPED);
});

it('在面板点选日期和钟点，不按【确定】直接离开也保留', async () => {
  const report = vi.fn();
  render(<Range showTime initial={{ start: '2027-03-01 00:30:00', end: '' }} report={report} />);
  const input = box(names.startLabel);
  openPanel(input);
  const day = document.querySelector('td[title="2027-03-14"]');
  expect(day).not.toBeNull();
  fireEvent.click(day!);
  const hour = Array.from(document.querySelectorAll('ul[data-type="hour"] li')).find(
    (cell) => cell.textContent === '02',
  );
  expect(hour).toBeDefined();
  fireEvent.click(hour!.firstElementChild!);
  await act(async () => {
    fireEvent.mouseDown(document.body);
    input.blur();
    await new Promise((done) => setTimeout(done, 50));
  });
  expect(report).toHaveBeenLastCalledWith({ start: SKIPPED, end: '' });
  expect(input.value).toBe(SKIPPED);
});

it('没有值时点选日期：开始从 00:00 起，结束到当天最后一分钟；按格式只到分', () => {
  const report = vi.fn();
  vi.useFakeTimers({ now: Date.parse('2026-12-25T04:05:06Z'), toFake: ['Date'] });
  render(<Range showTime={{ format: 'HH:mm' }} report={report} />);
  openPanel(box(names.endLabel));
  fireEvent.click(document.querySelector('td[title="2026-12-20"]')!);
  expect(report).toHaveBeenLastCalledWith({ start: '', end: '2026-12-20 23:59' });
  cleanup();
  render(<Range showTime={{ format: 'HH:mm' }} report={report} />);
  openPanel(box(names.startLabel));
  fireEvent.click(document.querySelector('td[title="2026-12-20"]')!);
  expect(report).toHaveBeenLastCalledWith({ start: '2026-12-20 00:00', end: '' });
});

it('清除后报出空串', () => {
  const report = vi.fn();
  render(<Range initial={{ start: '2026-12-01', end: '2026-12-02' }} report={report} />);
  const clear = document.querySelectorAll('.ant-picker-clear')[1];
  expect(clear).toBeDefined();
  fireEvent.mouseDown(clear!);
  fireEvent.mouseUp(clear!);
  fireEvent.click(clear!);
  expect(report).toHaveBeenLastCalledWith({ start: '2026-12-01', end: '' });
});

it('只用键盘删掉文字也清除日期；删到一半不算', () => {
  const report = vi.fn();
  render(<Range initial={{ start: '2026-12-01', end: '' }} report={report} />);
  const input = box(names.startLabel);
  act(() => input.focus());
  fireEvent.change(input, { target: { value: '2026-12-0' } });
  expect(report).not.toHaveBeenCalled();
  fireEvent.input(input, { target: { value: '' } });
  expect(report).toHaveBeenLastCalledWith({ start: '', end: '' });
  act(() => input.blur());
  expect(input.value).toBe('');
});

it('结束早于开始时在控件下方提示，页面自己的提示优先', () => {
  const initial = { start: '2026-12-02', end: '2026-12-01' };
  render(<Range initial={initial} report={() => {}} />);
  const message = screen.getByText(componentsTexts.dateRange.dayOrder);
  for (const name of [names.startLabel, names.endLabel])
    expect(box(name).getAttribute('aria-describedby')).toBe(message.id);
  cleanup();
  render(<Range initial={initial} error="page error" report={() => {}} />);
  expect(screen.getByText('page error')).toBeTruthy();
  expect(screen.queryByText(componentsTexts.dateRange.dayOrder)).toBeNull();
});

it('在日期框按回车不提交所在表单', () => {
  render(<DayField label="day" value="2026-12-01" onChange={() => {}} />);
  // False: the default action (implicit form submission) was prevented.
  expect(fireEvent.keyDown(box('day'), { key: 'Enter' })).toBe(false);
  expect(fireEvent.keyDown(box('day'), { key: 'a' })).toBe(true);
});

it('月份框只收 YYYY-MM；早于 min 的日期不能点选', () => {
  const month = vi.fn();
  render(<MonthField label="month" value="" onChange={month} />);
  fireEvent.change(box('month'), { target: { value: '2026-11-05' } });
  expect(month).not.toHaveBeenCalled();
  fireEvent.change(box('month'), { target: { value: '2026-11' } });
  expect(month.mock.calls).toEqual([['2026-11']]);

  const day = vi.fn();
  render(<DayField label="day" value="2026-12-15" min="2026-12-10 08:00" onChange={day} />);
  openPanel(box('day'));
  fireEvent.click(document.querySelector('td[title="2026-12-09"]')!);
  expect(day).not.toHaveBeenCalled();
  fireEvent.click(document.querySelector('td[title="2026-12-10"]')!);
  expect(day).toHaveBeenLastCalledWith('2026-12-10');
});
