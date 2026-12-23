import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { type OrderSpec, type SeededOrder } from '../rights-credit/kit.ts';
import {
  TIMEOUT,
  alignmentDatabase,
  completes,
  harness,
  rightsNumber,
  type Harness,
} from './kit.ts';

const p = alignmentDatabase(createTestDatabase);

interface Scenario {
  readonly deduction?: bigint;
  readonly source?: 'API' | 'IMPORT';
  readonly another?: boolean;
  readonly refund?: boolean;
  readonly order?: OrderSpec;
}

async function reachWaiting(h: Harness, scenario: Scenario = {}) {
  const o = await h.order({ ...scenario.order, patch: { quantity: 2 } });
  expect(await completes(h.credit(o))).toMatchObject({ outcome: 'credited', bookedNFen: 1000n });
  const deduction = scenario.deduction ?? 400n;
  if (scenario.source === 'IMPORT') await h.importResult(o, 'PROCESSING', deduction);
  else await h.report(o, 'PROCESSING', deduction);
  if (scenario.another === true) await h.report(o, 'PROCESSING', 50n, { index: 2 });

  await completes(
    h.sync(o, {
      event: 'PLATFORM_SETTLED',
      estAfter: 800n,
      ...(scenario.refund === true ? { refundedQuantityAfter: 1 } : {}),
    }),
  );
  const [waiting, another] = await h.rightsRows(o);
  if (waiting === undefined) throw new Error('夹具应有待佣金的维权记录');
  expect(waiting).toMatchObject({
    status: 'WAIT_COMMISSION',
    platform_rights_no: rightsNumber(),
    deduction_commission_fen: deduction,
    source: scenario.source ?? 'API',
  });
  expect(await h.read(o)).toMatchObject({
    rights_pending: true,
    rebate_status: 'CREDITED',
    booked_n_fen: 1000n,
  });
  await expectPending(h, o, 'open');
  return { o, waiting, another };
}

async function expectPending(h: Harness, o: SeededOrder, status: 'open' | 'resolved') {
  expect(await h.pendingRows(o)).toEqual([
    expect.objectContaining({ reason: 'CLAWBACK_NO_COMMISSION', status }),
  ]);
}

async function moveToClawedBack(h: Harness, o: SeededOrder) {
  await h.report(o, 'SUCCEEDED', 1000n, { index: 9, full: true });
  expect(await h.read(o)).toMatchObject({ rebate_status: 'CLAWED_BACK', booked_n_fen: 0n });
}

async function funds(h: Harness, o: SeededOrder) {
  const { booked_base_fen, booked_n_fen, rebate_status } = await h.read(o);
  return {
    booked_base_fen,
    booked_n_fen,
    rebate_status,
    keys: await h.orderVoucherKeys(o),
    nets: await h.nets(o),
  };
}

async function persisted(h: Harness, o: SeededOrder) {
  return {
    order: await h.read(o),
    rights: await h.rightsRows(o),
    pending: await h.pendingRows(o),
    funds: await funds(h, o),
  };
}

async function expectSingleDeduction(h: Harness, o: SeededOrder) {
  const [before] = await h.rightsRows(o);
  const keys = await h.orderVoucherKeys(o);
  await h.report(o, 'SUCCEEDED', 400n);
  expect((await h.rightsRows(o))[0]).toMatchObject({ id: before?.id, status: 'SUCCEEDED' });
  // BR-FUND-08 ②：本次只扣 400，已入账联盟佣金 1000 − 400 = 600。
  expect(await h.read(o)).toMatchObject({
    rebate_status: 'CREDITED',
    booked_n_fen: 600n,
    rights_pending: false,
  });
  expect(await h.orderVoucherKeys(o)).toEqual(expect.arrayContaining(keys));
  expect(await h.clawbackKeys(o)).not.toEqual([]);
  const once = await persisted(h, o);
  await h.report(o, 'SUCCEEDED', 400n);
  expect(await persisted(h, o)).toEqual(once);
}

it(
  '[AC-B2-04zzt#12] 对照：等佣金后联盟成功并给出应扣佣金，同一笔结果只扣一次',
  async () => {
    const h = await harness(p.db);
    const { o } = await reachWaiting(h);
    await expectSingleDeduction(h, o);
    await expectPending(h, o, 'resolved');
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#21] 对照：已扣回订单的接口维权已失败，再报未带应扣佣金的成功时原记录重开，资金不变',
  async () => {
    const h = await harness(p.db);
    const o = await h.credited();
    await h.report(o, 'FAILED', 0n);
    const failed = await h.onlyRights(o);
    await moveToClawedBack(h, o);
    const before = await funds(h, o);
    await h.withoutDeduction(o);
    expect(await h.rightsRow(failed.id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await h.rightsRows(o)).toHaveLength(2);
    expect((await h.read(o)).rights_pending).toBe(false);
    expect(await h.pendingRows(o)).toEqual([]);
    expect(await funds(h, o)).toEqual(before);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#23] 对照：接口维权已失败，接口再报成功并给出应扣佣金时恢复原记录、留审计并扣一次',
  async () => {
    const h = await harness(p.db);
    const o = await h.credited();
    await h.report(o, 'FAILED', 0n);
    const failed = await h.onlyRights(o);
    expect(failed).toMatchObject({ source: 'API', status: 'FAILED' });
    const from = h.logs.length;
    await expectSingleDeduction(h, o);
    expect(await h.audits()).toEqual([
      expect.objectContaining({ target: `order_rights:${failed.id}` }),
    ]);
    expect(h.logs.slice(from)).toHaveLength(1);
  },
  TIMEOUT,
);

for (const [ac, label, deduction] of [
  [26, '带应扣佣金的成功', 400n],
  [27, '未带应扣佣金的成功', null],
] as const) {
  it(
    `[AC-B2-04zzt#${ac}] 对照：已扣回订单的一条待佣金维权收到${label}后关闭，另一条及待处理保留，资金不变`,
    async () => {
      const h = await harness(p.db);
      const o = await completes(h.credited({ patch: { quantity: 2 } }));
      await h.report(o, 'PROCESSING', 400n);
      await h.report(o, 'PROCESSING', 50n, { index: 2 });
      await completes(h.sync(o, { event: 'PLATFORM_SETTLED', estAfter: 800n }));
      await h.report(o, 'SUCCEEDED', 1000n, { index: 9, full: true });
      const [first, second] = await h.rightsRows(o);
      expect(first).toMatchObject({
        platform_rights_no: rightsNumber(),
        status: 'WAIT_COMMISSION',
      });
      expect(second).toMatchObject({
        platform_rights_no: rightsNumber(2),
        status: 'WAIT_COMMISSION',
      });
      const before = await h.read(o);
      expect(before).toMatchObject({
        rebate_status: 'CLAWED_BACK',
        booked_n_fen: 0n,
        rights_pending: true,
      });
      const pending = [
        expect.objectContaining({ reason: 'CLAWBACK_NO_COMMISSION', status: 'open' }),
      ];
      expect(await h.pendingRows(o)).toEqual(pending);
      const vouchers = await h.orderVoucherKeys(o);
      const nets = await h.nets(o);

      if (deduction === null) await h.withoutDeduction(o);
      else await h.report(o, 'SUCCEEDED', deduction);

      const rows = await h.rightsRows(o);
      expect(rows[0]).toMatchObject({ id: first?.id, status: 'SUCCEEDED' });
      expect(rows[1]).toEqual(second);
      expect(rows).toHaveLength(3);
      expect(await h.read(o)).toMatchObject({
        rebate_status: 'CLAWED_BACK',
        booked_n_fen: before.booked_n_fen,
        booked_base_fen: before.booked_base_fen,
        rights_pending: true,
      });
      expect(await h.pendingRows(o)).toEqual(pending);
      expect(await h.orderVoucherKeys(o)).toEqual(vouchers);
      expect(await h.nets(o)).toEqual(nets);
    },
    TIMEOUT,
  );
}

it(
  '[AC-B2-04zzx#1] 已扣回订单的接口维权失败后再报未带应扣佣金的成功，原记录重开为成功，留一条审计并告警一次，资金不变',
  async () => {
    const h = await harness(p.db);
    const o = await h.credited();
    await h.report(o, 'FAILED', 0n);
    const failed = await h.onlyRights(o);
    await moveToClawedBack(h, o);
    const before = await funds(h, o);
    expect(before.rebate_status).toBe('CLAWED_BACK');
    const rows = await h.rightsRows(o);
    expect(rows.find((row) => row.id === failed.id)).toMatchObject({
      source: 'API',
      status: 'FAILED',
    });
    const target = `order_rights:${failed.id}`;
    expect((await h.audits()).filter((row) => row.target === target)).toEqual([]);

    const from = h.logs.length;
    await h.withoutDeduction(o);
    const alerts = h.logs.slice(from);
    const once = await persisted(h, o);
    expect(once.rights).toHaveLength(rows.length);
    expect(once.rights).toContainEqual(
      expect.objectContaining({ id: failed.id, status: 'SUCCEEDED' }),
    );
    const reason = 'union_reported_success_after_closed';
    const audits = await h.audits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      app_id: failed.app_id,
      target,
      before: { status: 'FAILED' },
      after: { status: 'SUCCEEDED', reason },
    });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      app_id: failed.app_id,
      platform: o.platform,
      type: failed.type,
      rebate_status: before.rebate_status,
      alert: reason,
    });
    expect(once.funds).toEqual(before);
    expect(once.pending).toEqual([]);
    expect(once.order.rights_pending).toBe(false);

    await h.withoutDeduction(o);
    expect(await h.audits()).toEqual(audits);
    expect(await persisted(h, o)).toEqual(once);
  },
  TIMEOUT,
);
