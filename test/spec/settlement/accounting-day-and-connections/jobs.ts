import { expect } from 'vitest';
import { creditedOnce, fixture, p0 } from '../batch-executor/kit.ts';
import * as bills from '../bill-follow-union/kit.ts';
import { creditKey, userCreditLines } from '../credit/kit.ts';
import { JD_SWITCH } from '../refund-r9-baseline/kit.ts';
import { beneficiaryItemOf } from '../worker/credit-kit.ts';
import { BILL, BILL_DAY, receivedJob, setConfig } from '../worker/kit.ts';
import { completed, worker, type Suite } from './kit.ts';

export async function credits(s: Suite, max: number) {
  const f = await fixture(s.db);
  const { h, appId } = f;
  await setConfig(s.db, appId, 'credit.enabled.taobao', true);
  await setConfig(s.db, appId, 'settle.auto.enabled', true);
  const regular = await h.order(p0(`regular-${appId}`));
  const earlier = await h.order({
    people: [
      { role: 'self', ratioBp: 5000 },
      { role: 'direct', ratioBp: 1000, state: 'frozen' },
      { role: 'indirect', ratioBp: 500 },
    ],
  });
  expect(await h.credit(earlier)).toMatchObject({ outcome: 'credited' });
  const [due] = await h.obligations();
  expect(due).toMatchObject({ status: 'open', role: 'direct', order_id: earlier.orderId });
  await h.setRisk(s.db, earlier.user('direct'), 'normal');
  const batch = await f.batch([regular]);
  const itemId = await beneficiaryItemOf(h, batch.batchId, earlier, due!);

  await s.run(max, async (db) => {
    const w = await worker(db, f.clock, { publish: h.publish });
    await completed(w.execute(appId, batch.batchId));
    expect((await f.stored(batch)).status).toBe('DONE');
    await creditedOnce(f, regular);
    expect((await f.itemOf(batch, regular)).result).toBe('credited');
    const item = await s.db
      .selectFrom('settle_batch_items')
      .select(['result', 'amount_fen'])
      .where('id', '=', itemId)
      .executeTakeFirst();
    expect(item).toEqual({ result: 'credited', amount_fen: 85n });
    expect(await h.obligations()).toMatchObject([{ status: 'done', closed_ref: itemId }]);
    expect(await h.balance(earlier.user('direct'))).toBe(85n);
    expect(await h.voucherLines(creditKey(earlier, 'direct'))).toEqual(
      userCreditLines(earlier, 'direct', 85n),
    );
    const checks = w.queue.sent.filter((job) => job.queue === 'ledger-credit-postcheck');
    expect(checks).toHaveLength(2);
    for (const o of [regular, earlier]) {
      expect(checks).toContainEqual(
        expect.objectContaining({
          name: 'credit_postcheck',
          payload: expect.objectContaining({ app_id: appId, order_id: o.orderId }),
        }),
      );
    }
  });
}

export async function jdBatch(s: Suite, max: number) {
  const f = await fixture(s.db);
  await setConfig(s.db, f.appId, 'credit.enabled.jd', true);
  await setConfig(s.db, f.appId, 'settle.auto.enabled', true);
  await setConfig(s.db, f.appId, JD_SWITCH, true);
  const o = await f.h.order({ platform: 'jd', patch: { quantity: 2, refunded_quantity: 2 } });
  const batch = await f.batch([o], { platform: 'jd' });
  await s.run(max, async (db) => {
    const w = await worker(db, f.clock, { publish: f.h.publish });
    await completed(w.execute(f.appId, batch.batchId));
  });
  expect((await f.stored(batch)).status).toBe('DONE');
  expect(await f.h.read(o)).toMatchObject({ rebate_status: 'VOID', reason: 'REFUND' });
  expect((await f.itemOf(batch, o)).result).toBe('skipped');
  expect(await f.h.voucherKeys()).toEqual([]);
}

export async function bill(s: Suite, max: number) {
  const a = await bills.app(s.db);
  await bills.creditOn(a);
  await bills.setConfig(a, 'settle.batch.match_tolerance_fen', 5);
  await bills.setConfig(a, 'settle.batch.max_orders', 2);
  const list: bills.Seeded[] = [];
  for (const suffix of ['03', '01', '02']) {
    list.push(
      await bills.seedOrder(a, {
        subOrderId: `${a.appId}-${suffix}`,
        snapshotN: 1105n,
        settleFen: 1100n,
      }),
    );
  }
  await bills.seedOrder(a, { snapshotN: 1100n, settleFen: 1100n, hold: true });
  await s.run(max, async (db) => {
    const w = await worker(db, a.clock, bills.eventBus(a));
    const job = receivedJob(BILL, {
      app_id: a.appId,
      platform: 'taobao',
      accounting_date: BILL_DAY,
    });
    await completed(w.handle(job));
  });
  expect(await bills.billRow(a)).toMatchObject({ bill_id: '2032-06', held_count: 1 });
  const batches = await bills.batchesOf(a);
  expect(batches).toHaveLength(2);
  const items = await bills.itemsOf(a);
  expect(items).toHaveLength(3);
  for (const b of batches) {
    expect(b).toMatchObject({ kind: 'main', platform: 'taobao', status: 'DRAFT' });
    const group = items.filter((i) => i.batch_id === b.batch_id);
    expect(b.order_count).toBe(group.length);
    const expected = group.length === 2 ? list.slice(1) : list.slice(0, 1);
    expect(group.map((i) => i.order_id).sort()).toEqual(expected.map((o) => o.orderId).sort());
  }
  for (const o of list) {
    expect(await bills.itemsFor(a, o)).toMatchObject([{ b_settle_fen: 1100n }]);
    expect((await bills.orderRow(a, o)).commission_version).toBe(1);
    expect((await bills.versionsOf(a, o)).totals).toMatchObject([
      { commission_version: 1, base_fen: 1105n },
    ]);
  }
  expect(await bills.diffsOf(a)).toEqual([]);
}
