import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { LATER, type SeededOrder } from '../rights-credit/kit.ts';
import {
  TIMEOUT,
  alignmentDatabase,
  completes,
  harness,
  rightsNumber,
  type Harness,
} from './kit.ts';

const p = alignmentDatabase(createTestDatabase);

async function funds(h: Harness, o: SeededOrder) {
  const { rebate_status, booked_n_fen, booked_base_fen } = await h.read(o);
  return {
    rebate_status,
    booked_n_fen,
    booked_base_fen,
    vouchers: await h.orderVoucherKeys(o),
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

it(
  '[AC-B2-04zzt#25] 已扣回订单的一条待佣金维权收到失败后关闭，另一条及待处理保留，资金不变',
  async () => {
    const h = await harness(p.db);
    const o = await completes(h.credited({ patch: { quantity: 2 } }));
    await h.report(o, 'PROCESSING', 400n);
    await h.report(o, 'PROCESSING', 50n, { index: 2 });
    await completes(h.sync(o, { event: 'PLATFORM_SETTLED', estAfter: 800n }));
    await h.report(o, 'SUCCEEDED', 1000n, { index: 9, full: true });
    const [first, second] = await h.rightsRows(o);
    expect(first).toMatchObject({ platform_rights_no: rightsNumber(), status: 'WAIT_COMMISSION' });
    expect(second).toMatchObject({
      platform_rights_no: rightsNumber(2),
      status: 'WAIT_COMMISSION',
    });
    const before = await funds(h, o);
    expect(before).toMatchObject({ rebate_status: 'CLAWED_BACK', booked_n_fen: 0n });
    expect((await h.read(o)).rights_pending).toBe(true);
    const pending = [expect.objectContaining({ reason: 'CLAWBACK_NO_COMMISSION', status: 'open' })];
    expect(await h.pendingRows(o)).toEqual(pending);

    await h.report(o, 'FAILED', 0n);

    const rows = await h.rightsRows(o);
    expect(rows[0]).toMatchObject({ id: first?.id, status: 'FAILED' });
    expect(rows[1]).toEqual(second);
    expect(rows).toHaveLength(3);
    expect((await h.read(o)).rights_pending).toBe(true);
    expect(await h.pendingRows(o)).toEqual(pending);
    expect(await funds(h, o)).toEqual(before);
  },
  TIMEOUT,
);

it(
  '[AC-B2-04zzt#28] 导入的待佣金维权收到接口失败时保留并告警，后续成功按新报的 300 分扣回一次',
  async () => {
    const h = await harness(p.db);
    const o = await completes(h.credited({ patch: { quantity: 2 } }));
    await h.importResult(o, 'PROCESSING', 400n);
    await completes(h.sync(o, { event: 'PLATFORM_SETTLED', estAfter: 800n }));
    const waiting = await h.onlyRights(o);
    expect(waiting).toMatchObject({
      source: 'IMPORT',
      status: 'WAIT_COMMISSION',
      deduction_commission_fen: 400n,
    });
    const before = await persisted(h, o);
    expect(before.order).toMatchObject({
      rebate_status: 'CREDITED',
      booked_n_fen: 1000n,
      rights_pending: true,
    });
    expect(before.pending).toEqual([
      expect.objectContaining({ reason: 'CLAWBACK_NO_COMMISSION', status: 'open' }),
    ]);
    const from = h.logs.length;
    await h.report(o, 'FAILED', 0n);
    const failureLogs = h.logs.slice(from);
    expect(await persisted(h, o)).toEqual(before);

    await h.report(o, 'SUCCEEDED', 300n);
    const once = await persisted(h, o);
    expect(once.rights).toEqual([
      expect.objectContaining({
        id: waiting.id,
        status: 'SUCCEEDED',
        deduction_commission_fen: 300n,
      }),
    ]);
    // 新报应扣佣金为 300 分，已入账联盟佣金 1000 − 300 = 700。
    expect(once.order).toMatchObject({
      rebate_status: 'CREDITED',
      booked_n_fen: 700n,
      rights_pending: false,
    });
    expect(once.funds.nets.union_receivable_net_fen).toBe(700n);
    expect(await h.clawbackKeys(o)).not.toEqual([]);
    expect(once.pending).toEqual([
      expect.objectContaining({ reason: 'CLAWBACK_NO_COMMISSION', status: 'resolved' }),
    ]);
    h.clock.set(LATER);
    await h.report(o, 'SUCCEEDED', 300n);
    expect(await persisted(h, o)).toEqual(once);
    expectAlert(failureLogs, waiting);
  },
  TIMEOUT,
);

for (const [ac, rebateStatus, label, deduction] of [
  [29, 'CREDITED', '未带应扣佣金的成功', null],
  [30, 'CLAWED_BACK', '带应扣佣金的成功', 400n],
  [31, 'CLAWED_BACK', '未带应扣佣金的成功', null],
] as const) {
  it(
    `[AC-B2-04zzt#${ac}] ${rebateStatus} 订单的导入维权已失败，接口再报${label}时只告警，记录和资金保持原样`,
    async () => {
      const h = await harness(p.db);
      const o = await completes(h.credited());
      await h.importResult(o, 'FAILED', null);
      const failed = await h.onlyRights(o);
      expect(failed).toMatchObject({ source: 'IMPORT', status: 'FAILED' });
      if (rebateStatus === 'CLAWED_BACK') {
        await h.report(o, 'SUCCEEDED', 1000n, { index: 9, full: true });
      }
      const before = await persisted(h, o);
      expect(before.order.rebate_status).toBe(rebateStatus);
      expect(before.rights[0]).toEqual(failed);

      h.clock.set(LATER);
      const from = h.logs.length;
      if (deduction === null) await h.withoutDeduction(o);
      else await h.report(o, 'SUCCEEDED', deduction);

      expect(await persisted(h, o)).toEqual(before);
      expectAlert(h.logs.slice(from), failed);
    },
    TIMEOUT,
  );
}
