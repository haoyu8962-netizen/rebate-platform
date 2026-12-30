// @vitest-environment jsdom
import { expect, it } from 'vitest';
import {
  ORDER,
  OUT_TRADE_NO,
  orderPath,
  orders,
  resolvePath,
} from '../admin-pay-orders-write/fixtures.ts';
import { compare, ok, press } from './helpers.ts';

it('[AC-F1-08czm#36] 支付单立即查询免验时先确认单号，取消不查，确认只查一次', async () => {
  const order = orders().find((row) => row.pay_order_id === ORDER.manual)!;
  const path = resolvePath(ORDER.manual);
  const body = await compare({
    route: `/pay-orders/${ORDER.manual}`,
    allowDirectWrite: true,
    path,
    keyed: false,
    reply: (call) => {
      if (call.path === orderPath(ORDER.manual)) {
        return ok({ pay_order: order, refunds: [], query_attempts: [] });
      }
      if (call.path !== path) return undefined;
      return ok({
        pay_order: order,
        channel_result: {
          state: 'unknown',
          channel_state: null,
          channel_trade_no: null,
          queried_at: '2026-10-24T10:44:31+08:00',
        },
      });
    },
    open: () => press('立即查询'),
    operation: '立即查询支付单并按渠道结果结束',
    impact: `支付单 ${OUT_TRADE_NO.manual}`,
  });
  expect(body).toEqual({ expected_status: 'PENDING', action: 'query_and_settle' });
});
