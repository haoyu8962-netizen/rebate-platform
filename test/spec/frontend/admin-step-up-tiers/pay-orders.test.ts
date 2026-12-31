// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { ORDER, orderPath, orders, resolvePath } from '../admin-pay-orders-write/fixtures.ts';
import { ok, press } from '../admin-two-factor-optional/helpers.ts';
import { smsOnly } from './factors.ts';

it('[AC-F1-08czr#27] 支付单立即查询，只开短信时按本人方式提交', async () => {
  const order = orders().find((row) => row.pay_order_id === ORDER.manual)!;
  const path = resolvePath(ORDER.manual);
  const body = await smsOnly({
    tier: 'none',
    route: `/pay-orders/${ORDER.manual}`,
    path,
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
  });
  expect(body).toEqual({ expected_status: 'PENDING', action: 'query_and_settle' });
});
