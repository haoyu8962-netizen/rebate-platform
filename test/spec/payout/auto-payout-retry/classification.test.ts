import { expect, it } from 'vitest';
import {
  autoRetryDue,
  waitingAutoPayout,
  type AutoRetryRow,
} from '../../../../apps/api/src/modules/payout/domain/auto-retry.ts';
import { manualExecute, manualHold, retryExecute, retryHold } from './reasons.ts';

const midnight = new Date('2027-01-01T00:00:00.000+08:00');
const before = new Date('2026-12-31T23:59:59.999+08:00');
const row: AutoRetryRow = {
  status: 'APPROVED',
  review_mode: 'auto',
  blocked_reason: null,
  hold_reason: null,
  hold_at: null,
  execute_blocked: 'watermark_stale',
};

it('[AC-B2-11i#3] 两列原因至少一列有值且各自全部可重试，未知和混合原因一律排除', () => {
  const holds = [null, ...retryHold, ...manualHold, 'watermark_stale', 'future_code'];
  for (const hold of holds) {
    for (const reason of [null, ...retryExecute, ...manualExecute]) {
      const input = {
        ...row,
        hold_reason: hold,
        hold_at: hold === null ? null : before,
        execute_blocked: reason,
      };
      const eligible =
        (hold !== null || reason !== null) &&
        (hold === null || retryHold.includes(hold)) &&
        (reason === null || retryExecute.includes(reason));
      expect(waitingAutoPayout(input), JSON.stringify(input)).toBe(eligible);
      expect(autoRetryDue(input, midnight), JSON.stringify(input)).toBe(eligible);
    }
  }
});

it('[AC-B2-11i#4] 仅已通过、自动审核且未暂停的单据可以等待和重试', () => {
  const statuses = [
    'PENDING_REVIEW',
    'APPROVED',
    'PAYING',
    'PAID_API',
    'PAID_MANUAL',
    'REJECTED',
    'FAILED',
  ];
  for (const status of statuses) {
    for (const mode of [null, 'manual', 'auto']) {
      for (const block of [null, 'NEGATIVE_BALANCE']) {
        const input = { ...row, status, review_mode: mode, blocked_reason: block };
        const eligible = status === 'APPROVED' && mode === 'auto' && block === null;
        expect(waitingAutoPayout(input), JSON.stringify(input)).toBe(eligible);
        expect(autoRetryDue(input, midnight), JSON.stringify(input)).toBe(eligible);
      }
    }
  }
});

it('[AC-B2-11i#5] daily_cap 仍显示等待，按退回日的北京时间跨日才到期，缺退回时刻不执行', () => {
  const held = { ...row, hold_reason: 'daily_cap', hold_at: before };
  expect(waitingAutoPayout(held)).toBe(true);
  expect(autoRetryDue(held, before)).toBe(false);
  expect(autoRetryDue(held, midnight)).toBe(true);
  expect(autoRetryDue({ ...held, hold_at: midnight }, before)).toBe(false);
  expect(waitingAutoPayout({ ...held, hold_at: null })).toBe(true);
  expect(autoRetryDue({ ...held, hold_at: null }, midnight)).toBe(false);
  expect(autoRetryDue({ ...held, hold_reason: 'queue_paused' }, before)).toBe(true);
});
