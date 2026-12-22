import type { KyselyPlugin } from 'kysely';
import { expect, it } from 'vitest';
import { fixture, payOrder, setConfig, suite } from '../orders/kit.ts';
import {
  AMOUNT,
  NOT_LISTED,
  REFUND_SUCCESS,
  anomalyRow,
  answer,
  refundBody,
  refundChannels,
  refundRow,
  reverseAnomalyEntries,
  seedAnomaly,
  seedPaid,
  seedRefund,
  seededRefundNo,
  withAdmin,
} from '../refund/kit.ts';
import {
  acked,
  fulfillments,
  jobKit,
  nacked,
  paidNotification,
  payJobHandler,
  received,
  seedPending,
  vouchers,
  withNotify,
} from '../result/kit.ts';
import { concurrentRefunds, concurrentResolve, poolSuite } from './concurrency.ts';
import {
  drained,
  expectEntitlement,
  expectPaid,
  recoveryPending,
  refundNotice,
  withWorker,
} from './kit.ts';
import {
  runEntitlement,
  settleFullRefund,
  settleManual,
  settleNotices,
  settleQuery,
} from './references.ts';

const s = suite();
const pools = poolSuite();

it.each(['已完成', '仍在排队'] as const)(
  '[AC-B2-15za#11] 对照：早先开通任务%s时，退款后权益撤销且重复处理只记一次',
  async (initial) => {
    const f = await fixture(s);
    const { channels, identity } = refundChannels(f);
    const pending = await seedPending(f, 'wechat_pay');
    await withNotify(f, channels, async ({ deliver }) => {
      const payment = paidNotification(channels, identity.wechat_pay, pending).raw;
      acked('wechat_pay', await deliver('wechat_pay', payment));
      const paid = await payOrder(f, pending.id);
      const handle = await payJobHandler(await jobKit(f, channels));
      if (initial === '已完成') {
        await withWorker(f, handle, () => drained(f, paid));
        await expectEntitlement(f, paid, 'active', 0n);
      } else {
        expect(await recoveryPending(f, paid)).toBe(true);
      }
      const target = { type: 'pay_order', id: paid.id } as const;
      const refund = await seedRefund(f, target, { amount_fen: paid.amount_fen });
      const raw = refundNotice(channels, paid, refund);
      acked('wechat_pay', await deliver('wechat_pay', raw));
      await withWorker(f, handle, () => drained(f, paid));
      await expectEntitlement(f, paid, 'revoked', paid.amount_fen);
      acked('wechat_pay', await deliver('wechat_pay', raw));
      await runEntitlement(f, paid);
      await expectPaid(f, paid, paid.amount_fen, [refund]);
      await expectEntitlement(f, paid, 'revoked', paid.amount_fen);
    });
  },
  60_000,
);

it('[AC-B2-15za#12] 对照：异常收款退完后既有权益保持原样', async () => {
  const f = await fixture(s);
  const { channels, identity } = refundChannels(f);
  const kit = await jobKit(f, channels);
  const handle = await payJobHandler(kit);
  const { anomaly, order: closed } = await seedAnomaly(f, kit, 'wechat_pay', { withOrder: true });
  const paid = await seedPaid(f, kit, 'wechat_pay', { biz_ref: closed!.biz_ref });
  const payload = { app_id: paid.app_id, biz_type: paid.biz_type, biz_ref: paid.biz_ref };
  await handle(received('biz.reconcile', payload));
  await expectEntitlement(f, paid, 'active', 0n);
  const target = { type: 'pay_anomaly', id: anomaly.id } as const;
  const refund = await seedRefund(f, target, { amount_fen: anomaly.amount_fen });
  const notice = channels.wechat_pay.refundNotification({
    identity: identity.wechat_pay,
    outRefundNo: refund.out_refund_no,
    outTradeNo: anomaly.out_trade_no,
    channelTradeNo: anomaly.channel_trade_no,
    totalFen: anomaly.amount_fen,
    refundFen: refund.amount_fen,
    state: REFUND_SUCCESS.wechat_pay,
  });
  await withNotify(f, channels, async ({ deliver }) => {
    acked('wechat_pay', await deliver('wechat_pay', notice.raw));
  });
  await withWorker(f, handle, () => drained(f, paid));
  await expectEntitlement(f, paid, 'active', 0n);
  await expectPaid(f, paid, 0n);
  expect(await payOrder(f, closed!.id)).toMatchObject({ status: 'CLOSED', refunded_fen: 0n });
  expect(await refundRow(f, refund.id)).toMatchObject({
    status: 'SUCCESS',
    amount_fen: refund.amount_fen,
  });
  expect(await anomalyRow(f, anomaly.id)).toMatchObject({ refunded_fen: refund.amount_fen });
  const reverse = (await vouchers(f)).filter((book) => book.uniq_key.includes(refund.id));
  expect(reverse.map((book) => book.entries)).toEqual([reverseAnomalyEntries(anomaly, refund)]);
}, 60_000);

it('[AC-B2-15za#13] 对照：退款通知的事务失败时整体回滚，渠道重发后成功', async () => {
  const f = await fixture(s);
  const { channels } = refundChannels(f);
  const kit = await jobKit(f, channels);
  const order = await seedPaid(f, kit, 'wechat_pay');
  const handle = await payJobHandler(kit);
  const payload = { app_id: order.app_id, biz_type: order.biz_type, biz_ref: order.biz_ref };
  await handle(received('biz.reconcile', payload));
  const target = { type: 'pay_order', id: order.id } as const;
  const refund = await seedRefund(f, target, { amount_fen: order.amount_fen });
  const raw = refundNotice(channels, order, refund);
  let failOnce = true;
  const fault: KyselyPlugin = {
    transformQuery({ node }) {
      if (
        failOnce &&
        node.kind === 'InsertQueryNode' &&
        node.into?.table.identifier.name === 'pay_notifications'
      ) {
        failOnce = false;
        throw new Error('测试数据库暂时无法留存通知');
      }
      return node;
    },
    transformResult: ({ result }) => Promise.resolve(result),
  };
  const before = await vouchers(f);
  await withNotify({ ...f, db: f.db.withPlugin(fault) }, channels, async ({ deliver }) => {
    nacked('wechat_pay', await deliver('wechat_pay', raw));
    expect(await refundRow(f, refund.id)).toMatchObject({
      status: 'PROCESSING',
      amount_fen: refund.amount_fen,
    });
    await expectPaid(f, order, 0n);
    await expectEntitlement(f, order, 'active', 0n);
    expect(await vouchers(f)).toEqual(before);
    expect(await recoveryPending(f, order)).toBe(false);
    acked('wechat_pay', await deliver('wechat_pay', raw));
  });
  await runEntitlement(f, order);
  await expectPaid(f, order, refund.amount_fen, [refund]);
  await expectEntitlement(f, order, 'revoked', refund.amount_fen);
}, 60_000);

it('[AC-B2-15za#14] 对照：缓存有效时两个渠道的并发退款通知成功', async () => {
  await concurrentRefunds(pools, 'fresh');
}, 60_000);

it('[AC-B2-15za#15] 对照：缓存有效时后台并发立即查询成功', async () => {
  await concurrentResolve(pools, 'fresh');
}, 60_000);

it('[AC-B2-15za#16] 对照：退款通知按配置的成功状态结算', async () => {
  const f = await fixture(s);
  const { channels } = refundChannels(f);
  const state = NOT_LISTED.wechat_pay;
  await setConfig(f, 'pay.wechat_pay.refund_success_states', [state]);
  const order = await seedPaid(f, await jobKit(f, channels), 'wechat_pay');
  const target = { type: 'pay_order', id: order.id } as const;
  const refund = await seedRefund(f, target, { amount_fen: order.amount_fen });
  await withNotify(f, channels, async ({ deliver }) => {
    const raw = refundNotice(channels, order, refund, { state });
    acked('wechat_pay', await deliver('wechat_pay', raw));
  });
  await runEntitlement(f, order);
  await expectPaid(f, order, refund.amount_fen, [refund]);
  await expectEntitlement(f, order, 'revoked', refund.amount_fen);
}, 60_000);

it.each(['状态不在清单', '金额不符', '退款单号未知'] as const)(
  '[AC-B2-15za#17] 对照：%s时退款继续占用额度，通知不应答成功',
  async (kind) => {
    const f = await fixture(s);
    const { channels } = refundChannels(f);
    const order = await seedPaid(f, await jobKit(f, channels), 'wechat_pay');
    const target = { type: 'pay_order', id: order.id } as const;
    const refund = await seedRefund(f, target, { amount_fen: AMOUNT });
    const patch =
      kind === '状态不在清单'
        ? { state: NOT_LISTED.wechat_pay }
        : kind === '金额不符'
          ? { refundFen: AMOUNT - 1n }
          : { outRefundNo: seededRefundNo() };
    const before = await vouchers(f);
    await withNotify(f, channels, async ({ deliver }) => {
      const raw = refundNotice(channels, order, refund, patch);
      nacked('wechat_pay', await deliver('wechat_pay', raw));
    });
    const processing = await refundRow(f, refund.id);
    expect(processing).toMatchObject({ status: 'PROCESSING', amount_fen: AMOUNT });
    await expectPaid(f, order, 0n);
    expect(await vouchers(f)).toEqual(before);
    expect(await fulfillments(f)).toEqual([]);
    expect(await recoveryPending(f, order)).toBe(false);
    await withAdmin(f, channels, async (admin) => {
      await answer(await admin.refund(target, refundBody(1)), 20001, { fields: ['amount_fen'] });
    });
  },
  60_000,
);

it('[AC-B2-15za#18] 对照：字母、数字、短横线和冒号组成的单号照常结算', async () => {
  const ref = 'sku-12:pickup';
  await settleNotices(await fixture(s), [ref]);
  await settleQuery(await fixture(s), ref, 'returned');
  await settleQuery(await fixture(s), ref, 'expired');
  await settleManual(await fixture(s), ref);
  await settleFullRefund(await fixture(s), ref);
}, 60_000);
