import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import { expect, vi } from 'vitest';
import {
  lockOrderKey,
  type OrderRebatePortFactory,
  type OrderSyncRebatePort,
} from '../../../../apps/api/src/modules/orders/index.ts';
import { loadConfig } from '../../../../apps/api/src/modules/platform/index.ts';
import { harness } from '../clawback/kit.ts';
import type { Harness, SeededOrder } from '../credit/kit.ts';
import { at } from '../rebate/kit.ts';
import { JD_SWITCH, baselineOf, moneyOf } from '../refund-r9-baseline/kit.ts';
import {
  FAKE_CRYPTO,
  ROOT,
  fakeQueue,
  setConfig,
  silentRootLogger,
  workerContext,
} from '../worker/kit.ts';
import { completed, type Store, type Suite } from './kit.ts';

interface Entry {
  imports: { module?: unknown }[];
}

// 使用 worker 入口交给订单模块的组合端口。只装配订单模块，由调用方直接提供同步事务。
async function sync(
  db: Store,
  h: Pick<Harness, 'clock' | 'publish'>,
  o: SeededOrder,
  action: (trx: Transaction<DB>, port: OrderSyncRebatePort) => Promise<void>,
) {
  const { AppModule } = (await import(new URL('apps/api/src/app.module.ts', ROOT).href)) as {
    AppModule: { forEntry(options: object): Entry };
  };
  const { OrdersModule } = (await import(
    new URL('apps/api/src/modules/orders/index.ts', ROOT).href
  )) as { OrdersModule: { forWorker(options: { rebate: OrderRebatePortFactory }): unknown } };
  const clock = h.clock;
  const logger = silentRootLogger();
  const events = { publish: h.publish };
  const spy = vi.spyOn(OrdersModule, 'forWorker');
  let entry: Entry;
  let build: OrderRebatePortFactory;
  try {
    entry = AppModule.forEntry({
      entry: 'worker',
      config: loadConfig({ APP_ENV: 'test' }),
      clock,
      logger,
    });
    build = spy.mock.calls[0]![0].rebate;
  } finally {
    spy.mockRestore();
  }
  const module = entry.imports.find((item) => item.module === OrdersModule);
  const context = await workerContext(module, {
    db,
    clock,
    logger,
    events,
    crypto: FAKE_CRYPTO,
    queue: fakeQueue(),
  });
  try {
    const port = build({ db, clock, logger, events });
    await completed(
      db.transaction().execute(async (trx) => {
        await lockOrderKey(trx, o.platform, o.subOrderId);
        await action(trx, port);
      }),
    );
  } finally {
    await context.close();
  }
}

export async function imported(s: Suite, max: number, refunded: boolean) {
  const h = await harness(s.db);
  h.clock.set('2032-08-01T09:00:00+08:00');
  const received = at('2032-06-30T16:01:00Z');
  await setConfig(s.db, h.appId, JD_SWITCH, true);
  const o = await h.order({
    platform: 'jd',
    seqs: [],
    patch: {
      platform_status: 'RECEIVED',
      rebate_status: 'UNATTRIBUTED',
      received_at: received,
      settle_period: null,
      quantity: 2,
      refunded_quantity: refunded ? 2 : 0,
    },
  });
  await s.run(max, (db) =>
    sync(db, h, o, (trx, port) =>
      port.onImported(trx, {
        app_id: h.appId,
        order_id: o.orderId,
        attr_at: o.attrAt,
        attributed: true,
        platform_status: 'RECEIVED',
        received_at: received,
        snapshot: 'existing',
      }),
    ),
  );
  if (refunded) {
    expect(await h.read(o)).toMatchObject({ rebate_status: 'VOID', reason: 'REFUND' });
  } else {
    expect(await h.read(o)).toMatchObject({
      rebate_status: 'WAITING',
      received_synced_at: h.clock.now(),
      settle_period: '2032-07',
    });
  }
  expect(await h.voucherKeys()).toEqual([]);
}

export async function unmapped(s: Suite, max: number) {
  const h = await harness(s.db);
  const o = await h.order();
  await setConfig(s.db, h.appId, 'order_sync.unmapped_status_hold.enabled', false);
  await s.run(max, (db) =>
    sync(db, h, o, (trx, port) =>
      port.onUnmappedStatus(
        trx,
        { app_id: h.appId, order_id: o.orderId, attr_at: o.attrAt, rebate_status: 'WAITING' },
        { event: null, raw_status: 'synthetic-unmapped' },
      ),
    ),
  );
  expect(await h.read(o)).toMatchObject({
    rebate_status: 'WAITING',
    hold: false,
    hold_reason: null,
  });
  expect(await h.history(o)).toEqual([]);
}

export async function updated(s: Suite, max: number, kind: 'estimate' | 'refund') {
  const h = await harness(s.db);
  const refund = kind === 'refund';
  const key = refund ? JD_SWITCH : 'settle.estimate_change_diff.enabled';
  await setConfig(s.db, h.appId, key, false);
  const o = await h.credited({
    platform: refund ? 'jd' : 'taobao',
    patch: { quantity: 3, refunded_quantity: 0, est_commission_fen: 1000n },
  });
  const before = await h.read(o);
  const money = await moneyOf(h, o);
  const estimate = refund ? 1000n : 600n;
  const quantity = refund ? 1 : 0;
  await s.run(max, (db) =>
    sync(db, h, o, async (trx, port) => {
      await trx
        .updateTable('orders')
        .set({
          est_commission_fen: estimate,
          refunded_quantity: quantity,
          row_version: before.row_version + 1,
          updated_at: h.clock.now(),
        })
        .where('app_id', '=', h.appId)
        .where('order_id', '=', o.orderId)
        .execute();
      await port.onUpdated(
        trx,
        {
          app_id: h.appId,
          order_id: o.orderId,
          attr_at: o.attrAt,
          from_status: 'SETTLED',
          to_status: 'SETTLED',
          rule: 'P15',
          received_at: before.received_at,
          est_before: before.est_commission_fen,
          est_after: estimate,
          settle_commission_fen: before.settle_commission_fen,
          attributed_now: false,
        },
        { event: 'PLATFORM_SETTLED', raw_status: 'synthetic' },
      );
    }),
  );
  expect(await h.read(o)).toMatchObject({
    rebate_status: 'CREDITED',
    booked_n_fen: 1000n,
    booked_base_fen: 850n,
    est_commission_fen: estimate,
    refunded_quantity: quantity,
  });
  expect(await moneyOf(h, o)).toEqual(money);
  expect(await h.reconDiffs()).toEqual([]);
  if (refund) expect(await baselineOf(s.db, h.appId, o.orderId)).toBe(1);
}
