import { expect, it } from 'vitest';
import { createBizRegistry } from '../../../../apps/api/src/modules/payment/application/biz-registry.ts';
import { fixture, payOrder, suite, user } from '../orders/kit.ts';
import { refundChannels, refundQueryJob, seedRefund } from '../refund/kit.ts';
import {
  AMOUNT,
  BIZ,
  acked,
  jobKit,
  paidNotification,
  payJobHandler,
  seedPending,
  vouchers,
  withNotify,
} from '../result/kit.ts';
import {
  drained,
  expectEntitlement,
  expectPaid,
  gate,
  refundNotice,
  refundQueueRollback,
  scriptRefund,
  withWorker,
  within,
} from './kit.ts';

const s = suite();

it.each([
  ['开通后的全额退款通知撤销权益', 0n, AMOUNT, 'notify', false],
  ['两笔部分退款退完后撤销权益', 2_345n, 10_000n, 'notify', false],
  ['两笔部分退款未退完时仍有效并记录合计', 2_345n, 4_000n, 'notify', false],
  ['查询确认全额退款后撤销权益', 0n, AMOUNT, 'query', false],
  ['标识达到契约长度上限时全额退款正常撤销权益', 0n, AMOUNT, 'notify', true],
  [
    '标识达到契约长度上限且单号为中文时全额退款正常撤销权益',
    0n,
    AMOUNT,
    'notify',
    true,
    '货'.repeat(64),
  ],
] as const)(
  '[AC-B2-15za#1] %s',
  async (_label, first, last, source, max, reference = 'r'.repeat(64)) => {
    const base = await fixture(s);
    const appId = base.subject.app_id.padEnd(32, 'a');
    const f = max
      ? { ...base, subject: { app_id: appId, user_id: await user(base.db, appId, base.clock) } }
      : base;
    const bizType = max ? BIZ.padEnd(64, 'x') : BIZ;
    const registry = createBizRegistry('test');
    const entry = { ...registry.get(BIZ)!, code: bizType };
    const testRegistry = {
      get: (code: string) => (code === bizType ? entry : registry.get(code)),
      list: () => [entry],
    };
    const { channels, identity } = refundChannels(f);
    const channel = 'wechat_pay';
    const order = await seedPending(f, channel, {
      biz_type: bizType,
      ...(max ? { biz_ref: reference } : {}),
    });
    const committed = gate();
    const finish = gate();

    await withNotify(f, channels, async ({ deliver, queue }) => {
      const kit = await jobKit(f, channels, { queue, registry: testRegistry });
      const handle = await payJobHandler(kit);
      const payment = paidNotification(channels, identity[channel], order).raw;
      acked(channel, await deliver(channel, payment));
      const paid = await payOrder(f, order.id);
      const target = { type: 'pay_order', id: paid.id } as const;
      let holdNext = first === 0n;
      await withWorker(
        f,
        async (job) => {
          await handle(job);
          if (holdNext && job.name === 'biz.reconcile' && job.payload['biz_ref'] === paid.biz_ref) {
            holdNext = false;
            committed.open();
            await finish.ready;
          }
        },
        async () => {
          try {
            const refunds = [];
            if (first > 0n) {
              await drained(f, paid);
              holdNext = true;
              const partial = await seedRefund(f, target, { amount_fen: first });
              acked(channel, await deliver(channel, refundNotice(channels, paid, partial)));
              refunds.push(partial);
            }
            expect(await within(committed.ready.then(() => true))).toBe(true);
            await expectEntitlement(f, paid, 'active', first);
            const final = await seedRefund(f, target, { amount_fen: last });
            refunds.push(final);
            if (source === 'notify') {
              acked(channel, await deliver(channel, refundNotice(channels, paid, final)));
            } else {
              scriptRefund(channels, paid, final);
              await handle(refundQueryJob(f, final));
            }
            const total = first + last;
            await expectPaid(f, paid, total, refunds);
            finish.open();
            await drained(f, paid);
            const state = total === paid.amount_fen ? 'revoked' : 'active';
            await expectEntitlement(f, paid, state, total);
          } finally {
            finish.open();
          }
        },
      );
    });
  },
  60_000,
);

it('[AC-B2-15za#22] 开通及每次重算尚未完成时，两笔同额部分退款和最后一笔退款均结算成功，最终撤销权益', async () => {
  const f = await fixture(s);
  const { channels, identity } = refundChannels(f);
  const channel = 'wechat_pay';
  const order = await seedPending(f, channel);
  const finish = gate();
  const committed = Array.from({ length: 4 }, () => gate());
  let reached = 0;

  await withNotify(f, channels, async ({ deliver, queue }) => {
    const handle = await payJobHandler(await jobKit(f, channels, { queue }));
    const payment = paidNotification(channels, identity[channel], order).raw;
    const paidReply = await within(deliver(channel, payment));
    expect(paidReply).toBeDefined();
    acked(channel, paidReply!);
    const paid = await payOrder(f, order.id);
    const target = { type: 'pay_order', id: paid.id } as const;
    const partial = 2_345n;
    const amounts = [partial, partial, paid.amount_fen - partial - partial];
    await withWorker(
      f,
      async (job) => {
        await handle(job);
        if (
          job.name === 'biz.reconcile' &&
          job.payload['app_id'] === paid.app_id &&
          job.payload['biz_type'] === paid.biz_type &&
          job.payload['biz_ref'] === paid.biz_ref
        ) {
          committed[reached++]?.open();
          await finish.ready;
        }
      },
      async () => {
        const refunds = [];
        const replies = [];
        try {
          expect(await within(committed[0]!.ready.then(() => true))).toBe(true);
          for (const [index, amount] of amounts.entries()) {
            const refund = await seedRefund(f, target, { amount_fen: amount });
            refunds.push(refund);
            replies.push(await within(deliver(channel, refundNotice(channels, paid, refund))));
            await within(committed[index + 1]!.ready, 5_000);
          }
        } finally {
          finish.open();
        }
        await drained(f, paid);
        for (const reply of replies) {
          expect(reply).toBeDefined();
          acked(channel, reply!);
        }
        await expectPaid(f, paid, paid.amount_fen, refunds);
        const refundVouchers = (await vouchers(f)).filter(
          (book) => book.voucher_kind === 'PAY_REFUND',
        );
        expect(refundVouchers).toHaveLength(3);
        await expectEntitlement(f, paid, 'revoked', paid.amount_fen);
      },
    );
  });
}, 60_000);

it('[AC-B2-15za#23] 队列未登记重算任务时退款查询失败并回滚，恢复队列后重试结算并撤销权益', async () => {
  await refundQueueRollback(await fixture(s), 'null');
}, 60_000);
