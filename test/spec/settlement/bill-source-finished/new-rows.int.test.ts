import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import {
  createBillSourceReader,
  type BillSourceRow,
} from '../../../../apps/api/src/modules/settlement/bill/index.ts';
import { seedKey, seedSettlement } from '../bill-ports/kit.ts';
import {
  MONTH,
  NEXT_LAUNCH,
  TIMEOUT,
  databaseFixture,
  fixture,
} from '../supplement-locked-recheck/kit.ts';

const p = databaseFixture(createTestDatabase);

it(
  '[AC-B2-18e#17] BR-FUND-04 ④⑦⑧、BR-FUND-09 R1 首读已有候选，锁后新增的作废单结算须报差错，未上锁的新候选和新增无单结算留到下轮',
  async () => {
    const f = await fixture(p.db);
    const original = await f.candidate();
    const late = await f.candidate({ seqs: [], patch: { rebate_status: 'ESTIMATED' } });
    const voided = await f.candidate({ seqs: [], patch: { rebate_status: 'VOID' } });
    const orphan = await seedKey(p.right, f.appId);
    const deps = { readUnionAuthoritative: async () => new Set<string>(), skipFinished: true };
    const read = createBillSourceReader(deps);
    const reads: (readonly BillSourceRow[])[] = [];
    f.readSource.mockImplementation(async (trx, input) => {
      const rows = await read(trx, input);
      reads.push(rows);
      if (reads.length === 1) {
        // 截点前已取得的三条结算，在首次读取后、申请平台锁前由另一连接一起提交。
        await p.right.transaction().execute(async (writer) => {
          await f.laterSettlement(writer, late, 1, 1000n);
          await f.laterSettlement(writer, voided, 1, 1000n);
          await seedSettlement(writer, orphan, { source: 'STATEMENT' });
          await writer
            .updateTable('orders')
            .set({ rebate_status: 'WAITING', settle_commission_fen: 1000n })
            .where('app_id', '=', f.appId)
            .where('order_id', '=', late.orderId)
            .execute();
        });
      }
      return rows;
    });

    const round = await f.launch();
    expect(reads[0]?.map((row) => row.orderKey)).toEqual([original.orderKey]);
    const reread = (key: string) => reads.at(-1)?.find((row) => row.orderKey === key);
    expect(reread(late.orderKey)).toMatchObject({
      order: { rebateStatus: 'WAITING', settlePeriod: MONTH, hold: false, rightsPending: false },
      settlements: [{ seq: 1, commissionFen: 1000n }],
    });
    expect(reread(voided.orderKey)).toMatchObject({
      order: { rebateStatus: 'VOID' },
      settlements: [{ seq: 1 }],
    });
    expect(reread(orphan.key)).toMatchObject({ order: null, settlements: [{ seq: 1 }] });

    expect(await f.itemsIn(round.batchIds)).toMatchObject([
      { item_type: 'order', order_id: original.orderId, settle_seq: original.seq, result: null },
    ]);
    expect(await f.diffs()).toMatchObject([
      { type: 'union_mismatch', ref_id: voided.orderKey, period: MONTH },
    ]);
    expect(await f.jobs()).toMatchObject([
      { status: 'done', processed_count: 2, skipped_count: 0 },
    ]);
    expect((await f.validations()).map((row) => row.orderKey).sort()).toEqual(
      [original.orderKey, voided.orderKey].sort(),
    );

    // 不再改数据。下一轮首读就能看到这两行，证明它们本身符合入批、登记差错的条件。
    f.h.clock.set(NEXT_LAUNCH);
    const next = await f.launch();
    expect(await f.itemsIn(next.batchIds)).toMatchObject([
      { item_type: 'order', order_id: late.orderId, settle_seq: 1, result: null },
    ]);
    expect(await f.diffs()).toContainEqual(
      expect.objectContaining({ type: 'union_mismatch', ref_id: orphan.key, period: MONTH }),
    );
  },
  TIMEOUT,
);
