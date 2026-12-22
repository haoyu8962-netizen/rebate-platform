import { it } from 'vitest';
import { fixture, suite } from '../orders/kit.ts';
import { checkPaymentQuery, checkRefundFailureList } from './state-lists.ts';

const s = suite();
const queries = [
  ['客户端返回查询', 'returned'],
  ['订单到期关单前查询', 'expired'],
] as const;

it.each(queries)(
  '[AC-B2-15zb#1] %s命中自定义成功状态时应收款入账并开通权益',
  async (_label, source) => {
    await checkPaymentQuery(await fixture(s), source, { kind: 'configured' });
  },
  60_000,
);

it.each(queries)(
  '[AC-B2-15zb#2] %s等待业务对象锁时成功清单发生变化，应按开始处理时的清单结算',
  async (_label, source) => {
    await checkPaymentQuery(await fixture(s), source, { kind: 'waiting' });
  },
  60_000,
);

it.each([
  ['客户端返回查询遇到非数组', 'returned', 'NOT_A_LIST'],
  ['订单到期关单前查询遇到含非字符串的数组', 'expired', ['OTHER_STATE', 1]],
] as const)(
  '[AC-B2-15zb#3] %s时应按默认成功状态结算并告警',
  async (_label, source, value) => {
    await checkPaymentQuery(await fixture(s), source, { kind: 'invalid', value });
  },
  60_000,
);

it.each([
  ['退款通知', '非数组', 'notice', 'NOT_A_LIST'],
  ['退款通知', '含非字符串的数组', 'notice', ['OTHER_STATE', 1]],
  ['退款查询', '非数组', 'query', 'NOT_A_LIST'],
  ['退款查询', '含非字符串的数组', 'query', ['OTHER_STATE', 1]],
] as const)(
  '[AC-B2-15zb#4] %s遇到%s时应按空失败清单判定并告警，退款保持处理中且继续占用额度',
  async (_label, _shape, source, value) => {
    await checkRefundFailureList(await fixture(s), source, value);
  },
  60_000,
);
