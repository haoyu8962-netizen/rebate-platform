import { sql } from 'kysely';
import { expect } from 'vitest';
import { closePayload } from '../close/kit.ts';
import {
  holdingBizLock,
  lockKey,
  setConfig,
  track,
  untilWaiting,
  type Fixture,
  type OrderRow,
} from '../orders/kit.ts';
import {
  answer,
  refundBody,
  refundChannels,
  refundedAnswer,
  refundQueryJob,
  refundRow,
  seedPaid,
  seedRefund,
  withAdmin,
} from '../refund/kit.ts';
import {
  SUCCESS,
  alertsMentioning,
  jobKit,
  nacked,
  payJobHandler,
  received,
  returnedQuery,
  seedPending,
  specChannels,
  tradeNo,
  withNotify,
  type Delivery,
  type SpecPayChannel,
} from '../result/kit.ts';
import {
  WAIT_MS,
  expectEntitlement,
  expectNoRefundVoucher,
  expectPaid,
  gate,
  refundNotice,
  within,
} from './kit.ts';
import { runEntitlement } from './references.ts';

const CHANNEL = 'wechat_pay';
const PAYMENT_KEY = `pay.${CHANNEL}.success_states`;
const FAILURE_KEY = `pay.${CHANNEL}.refund_fail_states`;
const CUSTOM_SUCCESS = 'SPEC_SETTLED';
const OTHER_STATE = 'OTHER_STATE';

async function changeWhileWaiting(
  f: Fixture,
  order: OrderRow,
  adapter: SpecPayChannel,
  run: () => Promise<void>,
) {
  // 到期关单应先进入查询，只有处理渠道答复时才应等待测试持有的锁。
  const asked = gate();
  const proceed = gate();
  const query = adapter.query.bind(adapter);
  adapter.query = async (outTradeNo) => {
    const result = await query(outTradeNo);
    asked.open();
    await proceed.ready;
    return result;
  };
  const request = track(run());
  const lock = lockKey(f, order.biz_ref, order.biz_type);
  try {
    expect(await within(asked.ready.then(() => true)), '应向渠道查询订单').toBe(true);
    await holdingBizLock(f, lock, async () => {
      proceed.open();
      const waiting = await untilWaiting(f, lock, 1, [request], WAIT_MS);
      expect(waiting, '更改成功清单前，结算应已在等待业务对象锁').toBe(true);
      const replacement = [SUCCESS[CHANNEL]];
      const changed = await sql`UPDATE app.config_items
        SET value = ${JSON.stringify(replacement)}::jsonb, version = version + 1,
          row_version = row_version + 1, updated_at = ${f.clock.now()}
        WHERE app_id = ${order.app_id} AND key = ${PAYMENT_KEY}
        RETURNING value`.execute(f.db);
      expect(changed.rows).toEqual([{ value: replacement }]);
    });
  } finally {
    proceed.open();
    await request.promise;
  }
}

type PaymentCase = { kind: 'configured' | 'waiting' } | { kind: 'invalid'; value: unknown };

export async function checkPaymentQuery(
  f: Fixture,
  source: 'returned' | 'expired',
  scenario: PaymentCase,
) {
  const state = scenario.kind === 'invalid' ? SUCCESS[CHANNEL] : CUSTOM_SUCCESS;
  await setConfig(f, PAYMENT_KEY, scenario.kind === 'invalid' ? scenario.value : [state]);
  const order = await seedPending(f, CHANNEL);
  const { channels, identity } = specChannels(f);
  const adapter = channels[CHANNEL];
  adapter.setTrade(
    order.out_trade_no,
    adapter.paid(identity[CHANNEL], order.amount_fen, tradeNo(CHANNEL), state),
  );
  if (source === 'expired') f.clock.set(order.expire_at);
  const job =
    source === 'returned'
      ? returnedQuery(order)
      : received('order.close', closePayload(order, 'expired'));
  await withNotify(f, channels, async ({ queue }) => {
    const kit = await jobKit(f, channels, { queue });
    const handle = await payJobHandler(kit);
    if (scenario.kind === 'waiting') {
      await changeWhileWaiting(f, order, adapter, () => handle(job));
    } else {
      await handle(job);
    }
    expect(adapter.queried).toEqual([order.out_trade_no]);
    await expectPaid(f, order, 0n);
    if (scenario.kind === 'invalid') {
      expect(alertsMentioning(kit.logs, [PAYMENT_KEY])).toHaveLength(1);
    }
  });
  await runEntitlement(f, order);
  await expectEntitlement(f, order, 'active', 0n);
}

export async function checkRefundFailureList(
  f: Fixture,
  source: 'notice' | 'query',
  invalid: unknown,
) {
  await setConfig(f, FAILURE_KEY, invalid);
  const { channels, identity } = refundChannels(f);
  const order = await seedPaid(f, await jobKit(f, channels), CHANNEL);
  const target = { type: 'pay_order', id: order.id } as const;
  const refund = await seedRefund(f, target, { amount_fen: order.amount_fen });
  await withNotify(f, channels, async ({ deliver, logs, queue }) => {
    const kit = await jobKit(f, channels, { queue });
    let reply: Delivery | undefined;
    if (source === 'notice') {
      const raw = refundNotice(channels, order, refund, { state: OTHER_STATE });
      reply = await deliver(CHANNEL, raw);
    } else {
      channels[CHANNEL].setRefund(
        refund.out_refund_no,
        refundedAnswer(
          identity[CHANNEL],
          refund,
          { outTradeNo: order.out_trade_no, channelTradeNo: order.channel_trade_no! },
          CHANNEL,
          { channelState: OTHER_STATE },
        ),
      );
      const handle = await payJobHandler(kit);
      await handle(refundQueryJob(f, refund));
    }
    expect(await refundRow(f, refund.id)).toMatchObject({
      status: 'PROCESSING',
      amount_fen: order.amount_fen,
    });
    if (reply) nacked(CHANNEL, reply);
    await expectPaid(f, order, 0n);
    await expectNoRefundVoucher(f);
    expect(alertsMentioning(source === 'notice' ? logs : kit.logs, [FAILURE_KEY])).toHaveLength(1);
  });
  await withAdmin(f, channels, async (admin) => {
    await answer(await admin.refund(target, refundBody(1)), 20001, { fields: ['amount_fen'] });
  });
}
