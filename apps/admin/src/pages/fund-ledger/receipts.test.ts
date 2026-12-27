import { expect, it } from 'vitest';
import {
  beijingDay,
  hasTwin,
  receiptFen,
  recentFrom,
  recentQuery,
  type UnionReceipt,
} from './receipts.ts';

it('[F1-10m-FUND-UNIT#1] 回款金额（元）按字面换成整数分，不经浮点；不是正数、超过两位小数、带逗号或超出安全整数的都拒绝', () => {
  // 0.29 * 100 and 1.15 * 100 are not whole numbers as floats.
  expect(receiptFen('0.29')).toBe(29);
  expect(receiptFen('1.15')).toBe(115);
  expect(receiptFen(' 1234567.8 ')).toBe(123456780);
  expect(receiptFen('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
  expect(receiptFen('90071992547409.92')).toBe('invalid');
  expect(receiptFen('')).toBe('empty');
  for (const text of ['0', '0.00', '-1', '1.234', '1,234.56', '1e3', '１２', '¥5'])
    expect(receiptFen(text), text).toBe('invalid');
});

it('[F1-10m-FUND-UNIT#2] 今天与近 30 天按北京时间算；选了更早的回款日期就从那天开始查重', () => {
  // 2026-11-30T16:30Z is already 1 December in Beijing.
  const now = Date.parse('2026-11-30T16:30:00Z');
  expect(beijingDay(now)).toBe('2026-12-01');
  expect(recentFrom('', now)).toBe('2026-11-02');
  expect(recentFrom('2026-11-20', now)).toBe('2026-11-02');
  expect(recentFrom('2026-09-15', now)).toBe('2026-09-15');
  expect(recentQuery('jd', '2026-11-02', now)).toEqual({
    page: 1,
    page_size: 200,
    platform: 'jd',
    date_from: '2026-11-02',
    date_to: '2026-12-01',
  });
});

it('[F1-10m-FUND-UNIT#3] 疑似重复：同平台、同日期、同金额且没有红冲', () => {
  const item = {
    platform: 'jd',
    receipt_date: '2026-11-20',
    amount_fen: 123456,
    reversed_at: null,
  } as UnionReceipt;
  const request = { platform: 'jd', receipt_date: '2026-11-20', amount_fen: 123456 } as const;
  expect(hasTwin([item], request)).toBe(true);
  expect(hasTwin([{ ...item, reversed_at: '2026-11-21T10:00:00+08:00' }], request)).toBe(false);
  expect(hasTwin([item], { ...request, amount_fen: 123457 })).toBe(false);
  expect(hasTwin([item], { ...request, receipt_date: '2026-11-21' })).toBe(false);
});
