import { sql } from 'kysely';
import { expect } from 'vitest';
import type { PayChannelCode } from '../../../../apps/api/src/modules/payment/domain/types.ts';
import {
  createRootLogger,
  type JobHandler,
} from '../../../../apps/api/src/modules/platform/index.ts';
import { createQueueRuntime } from '../../../../apps/api/src/modules/platform/queue/index.ts';
import { until } from '../close/kit.ts';
import { payOrder, type Fixture, type OrderRow } from '../orders/kit.ts';
import {
  orderRefundNotice,
  refundRow,
  refundVoucherOf,
  refundedAnswer,
  voucherShape,
  type RefundChannels,
  type RefundNotice,
  type RefundRow,
} from '../refund/kit.ts';
import { fulfillments, receiptOf, vouchers } from '../result/kit.ts';

export const WAIT_MS = 7_000;

export function gate() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { ready, open };
}

export async function within<T>(work: Promise<T>, ms = WAIT_MS): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | number | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function runtime(f: Fixture, entry: 'api' | 'worker') {
  return createQueueRuntime({
    entry,
    db: f.db,
    logger: createRootLogger({ entry, appEnv: 'test', level: 'error' }, { write: () => undefined }),
  });
}

export async function withWorker(
  f: Fixture,
  handle: JobHandler,
  run: () => Promise<void>,
): Promise<void> {
  const worker = runtime(f, 'worker');
  try {
    worker.register('pay', handle);
    await worker.start();
    await run();
  } finally {
    await worker.stop();
  }
}

export async function recoveryPending(f: Fixture, order: OrderRow): Promise<boolean> {
  const result = await sql<{ pending: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM pgboss.job
      WHERE name = 'pay' AND data->>'name' = 'biz.reconcile'
        AND data->'payload'->>'app_id' = ${order.app_id}
        AND data->'payload'->>'biz_type' = ${order.biz_type}
        AND data->'payload'->>'biz_ref' = ${order.biz_ref}
        AND state IN ('created', 'active', 'retry')
    ) AS pending
  `.execute(f.db);
  return result.rows[0]?.pending ?? false;
}

export async function drained(f: Fixture, order: OrderRow): Promise<void> {
  expect(await until(async () => !(await recoveryPending(f, order)), WAIT_MS)).toBe(true);
}

export function scriptRefund(channels: RefundChannels, order: OrderRow, refund: RefundRow) {
  const channel = order.pay_channel as PayChannelCode;
  const adapter = channels[channel];
  adapter.setRefund(
    refund.out_refund_no,
    refundedAnswer(
      adapter.own(order.app_id),
      refund,
      { outTradeNo: order.out_trade_no, channelTradeNo: order.channel_trade_no ?? '' },
      channel,
    ),
  );
}

export function refundNotice(
  channels: RefundChannels,
  order: OrderRow,
  refund: RefundRow,
  patch?: Partial<RefundNotice>,
) {
  const adapter = channels[order.pay_channel as PayChannelCode];
  const notice = orderRefundNotice(adapter.own(order.app_id), order, refund, patch);
  return adapter.refundNotification(notice).raw;
}

export async function expectPaid(
  f: Fixture,
  order: OrderRow,
  refundedFen: bigint,
  refunds: readonly RefundRow[] = [],
): Promise<void> {
  expect(await payOrder(f, order.id)).toMatchObject({
    status: 'PAID',
    biz_ref: order.biz_ref,
    amount_fen: order.amount_fen,
    refunded_fen: refundedFen,
    closed_at: null,
  });
  const books = await vouchers(f);
  expect(
    books.filter((book) => book.voucher_kind === 'PAY_RECEIPT' && book.biz_id === order.id),
  ).toEqual([receiptOf(order)]);
  for (const refund of refunds) {
    expect(await refundRow(f, refund.id)).toMatchObject({
      status: 'SUCCESS',
      amount_fen: refund.amount_fen,
    });
    const expected = refundVoucherOf(order, refund);
    const matching = books.filter((book) => book.uniq_key === expected.uniq_key);
    expect(matching.map(voucherShape)).toEqual([expected]);
  }
}

export async function expectEntitlement(
  f: Fixture,
  order: OrderRow,
  state: 'active' | 'revoked',
  refundedFen: bigint,
): Promise<void> {
  const rows = (await fulfillments(f)).filter(
    (row) => row.biz_type === order.biz_type && row.biz_ref === order.biz_ref,
  );
  expect(rows).toMatchObject([
    {
      app_id: order.app_id,
      biz_ref: order.biz_ref,
      state,
      last_pay_order_id: order.id,
      refunded_fen: refundedFen,
    },
  ]);
}
