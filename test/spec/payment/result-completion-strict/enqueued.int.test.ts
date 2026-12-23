import { addFen, subFen } from '@couli/money';
import { expect, it } from 'vitest';
import { fixture, payOrder, suite } from '../orders/kit.ts';
import { refundChannels, seedRefund } from '../refund/kit.ts';
import {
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
  withWorker,
  within,
} from '../result-completion/kit.ts';

const s = suite();

it('[AC-B2-15zc#1] 开通和前次重算未结束时，每笔退款都应提交重算，退完撤销权益', async () => {
  const f = await fixture(s);
  const { channels, identity } = refundChannels(f);
  const channel = 'wechat_pay';
  const order = await seedPending(f, channel);

  await withNotify(f, channels, async ({ deliver, queue }) => {
    const handle = await payJobHandler(await jobKit(f, channels, { queue }));
    const payment = paidNotification(channels, identity[channel], order).raw;
    const paidReply = await within(deliver(channel, payment));
    expect(paidReply).toBeDefined();
    acked(channel, paidReply!);
    const paid = await payOrder(f, order.id);
    const target = { type: 'pay_order', id: paid.id } as const;
    const partial = 2_345n;
    const remaining = subFen(paid.amount_fen, addFen(partial, partial));
    const amounts = [partial, partial, remaining];
    const finish = gate();
    let committed = gate();
    let commits = 0;

    function waitForCommit() {
      const signal = committed.ready.then(() => true);
      return within(signal, 10_000);
    }

    const processJob: typeof handle = async (job) => {
      await handle(job);
      if (job.name !== 'biz.reconcile') return;
      if (job.payload['app_id'] !== paid.app_id) return;
      if (job.payload['biz_type'] !== paid.biz_type) return;
      if (job.payload['biz_ref'] !== paid.biz_ref) return;

      commits++;
      committed.open();
      await within(finish.ready, 120_000);
    };

    await withWorker(f, processJob, async () => {
      const refunds = [];
      try {
        expect(await waitForCommit()).toBe(true);
        expect(commits).toBe(1);
        for (const [index, amount] of amounts.entries()) {
          const n = index + 1;
          const refund = await seedRefund(f, target, { amount_fen: amount });
          refunds.push(refund);
          const notice = refundNotice(channels, paid, refund);
          committed = gate();
          const reply = await within(deliver(channel, notice));
          const label = `第 ${n} 笔退款`;
          expect(reply, `${label}应在时限内应答`).toBeDefined();
          acked(channel, reply!);

          const submitted = await waitForCommit();
          expect(submitted, `${label}应在 10 秒内提交新的重算`).toBe(true);
          expect(commits, `${label}后的重算提交次数`).toBe(1 + n);
        }
      } finally {
        finish.open();
      }

      await drained(f, paid);
      expect(commits).toBe(1 + amounts.length);
      await expectPaid(f, paid, paid.amount_fen, refunds);
      const books = await vouchers(f);
      expect(books.filter((book) => book.voucher_kind === 'PAY_REFUND')).toHaveLength(3);
      await expectEntitlement(f, paid, 'revoked', paid.amount_fen);
    });
  });
}, 120_000);
