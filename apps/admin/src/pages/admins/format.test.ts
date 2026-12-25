import { expect, it } from 'vitest';
import { formatLockEnd } from './format.ts';

it('[AC-ADMUI-SH6-UNIT#1] 锁定到期：北京时间当天只写时刻，不在当天的写出日期', () => {
  // 23:50 in Beijing, still 15:50 in UTC.
  const now = new Date('2026-10-07T15:50:00Z');
  expect(formatLockEnd('2026-10-07T15:59:00Z', now)).toBe('23:59');
  expect(formatLockEnd('2026-10-07T16:20:00Z', now)).toBe('10-08 00:20');
  expect(formatLockEnd('not a time', now)).toBe('not a time');
});
