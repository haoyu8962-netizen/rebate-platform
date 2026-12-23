import { expect, it } from 'vitest';
import { messageGroup } from './format.ts';

it('按模板和公告目标归类，无目标和未知种类仍可见', () => {
  expect(messageGroup({ code: 'ORDER_TRACKED', route: null })).toBe('orders');
  expect(messageGroup({ code: 'WD_SUCCESS', route: null })).toBe('earnings');
  expect(messageGroup({ code: 'RISK_STATE_CHANGED', route: null })).toBe('account');
  expect(messageGroup({ code: 'future', route: null })).toBe('other');
  expect(messageGroup({ code: 'future', route: { route: 'Notice', params: {} } })).toBe('notices');
});

it('[AC-B4-MESSAGES-UNIT#2] 申诉结果只按订单详情路由分到订单', () => {
  const code = 'APPEAL_RESULT';
  expect(
    messageGroup({ code, route: { route: 'OrderDetail', params: { order_id: 'order' } } }),
  ).toBe('orders');
  expect(messageGroup({ code, route: null })).toBe('account');
  expect(messageGroup({ code, route: { route: 'Notice', params: {} } })).toBe('account');
});
