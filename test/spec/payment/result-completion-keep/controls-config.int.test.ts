import { it } from 'vitest';
import {
  concurrentPayments,
  defaultsForInvalidStates,
  notifyPaymentWithStartingStates,
  poolSuite,
  refundWithStartingStates,
} from './concurrency.ts';
import { refundQueueRollback } from './kit.ts';

const s = poolSuite();

it('[AC-B2-15za#25] 对照：配置到期后微信、支付宝的支付通知同时应答成功，连接可继续使用', async () => {
  await concurrentPayments(s);
}, 60_000);

it.each([
  [
    '退款通知按开始时的成功清单结算',
    (f: Awaited<ReturnType<typeof s.fixture>>) => refundWithStartingStates(f, 'notice'),
  ],
  [
    '退款查询按开始时的失败清单判定失败且不记账',
    (f: Awaited<ReturnType<typeof s.fixture>>) => refundWithStartingStates(f, 'query'),
  ],
  ['支付通知按开始时的成功清单结算', notifyPaymentWithStartingStates],
] as const)(
  '[AC-B2-15za#26] 对照：%s',
  async (_label, run) => {
    await run(await s.fixture());
  },
  60_000,
);

it.each([
  ['退款通知', 'refund-notice', 'NOT_A_LIST'],
  ['退款查询', 'refund-query', ['OTHER_STATE', 1]],
  ['支付通知', 'pay-notice', 'NOT_A_LIST'],
  ['后台立即查询', 'admin', ['OTHER_STATE', 1]],
] as const)(
  '[AC-B2-15za#27] 对照：%s 遇到非法清单时按默认状态结算并告警',
  async (_label, source, invalid) => {
    await defaultsForInvalidStates(await s.fixture(), source, invalid);
  },
  60_000,
);

it('[AC-B2-15za#28] 对照：队列登记抛错时退款查询失败并回滚，恢复队列后重试结算并撤销权益', async () => {
  await refundQueueRollback(await s.fixture(), 'throw');
}, 60_000);
