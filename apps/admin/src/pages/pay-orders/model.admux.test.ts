// 后台体验（e-bills）单元测试：支付单页签与各页签条件的地址还原（X-1）、退款按钮复述金额（E-6）。
import { expect, it } from 'vitest';
import { payOrdersTexts as t } from '../../texts/pay-orders.ts';
import {
  EMPTY_ORDER_DRAFT,
  ORDER_STATUSES,
  orderDraftDiffers,
  ANOMALY_STATUS,
  orderStart,
  ORDER_STATUS,
  pageFrom,
  pageParam,
  REFUND_STATUS,
  tabFrom,
} from './model.ts';
import { refundSubmitFen } from './RefundModal.tsx';

const USER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01';

it('[AC-ADMUX-X-1-UNIT#3] 支付单页签：只认三个页签，其余回到「支付单」；页码只认大于 1 的整数', () => {
  expect(tabFrom('recon')).toBe('recon');
  expect(tabFrom('anomalies')).toBe('anomalies');
  expect(tabFrom('refunds')).toBe('orders');
  expect(tabFrom(undefined)).toBe('orders');
  expect(pageFrom('4')).toBe(4);
  expect(pageFrom('1.5')).toBe(1);
  expect(pageFrom('-2')).toBe(1);
  expect(pageParam(1)).toBeUndefined();
  expect(pageParam(2)).toBe('2');
});

it('[AC-ADMUX-X-1-UNIT#4] 支付单筛选：地址里的状态、渠道、需人工处理、商户单号、用户与页码原样还原', () => {
  expect(
    orderStart({
      status: 'PAID',
      pay_channel: 'alipay',
      needs_manual: 'false',
      out_trade_no: 'PSAMPLE1',
      user_id: USER,
      page: '2',
    }),
  ).toEqual({
    draft: {
      status: 'PAID',
      payChannel: 'alipay',
      needsManual: false,
      outTradeNo: 'PSAMPLE1',
      userId: USER,
    },
    filters: {
      status: 'PAID',
      payChannel: 'alipay',
      needsManual: false,
      outTradeNo: 'PSAMPLE1',
      userId: USER,
    },
    page: 2,
  });
});

it('[AC-ADMUX-X-1-UNIT#5] 支付单筛选：用户不是完整编号时整组条件不认，未知状态与渠道不认', () => {
  expect(orderStart({ user_id: '13800138000', page: '3' })).toEqual({
    draft: EMPTY_ORDER_DRAFT,
    filters: {},
    page: 1,
  });
  expect(orderStart({ status: 'DONE', pay_channel: 'cash' }).filters).toEqual({});
});

it('[AC-ADMUX-E-6-UNIT#1] 只在金额合法且不超过可退金额时在提交按钮旁复述金额，按钮名不变', () => {
  expect(refundSubmitFen('0.5', 9750n)).toBe(50n);
  expect(refundSubmitFen('97.50', 9750n)).toBe(9750n);
  expect(refundSubmitFen('97.51', 9750n)).toBeUndefined();
  expect(refundSubmitFen('', 9750n)).toBeUndefined();
  expect(refundSubmitFen('abc', 9750n)).toBeUndefined();
  expect(refundSubmitFen(undefined, 9750n)).toBeUndefined();
  expect(t.refund.submitAmount('¥0.50')).toBe('本次退回 ¥0.50');
  expect(t.refund.submit).toBe('确认退款');
});

it('[F1-13-TONE-UNIT#1] 支付单、退款与异常收款状态各有区分的标签颜色，未知的异常收款状态为中性', () => {
  expect(ORDER_STATUSES.map((code) => [code, ORDER_STATUS[code].color])).toEqual([
    ['PENDING', 'processing'],
    ['PAID', 'success'],
    ['CLOSED', 'default'],
  ]);
  expect(REFUND_STATUS.PROCESSING.color).toBe('processing');
  expect(REFUND_STATUS.SUCCESS.color).toBe('success');
  expect(REFUND_STATUS.FAILED.color).toBe('error');
  expect(
    ['open', 'refunded', 'closed', 'other'].map((code) => ANOMALY_STATUS[code]?.color),
  ).toEqual(['warning', 'success', 'default', undefined]);
});

it('[F1-13-DIRTY-UNIT#1] 支付单筛选：草稿与已查询的条件相同（含首尾空格）时不算改动，任一项不同就算', () => {
  const filters = { status: 'PAID', outTradeNo: 'P1' } as const;
  const draft = { ...EMPTY_ORDER_DRAFT, status: 'PAID', outTradeNo: ' P1 ' } as const;
  expect(orderDraftDiffers(draft, filters)).toBe(false);
  expect(orderDraftDiffers(EMPTY_ORDER_DRAFT, {})).toBe(false);
  expect(orderDraftDiffers({ ...draft, needsManual: false }, filters)).toBe(true);
  expect(orderDraftDiffers({ ...draft, status: undefined }, filters)).toBe(true);
  expect(orderDraftDiffers({ ...draft, userId: 'u' }, filters)).toBe(true);
});
