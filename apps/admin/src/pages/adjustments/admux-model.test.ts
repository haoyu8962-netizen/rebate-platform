// 后台体验 X-1：调账单页签的条件、页码与打开的详情在地址里还原。
import { expect, it } from 'vitest';
import {
  ADJUSTMENT_STATUS,
  WRITEOFF_STATUS,
  adjustmentsAddress,
  adjustmentsStart,
  pageOf,
  statusLabel,
  writeoffStatusLabel,
} from './model.ts';

it('[AC-ADMUX-X-1-UNIT#20] 调账单地址：状态、原因、用户、页码、打开的详情原样还原；默认值不写', () => {
  const start = adjustmentsStart({
    status: 'APPROVED',
    reason_code: 'RECON_FIX',
    user_id: ' u1 ',
    page: '4',
    detail: 'ad1',
  });
  expect(start.filters).toEqual({ status: 'APPROVED', reasonCode: 'RECON_FIX', userId: 'u1' });
  expect(start.page).toBe(4);
  expect(start.detail).toBe('ad1');
  expect(adjustmentsAddress(start.filters, start.page, start.detail)).toEqual({
    status: 'APPROVED',
    reason_code: 'RECON_FIX',
    user_id: 'u1',
    page: '4',
    detail: 'ad1',
  });
  expect(adjustmentsAddress({}, 1, undefined)).toEqual({
    status: undefined,
    reason_code: undefined,
    user_id: undefined,
    page: undefined,
    detail: undefined,
  });
});

it('[AC-ADMUX-X-1-UNIT#21] 调账单地址：非契约状态 / 原因与坏页码当没给', () => {
  const start = adjustmentsStart({ status: 'approved', reason_code: 'X', page: '1.5' });
  expect(start.filters).toEqual({});
  expect(start.page).toBe(1);
  expect(pageOf(undefined)).toBe(1);
  expect(pageOf('0')).toBe(1);
  expect(pageOf('12')).toBe(12);
});

it('调账单与核销候选单的状态颜色：待批准 warning、已生效 success、其余不上色', () => {
  expect(ADJUSTMENT_STATUS).toEqual({
    PENDING: { label: statusLabel('PENDING'), color: 'warning' },
    APPROVED: { label: statusLabel('APPROVED'), color: 'success' },
    REJECTED: { label: statusLabel('REJECTED'), color: 'default' },
    CANCELLED: { label: statusLabel('CANCELLED'), color: 'default' },
  });
  expect(WRITEOFF_STATUS).toEqual({
    PENDING: { label: writeoffStatusLabel('PENDING'), color: 'warning' },
    APPROVED: { label: writeoffStatusLabel('APPROVED'), color: 'success' },
    CANCELLED: { label: writeoffStatusLabel('CANCELLED'), color: 'default' },
  });
});
