// 后台体验 X-1：余额流水的用户、筛选与页码在地址里还原。
import { expect, it } from 'vitest';
import { EMPTY_DRAFT, addressStart, addressValues, draftDiffers } from './model.ts';

it('[AC-ADMUX-X-1-UNIT#10] 余额流水地址：用户、流水类型、子类型、子户、会计日、业务单号、页码原样还原', () => {
  const start = addressStart({
    user_id: ' u1 ',
    ledger_type: 'REBATE_CREDIT',
    sub_type: 'X',
    sub_account: 'frozen',
    date_from: '2026-10-01',
    date_to: '2026-10-31',
    ref: 'b1',
    page: '2',
  });
  expect(start.userId).toBe('u1');
  expect(start.filters).toEqual({
    ledgerType: 'REBATE_CREDIT',
    subType: 'X',
    subAccount: 'frozen',
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    ref: 'b1',
  });
  expect(start.page).toBe(2);
  expect(addressValues(start.userId, start.filters, start.page)).toEqual({
    user_id: 'u1',
    ref: 'b1',
    ledger_type: 'REBATE_CREDIT',
    sub_type: 'X',
    sub_account: 'frozen',
    date_from: '2026-10-01',
    date_to: '2026-10-31',
    page: '2',
  });
});

it('[AC-ADMUX-X-1-UNIT#11] 余额流水地址：没有用户时不取筛选与页码；非契约枚举、坏日期、坏页码当没给', () => {
  expect(addressStart({ ledger_type: 'REWARD', page: '3' })).toEqual({
    draft: addressStart({}).draft,
    filters: {},
    page: 1,
  });
  const start = addressStart({
    user_id: 'u1',
    ledger_type: 'NOPE',
    sub_account: 'x',
    date_from: '2026-02-30',
    page: '-1',
  });
  expect(start.filters).toEqual({});
  expect(start.page).toBe(1);
  expect(addressValues(undefined, { ref: 'b1' }, 2)).toEqual({});
});

it('[ADMUX-MONEY-LEDGER-UNIT#1] 改过的查询条件与生效条件不同才算未查询，首尾空格不算', () => {
  const start = addressStart({ user_id: 'u1', sub_type: 'X', date_from: '2026-10-01' });
  expect(draftDiffers(start.draft, start.filters)).toBe(false);
  expect(draftDiffers({ ...start.draft, subType: ' X ' }, start.filters)).toBe(false);
  expect(draftDiffers({ ...start.draft, subAccount: 'frozen' }, start.filters)).toBe(true);
  expect(draftDiffers(EMPTY_DRAFT, start.filters)).toBe(true);
});
