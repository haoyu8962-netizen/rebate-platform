// 后台体验 X-1（地址里的条件、页码与抽屉）与 D-5（待处理差错单已挂天数）的单元测试。
import { expect, it } from 'vitest';
import { reconTexts } from '../../texts/recon.ts';
import {
  EMPTY_DRAFT,
  addressStart,
  addressValues,
  compoundOrderKey,
  draftDiffers,
  refTypeLabel,
  waitingDays,
} from './model.ts';

it('[AC-ADMUX-X-1-UNIT#1] 差错单地址：合法的类型 / 来源 / 状态 / 周期 / 单据号 / 页码 / 抽屉原样还原', () => {
  const start = addressStart({
    status: 'processing',
    type: 'ledger_mismatch',
    source: 'R2',
    period_from: '2026-09',
    period_to: '2026-10-20',
    ref_id: ' wd-1 ',
    page: '3',
    detail: 'd1',
  });
  expect(start.filters).toEqual({
    status: 'processing',
    type: 'ledger_mismatch',
    source: 'R2',
    periodFrom: '2026-09',
    periodTo: '2026-10-20',
    refId: 'wd-1',
  });
  expect(start.page).toBe(3);
  expect(start.detail).toBe('d1');
  expect(addressValues(start.filters, start.page, start.detail)).toEqual({
    status: 'processing',
    type: 'ledger_mismatch',
    source: 'R2',
    period_from: '2026-09',
    period_to: '2026-10-20',
    ref_id: 'wd-1',
    page: '3',
    detail: 'd1',
  });
});

it('[AC-ADMUX-X-1-UNIT#2] 差错单地址：非契约枚举、坏周期、坏页码一律当没给；默认值不写', () => {
  const start = addressStart({
    status: 'OPEN',
    type: 'nope',
    source: 'R4',
    period_from: '2026-13',
    page: '0',
  });
  expect(start.filters).toEqual({});
  expect(start.draft.periodFrom).toBe('');
  expect(start.page).toBe(1);
  expect(start.detail).toBeUndefined();
  expect(addressStart({ period_from: '2026-10', period_to: '2026-09' }).filters).toEqual({});
  expect(addressValues({}, 1, undefined)).toEqual({
    status: undefined,
    type: undefined,
    source: undefined,
    period_from: undefined,
    period_to: undefined,
    ref_id: undefined,
    page: undefined,
    detail: undefined,
  });
});

it('[AC-ADMUX-D-5-UNIT#1] 已挂天数：只给待处理 / 处理中，按整天向下取，已结案或时间读不出不给', () => {
  const created = '2026-12-01T00:00:00Z';
  const now = Date.parse('2026-12-04T12:00:00Z');
  expect(waitingDays({ status: 'open', created_at: created }, now)).toBe(3);
  expect(waitingDays({ status: 'processing', created_at: created }, now)).toBe(3);
  expect(waitingDays({ status: 'open', created_at: created }, Date.parse(created) + 1000)).toBe(0);
  expect(waitingDays({ status: 'closed', created_at: created }, now)).toBeUndefined();
  expect(waitingDays({ status: 'written_off', created_at: created }, now)).toBeUndefined();
  expect(waitingDays({ status: 'open', created_at: 'x' }, now)).toBeUndefined();
  // Calendar days in Beijing: created late last night reads as one day this morning.
  expect(
    waitingDays(
      { status: 'open', created_at: '2026-12-16T23:00:00+08:00' },
      Date.parse('2026-12-17T09:00:00+08:00'),
    ),
  ).toBe(1);
  expect(
    waitingDays(
      { status: 'open', created_at: '2026-12-17T00:30:00+08:00' },
      Date.parse('2026-12-17T23:30:00+08:00'),
    ),
  ).toBe(0);
});

it('[ADMUX-MONEY-RECON-UNIT#1] 关联单据的订单键：订单类单号取 # 前一段；没有 # 或不是订单时没有', () => {
  const key = (ref_type: string, ref_id: string) => compoundOrderKey({ ref_type, ref_id });
  expect(key('order', 'taobao:1:2#BLACKLIST#phone')).toBe('taobao:1:2');
  expect(key('order', 'taobao:1:2')).toBeUndefined();
  expect(key('order', '#BLACKLIST#phone')).toBeUndefined();
  expect(key('withdrawal', 'w1#x')).toBeUndefined();
});

it('[ADMUX-MONEY-RECON-UNIT#2] 单据类型没有收录名称时显示通用名，不显示编码', () => {
  const other = refTypeLabel('some_new_ref');
  expect(other).toBe(reconTexts.otherRef);
  expect(refTypeLabel('toString')).toBe(other);
  expect(refTypeLabel('order')).not.toBe(other);
});

it('[ADMUX-MONEY-RECON-UNIT#3] 改过的查询条件与生效条件不同才算未查询，首尾空格不算', () => {
  const filters = { status: 'open', refId: 'r1' } as const;
  const draft = { ...EMPTY_DRAFT, ...filters };
  expect(draftDiffers(draft, filters)).toBe(false);
  expect(draftDiffers({ ...draft, refId: ' r1 ' }, filters)).toBe(false);
  expect(draftDiffers({ ...draft, periodTo: '2026-11' }, filters)).toBe(true);
  expect(draftDiffers(EMPTY_DRAFT, filters)).toBe(true);
});
