// The supplement over the skipping reader (BR-FUND-04 ⑧ ⑫): an order the first read left out as
// finished may get a make-up obligation before the supplement holds the platform gate. The read after the gate must bring it into this very round, as without skipFinished.
import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createBillSourceReader } from '../../../../apps/api/src/modules/settlement/bill/index.ts';
import {
  createSupplementCommand,
  type SupplementDependencies,
} from '../../../../apps/api/src/modules/settlement/bill/supplement/command.ts';
import { TIMEOUT, databaseFixture, fixture } from '../supplement-locked-recheck/kit.ts';

const p = databaseFixture(createTestDatabase);

it.each([
  ['略去办完的单', true],
  ['不过滤（对照）', false],
])(
  '[AC-SETTLE-SOURCE#2] 补充第一次读之后、取到平台锁之前：已入账单 O 新开补记义务——本轮就给 O 出补记项、没有首次入账明细；%s时结果相同',
  async (_name, skipFinished) => {
    const f = await fixture(p.db);
    const { db } = f.h;
    const o = await f.candidate();
    await f.execute([(await f.oldBatch([o])).batchId]);
    expect((await f.h.read(o)).rebate_status).toBe('CREDITED');

    const obligationId = randomUUID();
    const read = createBillSourceReader({
      readUnionAuthoritative: async () => new Set<string>(),
      skipFinished,
    });
    let reads = 0;
    const readSource: SupplementDependencies['readSource'] = async (trx, input) => {
      const rows = await read(trx, input);
      reads += 1;
      if (reads > 1) return rows;
      await db
        .insertInto('beneficiary_credits')
        .values({
          beneficiary_credit_id: obligationId,
          app_id: f.h.appId,
          order_id: o.orderId,
          user_id: o.user('direct'),
          role: 'direct',
          kind: 'deferred',
          opened_by: 'R10',
          opened_ref: 'synthetic',
          origin_ledger_type: 'ADJUST',
          origin_sub_type: 'REBATE_DIFF',
          split_ref: 'commission_version:2',
          status: 'open',
          opened_at: f.h.clock.now(),
        })
        .execute();
      return rows;
    };
    const launched = await createSupplementCommand({
      clock: f.h.clock,
      config: {
        get: (_appId, key) => Promise.resolve(key.startsWith('credit.enabled.') || undefined),
      },
      readSource,
      readSnapshot: () => Promise.reject(new Error('no candidate in this round')),
      readTljDeductFen: () => Promise.reject(new Error('no candidate in this round')),
      registerDiff: () => Promise.reject(new Error('no diff in this round')),
      saveValidations: () => Promise.resolve(),
    }).launch(db, {
      appId: f.h.appId,
      billId: '2032-06',
      platform: 'taobao',
      requestedAt: f.h.clock.now(),
    });

    expect(reads).toBe(2);
    expect(await f.itemsIn(launched.batchIds)).toEqual([
      expect.objectContaining({
        item_type: 'beneficiary',
        order_id: o.orderId,
        beneficiary_credit_id: obligationId,
        result: null,
      }),
    ]);
  },
  TIMEOUT,
);

it.each([
  ['略去办完的单', true],
  ['不过滤（对照）', false],
])(
  '[AC-SETTLE-SOURCE#3] 补充第一次读时 H 暂缓、E 为预估但已有结算行，取到平台锁之前两单都由旧批次入账且无补记义务：不计暂缓数、不登记差错单、不出明细；%s时结果相同',
  async (_name, skipFinished) => {
    const f = await fixture(p.db);
    const { db } = f.h;
    const h = await f.candidate({ patch: { hold: true, hold_reason: 'RISK' } });
    const e = await f.candidate({ patch: { rebate_status: 'ESTIMATED' } });
    const old = await f.oldBatch([h, e]);
    const read = createBillSourceReader({
      readUnionAuthoritative: async () => new Set<string>(),
      skipFinished,
    });
    let reads = 0;
    const launched = await createSupplementCommand({
      clock: f.h.clock,
      config: {
        get: (_appId, key) => Promise.resolve(key.startsWith('credit.enabled.') || undefined),
      },
      readSource: async (trx, input) => {
        const rows = await read(trx, input);
        reads += 1;
        if (reads > 1) return rows;
        expect(rows.map((row) => row.orderKey).sort()).toEqual([h.orderKey, e.orderKey].sort());
        await db
          .updateTable('orders')
          .set({ hold: false, hold_reason: null, rebate_status: 'WAITING' })
          .where('app_id', '=', f.h.appId)
          .where('order_id', 'in', [h.orderId, e.orderId])
          .execute();
        await f.execute([old.batchId]);
        return rows;
      },
      readSnapshot: () => Promise.reject(new Error('no candidate in this round')),
      readTljDeductFen: () => Promise.reject(new Error('no candidate in this round')),
      registerDiff: () => Promise.reject(new Error('no diff in this round')),
      saveValidations: () => Promise.resolve(),
    }).launch(db, {
      appId: f.h.appId,
      billId: '2032-06',
      platform: 'taobao',
      requestedAt: f.h.clock.now(),
    });

    expect(reads).toBe(2);
    for (const o of [h, e]) expect((await f.h.read(o)).rebate_status).toBe('CREDITED');
    expect(launched.batchIds).toEqual([]);
    expect(await f.jobs()).toEqual([expect.objectContaining({ status: 'done', skipped_count: 0 })]);
  },
  TIMEOUT,
);
