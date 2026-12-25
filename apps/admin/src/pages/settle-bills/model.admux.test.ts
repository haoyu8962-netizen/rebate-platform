// 后台体验（e-bills）单元测试：列表地址还原（X-1）、子订单行入账金额（E-7）、平台与受益人角色的中文名
// （X-3）、确认框文案（E-5）、列表提示（E-4）。
import { expect, it } from 'vitest';
import { settleBillsTexts as t } from '../../texts/settle-bills.ts';
import {
  BILL_STATUSES,
  EMPTY_DRAFT,
  batchStatusTone,
  billStatusTone,
  itemAmountText,
  listStart,
  platformLabel,
  roleLabel,
} from './model.ts';

it('[AC-ADMUX-X-1-UNIT#1] 月结列表：地址里的待确认、状态、账单月区间与页码原样还原', () => {
  expect(
    listStart({
      awaiting_confirm: 'true',
      status: 'issued',
      bill_from: '2026-01',
      bill_to: '2026-08',
      page: '3',
    }),
  ).toEqual({
    draft: { billFrom: '2026-01', billTo: '2026-08', status: 'issued', awaitingConfirm: true },
    filters: { billFrom: '2026-01', billTo: '2026-08', status: 'issued', awaitingConfirm: true },
    page: 3,
  });
  expect(listStart({})).toEqual({ draft: EMPTY_DRAFT, filters: {}, page: 1 });
});

it('[AC-ADMUX-X-1-UNIT#2] 月结列表：非法状态与页码不认；账单月写错或起晚于止时只留「待确认」', () => {
  expect(listStart({ status: 'pending', page: '0' })).toEqual({
    draft: EMPTY_DRAFT,
    filters: {},
    page: 1,
  });
  expect(listStart({ awaiting_confirm: 'true', bill_from: '2026-09', bill_to: '2026-01' })).toEqual(
    {
      draft: { ...EMPTY_DRAFT, awaitingConfirm: true },
      filters: { awaitingConfirm: true },
      page: 1,
    },
  );
});

it('[AC-ADMUX-E-7-UNIT#1] 子订单行的入账金额恒为「不适用」，受益人行照常显示金额或「未入账」', () => {
  expect(itemAmountText({ item_type: 'order', amount_fen: null })).toBe(t.items.noBeneficiary);
  expect(itemAmountText({ item_type: 'beneficiary', amount_fen: null })).toBe(t.items.noAmount);
  expect(itemAmountText({ item_type: 'beneficiary', amount_fen: 36 })).toBe('¥0.36');
});

it('[AC-ADMUX-X-3-UNIT#1] 平台与受益人角色显示中文名，查不到时原样显示编码', () => {
  expect(platformLabel('taobao')).toBe('淘宝');
  expect(platformLabel('jd')).toBe('京东');
  expect(platformLabel('unknown_platform')).toBe('unknown_platform');
  expect(roleLabel('direct')).toBe('直推上级');
  expect(roleLabel('someone')).toBe('someone');
});

it('[AC-ADMUX-E-5-UNIT#1] 立即执行的说明写明确认后不能撤销、撤销只适用于定时执行，批次行带单数', () => {
  expect(t.writes.confirm.nowNote).toContain('不能撤销');
  expect(t.writes.confirm.nowNote).toContain('定时执行');
  expect(t.writes.batchOrders(1196)).toBe('1196 单');
});

it('[AC-ADMUX-E-4-UNIT#1] 列表提示不再说确认、驳回等操作尚未接入', () => {
  for (const word of ['确认', '驳回', '定时执行', '继续执行', '补充批次'])
    expect(t.listNotYet).not.toContain(word);
  expect(t.listWriteNotice).not.toContain('尚未接入');
});

it('[F1-08-TONE-UNIT#1] 账单与批次状态的标签颜色：等人处理为警示，进行中为处理中，完成为成功，已驳回为中性', () => {
  expect(Object.fromEntries(BILL_STATUSES.map((code) => [code, billStatusTone(code)]))).toEqual({
    generating: 'processing',
    issued: 'warning',
    scheduled: 'processing',
    settling: 'processing',
    settled: 'success',
  });
  expect(batchStatusTone('DRAFT')).toBe('warning');
  expect(batchStatusTone('PARTIAL')).toBe('warning');
  expect(batchStatusTone('CONFIRMED')).toBe('processing');
  expect(batchStatusTone('EXECUTING')).toBe('processing');
  expect(batchStatusTone('DONE')).toBe('success');
  expect(batchStatusTone('CANCELLED')).toBe('default');
});
