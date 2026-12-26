// 后台体验（e-bills）单元测试：列表地址还原（X-1）、子订单行入账金额（E-7）、平台与受益人角色的中文名
// （X-3）、确认框文案（E-5）、列表提示（E-4）。
import { expect, it } from 'vitest';
import { settleBillsTexts as t } from '../../texts/settle-bills.ts';
import {
  BATCH_STATUS,
  BILL_STATUS,
  EMPTY_DRAFT,
  batchProgress,
  draftDiffers,
  fenTotal,
  itemAmountText,
  listStart,
  orderTotal,
  platformLabel,
  platformRows,
  roleLabel,
  type SettleBatch,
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

it('[AC-ADMUX-E-5-UNIT#1] 立即执行的说明写明确认后不能撤销、并指向定时执行；范围句带批次数与单数', () => {
  expect(t.writes.confirm.nowNote).toContain('不能撤销');
  expect(t.writes.confirm.nowNote).toContain('定时执行');
  expect(t.writes.confirm.scope(2, 1196)).toContain('共 2 个批次、1196 单');
});

it('[AC-ADMUX-E-4-UNIT#1] 列表提示不再说确认、驳回等操作尚未接入', () => {
  for (const word of ['确认', '驳回', '定时执行', '继续执行', '补充批次'])
    expect(t.notYet).not.toContain(word);
});

it('[F1-08-TONE-UNIT#1] 账单与批次状态的标签颜色：等人处理为警示，进行中为处理中，完成为成功，已驳回为中性', () => {
  const colours = (mapping: Readonly<Record<string, { readonly color: string }>>) =>
    Object.fromEntries(Object.entries(mapping).map(([code, { color }]) => [code, color]));
  expect(colours(BILL_STATUS)).toEqual({
    generating: 'processing',
    issued: 'warning',
    scheduled: 'processing',
    settling: 'processing',
    settled: 'success',
  });
  expect(colours(BATCH_STATUS)).toEqual({
    DRAFT: 'warning',
    PARTIAL: 'warning',
    CONFIRMED: 'processing',
    EXECUTING: 'processing',
    DONE: 'success',
    CANCELLED: 'default',
  });
});

it('[F1-08-TOTALS-UNIT#1] 账单合计：各平台子订单数与佣金（分，含负数）相加；出账中为空、没有拆分', () => {
  const bill = {
    platform_order_counts: { taobao: 980, jd: 120 },
    platform_settle_commission_totals: { taobao: 702550, jd: -1 },
  };
  expect(orderTotal(bill.platform_order_counts)).toBe(1100);
  expect(fenTotal(bill.platform_settle_commission_totals)).toBe(702549n);
  expect(platformRows(bill)).toEqual([
    { platform: 'taobao', orders: 980, commissionFen: 702550 },
    { platform: 'jd', orders: 120, commissionFen: -1 },
  ]);
  const generating = { platform_order_counts: null, platform_settle_commission_totals: null };
  expect(orderTotal(null)).toBeNull();
  expect(fenTotal(null)).toBeNull();
  expect(platformRows(generating)).toEqual([]);
});

it('[F1-08-PROGRESS-UNIT#1] 批次进度取子订单行的计数；待确认与已取消的批次没有进度', () => {
  const batch = (status: SettleBatch['status']) =>
    ({
      status,
      item_counts: {
        order: { credited: 7, skipped: 2, pending: 1 },
        beneficiary: { credited: 9, skipped: 9, deferred: 9, pending: 9 },
      },
    }) as SettleBatch;
  expect(batchProgress(batch('PARTIAL'))).toBe('已入账 7 · 跳过 2 · 待执行 1');
  expect(batchProgress(batch('DRAFT'))).toBeUndefined();
  expect(batchProgress(batch('CANCELLED'))).toBeUndefined();
});

it('[F1-08-DIRTY-UNIT#1] 筛选草稿与已查询的条件不同才算改动；写不成条件的草稿也算', () => {
  expect(draftDiffers(EMPTY_DRAFT, {})).toBe(false);
  expect(draftDiffers({ ...EMPTY_DRAFT, awaitingConfirm: true }, {})).toBe(true);
  expect(draftDiffers({ ...EMPTY_DRAFT, billFrom: '2026-01' }, { billFrom: '2026-01' })).toBe(
    false,
  );
  expect(draftDiffers({ ...EMPTY_DRAFT, billFrom: '2026-09', billTo: '2026-01' }, {})).toBe(true);
});
