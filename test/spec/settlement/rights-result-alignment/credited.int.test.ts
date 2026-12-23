import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { getOrderNets } from '../../../../apps/api/src/modules/ledger/index.ts';
import { createBeneficiaryCredit } from '../../../../apps/api/src/modules/settlement/credit/beneficiary/index.ts';
import { DEFAULT_PEOPLE } from '../credit/kit.ts';
import { LATER, type OrderSpec, type SeededOrder } from '../rights-credit/kit.ts';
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

function expectAlert(
  lines: readonly Record<string, unknown>[],
  row: { id: string; platform_rights_no: string | null },
) {
  expect(
    lines.some((line) => {
      const fields = Object.values(line);
      return (
        fields.includes(row.id) ||
        (row.platform_rights_no !== null && fields.includes(row.platform_rights_no))
      );
    }),
    '应有能关联到该维权记录的告警',
  ).toBe(true);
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

for (const [ac, deduction] of [
  [7, 400n],
  [8, 0n],
] as const) {
  it(
    `[AC-B2-04zzt#${ac}] 处理中带应扣佣金 ${String(deduction)} 分，转为等佣金后收到失败，原记录与待处理均关闭`,
    async () => {
      const h = await harness(p.db);
      const { o, waiting } = await reachWaiting(h, { deduction });
      const before = await funds(h, o);
      await h.report(o, 'FAILED', 0n);
      expect(await h.onlyRights(o)).toMatchObject({ id: waiting.id, status: 'FAILED' });
      expect((await h.read(o)).rights_pending).toBe(false);
      await expectPending(h, o, 'resolved');
      expect(await funds(h, o)).toEqual(before);
      const once = await persisted(h, o);
      await h.report(o, 'FAILED', 0n);
      expect(await persisted(h, o)).toEqual(once);
    },
    TIMEOUT,
  );
}

it(
  '[AC-B2-04zzt#9] 一条等佣金的维权失败时，另一条等佣金的维权、挂起标记与待处理继续保留',
  async () => {
    const h = await harness(p.db);
    const { o, waiting, another } = await reachWaiting(h, { another: true });
    expect(another).toMatchObject({
      platform_rights_no: rightsNumber(2),
      status: 'WAIT_COMMISSION',
    });
    const before = await funds(h, o);
    await h.report(o, 'FAILED', 0n);
    expect(await h.rightsRows(o)).toEqual([
      expect.objectContaining({ id: waiting.id, status: 'FAILED' }),
      another,
    ]);
    expect((await h.read(o)).rights_pending).toBe(true);
    await expectPending(h, o, 'open');
    expect(await funds(h, o)).toEqual(before);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#10] 最后一条维权失败时解除维权挂起，未处置的新增退件继续保留待处理',
  async () => {
    const h = await harness(p.db);
    const { o, waiting } = await reachWaiting(h, { refund: true });
    const before = await funds(h, o);
    await h.report(o, 'FAILED', 0n);
    expect(await h.onlyRights(o)).toMatchObject({ id: waiting.id, status: 'FAILED' });
    const order = await h.read(o);
    expect(order).toMatchObject({ rights_pending: false, refunded_quantity: 1 });
    expect(order.refunded_quantity_r9_baseline ?? order.refunded_quantity_at_credit).toBe(0);
    await expectPending(h, o, 'open');
    expect(await funds(h, o)).toEqual(before);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#11] 等佣金的维权失败解除挂起后，先前暂缓入账的受益人份额正常补记一次',
  async () => {
    const h = await harness(p.db);
    const { o } = await reachWaiting(h, {
      order: {
        people: DEFAULT_PEOPLE.map((person) =>
          person.role === 'self' ? { ...person, state: 'frozen' } : person,
        ),
      },
    });
    const [obligation] = await h.orderObligations(o);
    if (obligation === undefined) throw new Error('夹具应有暂缓入账的份额');
    expect(obligation).toMatchObject({ status: 'open', kind: 'first_credit', role: 'self' });
    await h.setRisk(p.db, o.user('self'), 'normal');
    const service = createBeneficiaryCredit({
      clock: h.clock,
      logger: h.logger,
      ledger: h.ledger,
      gate: h.gate(),
      readSnapshot: h.readSnapshot,
      readOrderNets: getOrderNets,
      appendBeneficiaryEvent: h.appendBeneficiaryEvent,
    });
    const supplement = () =>
      completes(
        p.db.transaction().execute((trx) =>
          service.execute(trx, {
            appId: h.appId,
            orderId: o.orderId,
            beneficiaryCreditId: obligation.beneficiary_credit_id,
            expectedSettleSeq: o.seq,
            closedRef: `batch-item-${o.orderId}`,
          }),
        ),
      );
    expect(await supplement()).toMatchObject({ outcome: 'skipped', reason: 'rights_pending' });
    expect(await h.balance(o.user('self'))).toBe(0n);
    await h.report(o, 'FAILED', 0n);

    // 1000 × 85% × 50% = 425 分。
    expect(await supplement()).toMatchObject({ outcome: 'credited', amountFen: 425n });
    expect(await h.balance(o.user('self'))).toBe(425n);
    expect(await h.orderObligations(o)).toEqual([
      expect.objectContaining({
        beneficiary_credit_id: obligation.beneficiary_credit_id,
        status: 'done',
      }),
    ]);
    const once = await funds(h, o);
    await supplement();
    expect(await funds(h, o)).toEqual(once);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#13] 成功未带应扣佣金时原记录清空应扣佣金并继续等待，后来报失败保持原样',
  async () => {
    const h = await harness(p.db);
    const { o, waiting } = await reachWaiting(h);
    const before = await funds(h, o);
    await h.withoutDeduction(o);
    expect(await h.onlyRights(o)).toMatchObject({
      id: waiting.id,
      status: 'WAIT_COMMISSION',
      deduction_commission_fen: null,
    });
    await expectPending(h, o, 'open');
    expect((await h.read(o)).rights_pending).toBe(true);
    expect(await funds(h, o)).toEqual(before);
    const notified = await persisted(h, o);
    await h.report(o, 'FAILED', 0n);
    expect(await persisted(h, o)).toEqual(notified);

    h.clock.set(LATER);
    await completes(h.syncCredited(o, { event: 'PLATFORM_SETTLED', settleAfter: 600n, newSeq: 3 }));
    expect(await h.onlyRights(o)).toMatchObject({ id: waiting.id, status: 'SUCCEEDED' });
    expect(await h.read(o)).toMatchObject({ booked_n_fen: 600n, rights_pending: false });
    await expectPending(h, o, 'resolved');
    expect(await h.clawbackKeys(o)).toEqual([]);
    expect(await h.orderVoucherKeys(o)).toEqual(
      expect.arrayContaining([expect.stringMatching(/:ADJ:3$/)]),
    );
  },
  TIMEOUT,
);

for (const [ac, result] of [
  [14, 'FAILED'],
  [15, 'SUCCEEDED'],
  [16, '无应扣佣金的成功'],
] as const) {
  it(
    `[AC-B2-04zzt#${ac}] 订单已扣回，等佣金的维权收到 ${result} 后在原记录关闭，待处理解除且资金不变`,
    async () => {
      const h = await harness(p.db);
      const { o, waiting } = await reachWaiting(h);
      await moveToClawedBack(h, o);
      expect((await h.rightsRow(waiting.id)).status).toBe('WAIT_COMMISSION');
      await expectPending(h, o, 'open');
      const before = await funds(h, o);
      if (result === '无应扣佣金的成功') await h.withoutDeduction(o);
      else await h.report(o, result, result === 'FAILED' ? 0n : 400n);
      expect(await h.rightsRow(waiting.id)).toMatchObject({
        status: result === 'FAILED' ? 'FAILED' : 'SUCCEEDED',
      });
      expect(await h.rightsRows(o)).toHaveLength(2);
      await expectPending(h, o, 'resolved');
      expect((await h.read(o)).rights_pending).toBe(false);
      expect(await funds(h, o)).toEqual(before);
    },
    TIMEOUT,
  );
}

it(
  '[AC-B2-04zzt#17] 导入的待佣金维权收到接口失败时原样保留并告警，后续接口成功只扣一次',
  async () => {
    const h = await harness(p.db);
    const { o, waiting } = await reachWaiting(h, { source: 'IMPORT' });
    const before = await persisted(h, o);
    const from = h.logs.length;
    await h.report(o, 'FAILED', 0n);
    expect(await persisted(h, o)).toEqual(before);
    const alertEnd = h.logs.length;
    await expectSingleDeduction(h, o);
    await expectPending(h, o, 'resolved');
    expectAlert(h.logs.slice(from, alertEnd), waiting);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#18] 已扣回订单中导入的待佣金维权收到接口失败时也原样保留并告警',
  async () => {
    const h = await harness(p.db);
    const { o, waiting } = await reachWaiting(h, { source: 'IMPORT' });
    await moveToClawedBack(h, o);
    const before = await persisted(h, o);
    const from = h.logs.length;
    await h.report(o, 'FAILED', 0n);
    expect(await persisted(h, o)).toEqual(before);
    expectAlert(h.logs.slice(from), waiting);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#19] 导入渠道报失败时，导入的待佣金维权照常关闭',
  async () => {
    const h = await harness(p.db);
    const { o, waiting } = await reachWaiting(h, { source: 'IMPORT' });
    const before = await funds(h, o);
    await h.importResult(o, 'FAILED', null);
    expect(await h.onlyRights(o)).toMatchObject({
      id: waiting.id,
      source: 'IMPORT',
      status: 'FAILED',
    });
    expect((await h.read(o)).rights_pending).toBe(false);
    await expectPending(h, o, 'resolved');
    expect(await funds(h, o)).toEqual(before);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#20] 已入账订单的接口维权已失败，再报未带应扣佣金的成功时原样保留并告警',
  async () => {
    const h = await harness(p.db);
    const o = await h.credited();
    await h.report(o, 'FAILED', 0n);
    const failed = await h.onlyRights(o);
    expect(failed).toMatchObject({ source: 'API', status: 'FAILED' });
    const before = await persisted(h, o);
    const from = h.logs.length;
    await h.withoutDeduction(o);
    expect(await persisted(h, o)).toEqual(before);
    expectAlert(h.logs.slice(from), failed);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#22] 导入维权已失败，接口再报成功时保留原记录并告警',
  async () => {
    const h = await harness(p.db);
    const o = await h.credited();
    await h.importResult(o, 'FAILED', null);
    const failed = await h.onlyRights(o);
    expect(failed).toMatchObject({ source: 'IMPORT', status: 'FAILED' });
    const before = await persisted(h, o);
    const from = h.logs.length;
    await h.report(o, 'SUCCEEDED', 400n);
    expect(await persisted(h, o)).toEqual(before);
    expectAlert(h.logs.slice(from), failed);
  },
  TIMEOUT,
);
