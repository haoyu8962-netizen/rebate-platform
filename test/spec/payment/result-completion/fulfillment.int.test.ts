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
  withNotify,
} from '../result/kit.ts';
import {
  drained,
  expectEntitlement,
  expectPaid,
  gate,
  refundNotice,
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
] as const)(
  '[AC-B2-15za#1] %s',
  async (_label, first, last, source, max) => {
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
      ...(max ? { biz_ref: 'r'.repeat(64) } : {}),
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
