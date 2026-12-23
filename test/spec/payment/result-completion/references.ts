import { expect } from 'vitest';
import { createBizRegistry } from '../../../../apps/api/src/modules/payment/application/biz-registry.ts';
import { adminChannels, ok, seedNeedsManual, withAdmin } from '../admin/kit.ts';
import { closeChannels, closePayload } from '../close/kit.ts';
import {
  createBody,
  enable,
  fixture,
  payOrder,
  success,
  withHttp,
  type Fixture,
  type OrderRow,
} from '../orders/kit.ts';
import { refundChannels, seedPaid, seedRefund } from '../refund/kit.ts';
import {
  BIZ,
  acked,
  jobKit,
  paidNotification,
  payJobHandler,
  queued,
  received,
  returnedQuery,
  seedPending,
  specChannels,
  withNotify,
} from '../result/kit.ts';
import { expectEntitlement, expectPaid, refundNotice, within } from './kit.ts';

type Registry = NonNullable<Parameters<typeof jobKit>[2]>['registry'];

export async function runEntitlement(f: Fixture, order: OrderRow, registry?: Registry) {
  const rows = await queued(f, order.app_id);
  const row = rows.find(
    (candidate) =>
      candidate.job === 'biz.reconcile' &&
      candidate.payload?.['biz_type'] === order.biz_type &&
      candidate.payload?.['biz_ref'] === order.biz_ref,
  );
  expect(row?.payload).toMatchObject({
    app_id: order.app_id,
    biz_type: order.biz_type,
    biz_ref: order.biz_ref,
  });
  const options = registry === undefined ? {} : { registry };
  const handle = await payJobHandler(await jobKit(f, specChannels(f).channels, options));
  await handle(received('biz.reconcile', row!.payload!));
}

export async function createOrders(f: Fixture, references: readonly string[]) {
  await enable(f);
  const orders: OrderRow[] = [];
  await withHttp(f, async (send) => {
    for (const ref of references) {
      const data = await success(await send('create', { body: createBody(ref, 'wechat_pay') }));
      expect(data).toMatchObject({ biz_ref: ref, status: 'PENDING' });
      orders.push(await payOrder(f, String(data['pay_order_id'])));
    }
  });
  return orders;
}

export async function settleNotices(f: Fixture, references: readonly string[]) {
  const orders = await createOrders(f, references);
  const { channels, identity } = specChannels(f);
  await withNotify(f, channels, async ({ deliver }) => {
    for (const order of orders) {
      const raw = paidNotification(channels, identity.wechat_pay, order).raw;
      const reply = await within(deliver('wechat_pay', raw));
      await expectPaid(f, order, 0n);
      expect(reply).toBeDefined();
      acked('wechat_pay', reply!);
      acked('wechat_pay', await deliver('wechat_pay', raw));
      await expectPaid(f, order, 0n);
    }
  });
  for (const order of orders) {
    await runEntitlement(f, order);
    await expectEntitlement(f, order, 'active', 0n);
  }
}

export async function settleQuery(f: Fixture, ref: string, kind: 'returned' | 'expired') {
  const order = (await createOrders(f, [ref]))[0]!;
  const channels = closeChannels(f);
  channels.wechat_pay.scriptPaid(order);
  const expired = received('order.close', closePayload(order, 'expired'));
  const job = kind === 'returned' ? returnedQuery(order) : expired;
  if (kind === 'expired') f.clock.set(order.expire_at);
  await withNotify(f, channels, async ({ queue }) => {
    const handle = await payJobHandler(await jobKit(f, channels, { queue }));
    const outcome = await within(
      handle(job).then(
        () => ({ completed: true }),
        (error: unknown) => ({ completed: false, error }),
      ),
    );
    await expectPaid(f, order, 0n);
    expect(outcome).toEqual({ completed: true });
  });
  await runEntitlement(f, order);
  await expectEntitlement(f, order, 'active', 0n);
}

export async function settleManual(f: Fixture, ref: string) {
  const channels = adminChannels(f);
  const order = await seedNeedsManual(f, 'alipay', { biz_ref: ref });
  channels.alipay.script(order, 'paid');
  await withAdmin(f, channels, async (admin) => {
    const reply = await within(admin.resolve(order.id, { stepUp: null }));
    await expectPaid(f, order, 0n);
    expect(reply).toBeDefined();
    await ok(reply!);
  });
  await runEntitlement(f, order);
  await expectEntitlement(f, order, 'active', 0n);
}

export async function settleFullRefund(f: Fixture, ref: string) {
  const { channels } = refundChannels(f);
  const kit = await jobKit(f, channels);
  const order = await seedPaid(f, kit, 'wechat_pay', { biz_ref: ref });
  const handle = await payJobHandler(kit);
  const payload = { app_id: order.app_id, biz_type: order.biz_type, biz_ref: order.biz_ref };
  await handle(received('biz.reconcile', payload));
  await expectEntitlement(f, order, 'active', 0n);
  const target = { type: 'pay_order', id: order.id } as const;
  const refund = await seedRefund(f, target, { amount_fen: order.amount_fen });
  await withNotify(f, channels, async ({ deliver }) => {
    const raw = refundNotice(channels, order, refund);
    const reply = await within(deliver('wechat_pay', raw));
    await expectPaid(f, order, refund.amount_fen, [refund]);
    expect(reply).toBeDefined();
    acked('wechat_pay', reply!);
  });
  await runEntitlement(f, order);
  await expectEntitlement(f, order, 'revoked', refund.amount_fen);
}

export async function settlePendingReferences(
  cases: readonly [PendingReference, ...PendingReference[]],
  registry?: Registry,
) {
  const first = cases[0].f;
  const { channels } = specChannels(first);
  const channel = 'wechat_pay';
  const orders = await Promise.all(
    cases.map(async ({ f, ref, bizType = BIZ }) => ({
      f,
      order: await seedPending(f, channel, { biz_ref: ref, biz_type: bizType }),
      identity: channels[channel].own(f.subject.app_id),
    })),
  );
  await withNotify(first, channels, async ({ deliver }) => {
    for (const { order, identity } of orders) {
      const raw = paidNotification(channels, identity, order).raw;
      const reply = await within(deliver(channel, raw));
      expect(reply).toBeDefined();
      acked(channel, reply!);
    }
  });
  for (const { f, order } of orders) await expectPaid(f, order, 0n);
  for (const { f, order } of orders) {
    await runEntitlement(f, order, registry);
    await expectEntitlement(f, order, 'active', 0n);
  }
}

interface PendingReference {
  readonly f: Fixture;
  readonly ref: string;
  readonly bizType?: string;
}

export async function settleSharedReference(f: Fixture, scope: 'apps' | 'types') {
  const ref = '订单甲';
  if (scope === 'apps') {
    await settlePendingReferences([
      { f, ref },
      { f: await fixture(f.s), ref },
    ]);
    return;
  }
  const registry = createBizRegistry('test');
  const entry = { ...registry.get(BIZ)!, code: 'test_other_item' };
  await settlePendingReferences(
    [
      { f, ref },
      { f, ref, bizType: entry.code },
    ],
    {
      get: (code) => (code === entry.code ? entry : registry.get(code)),
      list: () => [...registry.list(), entry],
    },
  );
}
