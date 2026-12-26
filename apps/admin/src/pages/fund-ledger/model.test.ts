import { expect, it } from 'vitest';
import { fundLedgerTexts } from '../../texts/fund-ledger.ts';
import {
  EMPTY_DRAFT,
  checkDraft,
  draftDiffers,
  listQuery,
  listStart,
  receivableTotal,
} from './model.ts';

const t = fundLedgerTexts.filter;

it('[F1-08F-ADDRESS-UNIT#1] 地址里的日期区间与页码原样还原，并照样写进查询参数', () => {
  const start = listStart({ date_from: '2026-11-01', date_to: '2026-11-30', page: '3' });
  expect(start).toEqual({
    draft: { dateFrom: '2026-11-01', dateTo: '2026-11-30' },
    filters: { dateFrom: '2026-11-01', dateTo: '2026-11-30' },
    page: 3,
  });
  expect(listQuery(start.filters, start.page)).toEqual({
    page: 3,
    page_size: 20,
    date_from: '2026-11-01',
    date_to: '2026-11-30',
  });
});

it('[F1-08F-ADDRESS-UNIT#2] 地址里的日期不存在或起止颠倒：整份当没给，回到第 1 页；坏页码只重置页码', () => {
  const plain = { draft: EMPTY_DRAFT, filters: {}, page: 1 };
  expect(listStart({ date_from: '2026-02-30', page: '3' })).toEqual(plain);
  expect(listStart({ date_from: '2026-11-30', date_to: '2026-11-01', page: '3' })).toEqual(plain);
  for (const page of ['0', '-1', '1.5', 'x']) {
    const start = listStart({ date_from: '2026-11-01', page });
    expect(start.page).toBe(1);
    expect(start.filters).toEqual({ dateFrom: '2026-11-01' });
  }
});

it('[F1-08F-DRAFT-UNIT#1] 查询条件：不存在的日期与颠倒的区间给出各自的提示，起止同一天可以查', () => {
  expect(checkDraft({ dateFrom: '2026-02-30', dateTo: '' })).toEqual({ error: t.dateInvalid });
  expect(checkDraft({ dateFrom: '2026-11-02', dateTo: '2026-11-01' })).toEqual({
    error: t.dateRange,
  });
  expect(checkDraft({ dateFrom: '2026-11-01', dateTo: '2026-11-01' })).toEqual({
    filters: { dateFrom: '2026-11-01', dateTo: '2026-11-01' },
  });
  expect(draftDiffers({ dateFrom: '2026-11-01', dateTo: '' }, {})).toBe(true);
  expect(draftDiffers({ dateFrom: '2026-11-01', dateTo: '' }, { dateFrom: '2026-11-01' })).toBe(
    false,
  );
});

it('[F1-08F-TOTAL-UNIT#1] 应收合计：各平台按分相加，负数照减，没有平台为 0', () => {
  const row = (platform: 'taobao' | 'jd', union_receivable_fen: number) => ({
    platform,
    union_receivable_fen,
  });
  expect(receivableTotal([row('taobao', 1_286_402), row('jd', -51_005)])).toBe(1_235_397n);
  expect(receivableTotal([])).toBe(0n);
});
