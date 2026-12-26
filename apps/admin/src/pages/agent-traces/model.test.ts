import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import {
  costText,
  outcomeUnknown,
  pageOf,
  reportAddressOf,
  reportStartOf,
  secondsText,
  sessionAddressOf,
  sessionStartOf,
} from './model.ts';

// 后台体验 X-1：AI 助手记录两个页签把已提交的条件与页码写进网址，后退、刷新时原样读回。

it('[AC-ADMUX-X-1-UNIT#61] 会话留痕：写进网址的条件读回后与原来相同，时间回显成北京时间', () => {
  const filters = {
    user_id: 'u-1',
    badcase: 'true',
    from: '2026-10-01T00:00:00+08:00',
  };
  const written = sessionAddressOf(filters, 3);
  expect(written).toMatchObject({ user_id: 'u-1', badcase: 'true', page: '3' });
  const values = Object.fromEntries(
    Object.entries(written).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const start = sessionStartOf(values);
  expect(start.filters).toEqual(filters);
  expect(start.page).toBe(3);
  expect(start.draft.from).toBe('2026-10-01 00:00:00');
  expect(sessionAddressOf({}, 1)['page']).toBeUndefined();
});

it('[AC-ADMUX-X-1-UNIT#62] 读不懂的网址当没给：坏时间整组丢弃、坏页码回第 1 页、非法枚举不读', () => {
  expect(sessionStartOf({ from: 'not-a-time', user_id: 'u-1' })).toMatchObject({
    filters: {},
    page: 1,
  });
  expect(pageOf('0')).toBe(1);
  expect(pageOf('2.5')).toBe(1);
  expect(pageOf('abc')).toBe(1);
  expect(pageOf('4')).toBe(4);
  expect(reportStartOf({ status: 'bogus' }, false).filters).toEqual({});
});

it('[AC-ADMUX-X-1-UNIT#63] AI 举报：工作台卡片的只看超时与网址里的 overdue 任一为真即勾上，页码与时间用 report_ 前缀', () => {
  expect(reportStartOf({}, true).filters).toEqual({ overdue: 'true' });
  const start = reportStartOf({ status: 'pending', overdue: 'true', report_page: '2' }, false);
  expect(start.filters).toEqual({ status: 'pending', overdue: 'true' });
  expect(start.page).toBe(2);
  expect(reportAddressOf({ status: 'handled', from: '2026-10-01T00:00:00+08:00' }, 2)).toEqual({
    status: 'handled',
    overdue: undefined,
    report_from: '2026-10-01T00:00:00+08:00',
    report_to: undefined,
    report_page: '2',
  });
  expect(reportStartOf({ report_from: 'bad' }, true)).toMatchObject({
    filters: { overdue: 'true' },
    page: 1,
  });
});

it('[AC-ADMUI-SY5-UNIT#1] 毫秒换成秒、毫分换成元，都不舍入', () => {
  expect(secondsText(3200)).toBe('3.2');
  expect(secondsText(815)).toBe('0.815');
  expect(costText(0)).toBe('¥0.00');
  expect(costText(12345)).toBe('¥0.12345');
  expect(costText(250000)).toBe('¥2.50');
  expect(costText(7)).toBe('¥0.00007');
});

it('[AC-ADMUI-SY5-UNIT#2] 处理举报断网或服务端 5xx 算结果未知，明确拒绝不算', () => {
  const api = (code: number, httpStatus: number) =>
    new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
  expect(outcomeUnknown(new TypeError('offline'))).toBe(true);
  expect(outcomeUnknown(api(50000, 500))).toBe(true);
  expect(outcomeUnknown(api(20001, 200))).toBe(false);
  expect(outcomeUnknown(api(10403, 200))).toBe(false);
});
