import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createAuditWriter } from '../../../../apps/api/src/modules/admin/infra/audit-writer.ts';
import { FixedClock, createIdempotency } from '../../../../apps/api/src/modules/platform/index.ts';
import { createAdminSettleCommandDeps } from '../../../../apps/api/src/modules/settlement/application/admin-settle-commands.ts';
import {
  createBillSourceReader,
  type BillSourceRow,
} from '../../../../apps/api/src/modules/settlement/bill/index.ts';
import { createSettleWorkerHandler } from '../../../../apps/api/src/modules/settlement/worker/assemble.ts';
import {
  AFTER,
  BEFORE,
  EARLY,
  newApp,
  readOnly,
  seedKey,
  seedOrder,
  seedSettlement,
  selection,
  type SeededOrder,
} from '../bill-ports/kit.ts';
import { harness } from '../credit/kit.ts';
import {
  MONTH,
  PLATFORM,
  TIMEOUT,
  databaseFixture,
  fixture,
  type Fixture,
} from '../supplement-locked-recheck/kit.ts';
import {
  BILL,
  BILL_DAY,
  BILL_DAY_NOW,
  FAKE_CRYPTO,
  billSend,
  fakeEventBus,
  fakePorts,
  fakeQueue,
  receivedJob,
  silentRootLogger,
} from '../worker/kit.ts';

const p = databaseFixture(createTestDatabase);

function reader(skipFinished?: boolean) {
  // 用结构类型兼容尚未声明此选项的读口，缺省时连字段也不传。
  const deps = {
    readUnionAuthoritative: async () => new Set<string>(),
    ...(skipFinished === undefined ? {} : { skipFinished }),
  };
  return createBillSourceReader(deps);
}

it(
  '[AC-B2-18e#6] BR-FUND-04 ③④⑫、BR-FUND-09 R1 默认全读，开启后只略去无待补记的已入账单和无结算行的预估、作废、已扣回单',
  async () => {
    const h = await harness(p.db);
    const { db, appId } = h;
    async function obligation(o: SeededOrder, status: 'open' | 'done' | 'forfeited' | 'voided') {
      const closed = status !== 'open';
      await db
        .insertInto('beneficiary_credits')
        .values({
          beneficiary_credit_id: randomUUID(),
          app_id: appId,
          order_id: o.orderId,
          user_id: await h.user(),
          role: 'self',
          kind: 'first_credit',
          opened_by: 'R5',
          opened_ref: randomUUID(),
          split_ref: 'commission_version:1',
          status,
          opened_at: h.clock.now(),
          closed_at: closed ? h.clock.now() : null,
          closed_by: status === 'voided' ? 'R8' : closed ? 'R5a' : null,
          closed_ref: closed ? randomUUID() : null,
        })
        .execute();
    }

    const finished = await seedOrder(db, appId, { rebateStatus: 'CREDITED' });
    await seedSettlement(db, finished);
    await seedSettlement(db, finished, { seq: 2, source: 'STATEMENT' });
    const removed = [finished, await seedOrder(db, appId, { rebateStatus: 'CREDITED' })];
    for (const status of ['done', 'forfeited', 'voided'] as const) {
      const o = await seedOrder(db, appId, { rebateStatus: 'CREDITED' });
      await obligation(o, status);
      await seedSettlement(db, o);
      removed.push(o);
    }

    const owed = await seedOrder(db, appId, { rebateStatus: 'CREDITED' });
    await obligation(owed, 'done');
    await obligation(owed, 'open');
    await obligation(owed, 'open');
    await seedSettlement(db, owed, { source: 'STATEMENT' });
    await seedSettlement(db, owed, { seq: 2, fen: 1200n, createdAt: AFTER });
    const noRecord = await seedOrder(db, appId, { rebateStatus: 'CREDITED' });
    await obligation(noRecord, 'open');
    const orphan = await seedKey(db, appId);
    await seedSettlement(db, orphan, { source: 'STATEMENT' });
    // BR-FUND-09 R1：已入库的未归因单不属于「我方无单」。两次键列表都应排除它，连 order=null 也不返回。
    const unattributed = await seedKey(db, appId);
    await db
      .insertInto('orders')
      .values({
        app_id: appId,
        order_id: unattributed.orderId,
        platform: unattributed.platform,
        sub_order_id: unattributed.subOrderId,
        raw_item_id: 'synthetic-item',
        platform_status: 'SETTLED',
        rebate_status: 'UNATTRIBUTED',
        attr_at: new Date(EARLY),
        created_at: new Date(EARLY),
        updated_at: new Date(BEFORE),
      })
      .execute();
    await seedSettlement(db, unattributed, { source: 'API', createdAt: BEFORE });
    const waiting = await seedOrder(db, appId, { settlePeriod: '2032-05' });
    await seedSettlement(db, waiting);
    const kept = [
      owed,
      noRecord,
      orphan,
      waiting,
      await seedOrder(db, appId),
      await seedOrder(db, appId, { hold: true }),
      await seedOrder(db, appId, { rightsPending: true }),
      await seedOrder(db, appId, { settlePeriod: '2032-07' }),
    ];
    for (const rebateStatus of ['ESTIMATED', 'VOID', 'CLAWED_BACK'] as const) {
      removed.push(await seedOrder(db, appId, { rebateStatus }));
      const current = await seedOrder(db, appId, { rebateStatus });
      const late = await seedOrder(db, appId, { rebateStatus });
      await seedSettlement(db, current);
      await seedSettlement(db, late, { createdAt: AFTER });
      kept.push(current, late);
    }
    await seedOrder(db, newApp());
    await seedOrder(db, appId, {}, 'jd');

    const read = (option?: boolean) => readOnly(db, (trx) => reader(option)(trx, selection(appId)));
    const all = await read();
    expect(all.map((r) => r.orderKey)).toEqual([...kept, ...removed].map((o) => o.key).sort());
    expect(await read(false)).toStrictEqual(all);
    const filtered = await read(true);
    const keys = new Set(kept.map((o) => o.key));
    expect(filtered.map((r) => r.orderKey)).toEqual([...keys].sort());
    expect(filtered).toStrictEqual(all.filter((r) => keys.has(r.orderKey)));
    expect(filtered.find((r) => r.orderKey === orphan.key)?.order).toBeNull();
  },
  TIMEOUT,
);

// 两次真实读之间，由另一个连接提交变动。记录读口返回值，避免未开启过滤时仅凭最终结果误判。
function observeReads(f: Fixture, afterFirst: () => Promise<void>) {
  const read = reader(true);
  const reads: (readonly BillSourceRow[])[] = [];
  f.readSource.mockImplementation(async (trx, input) => {
    const rows = await read(trx, input);
    reads.push(rows);
    if (reads.length === 1) await afterFirst();
    return rows;
  });
  return reads;
}

it(
  '[AC-B2-18e#7] BR-FUND-04 ⑧⑫ A 首读略去已入账单，等平台锁期间新开延后义务，本轮只出该义务的补记项',
  async () => {
    const f = await fixture(p.db);
    const o = await f.candidate();
    await f.execute([(await f.oldBatch([o])).batchId]);
    expect((await f.h.read(o)).rebate_status).toBe('CREDITED');
    expect(await f.openObligations(o)).toEqual([]);
    const obligationId = randomUUID();
    const reads = observeReads(f, async () => {
      await p.right
        .insertInto('beneficiary_credits')
        .values({
          beneficiary_credit_id: obligationId,
          app_id: f.appId,
          order_id: o.orderId,
          user_id: o.user('direct'),
          role: 'direct',
          kind: 'deferred',
          opened_by: 'R10',
          opened_ref: randomUUID(),
          origin_ledger_type: 'SETTLE_ADJUST',
          origin_sub_type: 'SETTLE_DIFF',
          split_ref: 'commission_version:2',
          status: 'open',
          opened_at: f.h.clock.now(),
        })
        .execute();
    });
    const result = await f.launch();
    expect(reads[0]).toEqual([]);
    expect(reads.at(-1)?.map((row) => row.orderKey)).toEqual([o.orderKey]);
    expect(await f.itemsIn(result.batchIds)).toMatchObject([
      {
        order_id: o.orderId,
        item_type: 'beneficiary',
        beneficiary_credit_id: obligationId,
        user_id: o.user('direct'),
        role: 'direct',
        settle_seq: o.seq,
        result: null,
      },
    ]);
    expect(await f.supplementBatches()).toMatchObject([{ status: 'DRAFT', order_count: 0 }]);
    expect(await f.diffs()).toEqual([]);
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#8] BR-FUND-04 ④⑧、BR-FUND-09 R1 B/C 暂缓单与有结算的预估单在锁前入账，重读消失后不计暂缓、不报差错，保留正常候选',
  async () => {
    const f = await fixture(p.db);
    const held = await f.candidate({ patch: { hold: true, hold_reason: 'RISK' } });
    const estimated = await f.candidate({ patch: { rebate_status: 'ESTIMATED' } });
    const waiting = await f.candidate();
    const old = await f.oldBatch([held, estimated]);
    const reads = observeReads(f, async () => {
      await p.right
        .updateTable('orders')
        .set({ hold: false, hold_reason: null, rebate_status: 'WAITING' })
        .where('app_id', '=', f.appId)
        .where('order_id', 'in', [held.orderId, estimated.orderId])
        .execute();
      await f.execute([old.batchId]);
    });
    const result = await f.launch();
    const initial = (key: string) => reads[0]?.find((row) => row.orderKey === key);
    expect(initial(held.orderKey)?.order).toMatchObject({ rebateStatus: 'WAITING', hold: true });
    expect(initial(estimated.orderKey)?.order?.rebateStatus).toBe('ESTIMATED');
    expect(initial(estimated.orderKey)?.settlements).toHaveLength(2);
    for (const o of [held, estimated]) {
      expect((await f.h.read(o)).rebate_status).toBe('CREDITED');
      expect(await f.openObligations(o)).toEqual([]);
    }
    expect(reads.at(-1)?.map((row) => row.orderKey)).toEqual([waiting.orderKey]);
    expect(await f.jobs()).toMatchObject([
      { status: 'done', processed_count: 1, skipped_count: 0 },
    ]);
    expect(await f.diffs()).toEqual([]);
    expect(await f.itemsIn(result.batchIds)).toMatchObject([
      { item_type: 'order', order_id: waiting.orderId, result: null },
    ]);
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#9] BR-FUND-04 ④⑧、BR-FUND-09 R1 作废单首读无结算，锁后才读到截点内结算，本轮登记联盟差错且不入批',
  async () => {
    const f = await fixture(p.db);
    const o = await f.candidate({ seqs: [], patch: { rebate_status: 'VOID' } });
    const held = await f.candidate({ patch: { hold: true, hold_reason: 'RISK' } });
    const reads = observeReads(f, () => f.laterSettlement(p.right, o, 1, 1000n));
    const result = await f.launch();
    expect(reads[0]?.map((row) => row.orderKey)).toEqual([held.orderKey]);
    expect(reads.at(-1)?.map((row) => row.orderKey)).toContain(o.orderKey);
    expect(await f.diffs()).toMatchObject([
      { type: 'union_mismatch', ref_id: o.orderKey, period: MONTH },
    ]);
    expect(await f.jobs()).toMatchObject([
      { status: 'done', processed_count: 2, skipped_count: 1 },
    ]);
    expect(result.batchIds).toEqual([]);
    expect((await f.h.read(o)).rebate_status).toBe('VOID');
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#10] BR-FUND-04 ③④⑧⑫ 自动出账和后台补充两个入口都略去已办完的历史单，仍处理暂缓单',
  async () => {
    const { db } = p;
    const appId = newApp();
    const finished = await seedOrder(db, appId, { rebateStatus: 'CREDITED' });
    await seedSettlement(db, finished);
    const held = await seedOrder(db, appId, { hold: true });
    await seedSettlement(db, held);
    const clock = new FixedClock(BILL_DAY_NOW);
    const logger = silentRootLogger();
    const { ports, calls } = fakePorts({
      snapshot: 'complete',
      config: new Map([['credit.enabled.taobao', true]]),
    });
    const worker = createSettleWorkerHandler(ports, {
      db,
      clock,
      logger,
      queue: fakeQueue(),
      events: fakeEventBus(calls),
      crypto: FAKE_CRYPTO,
    });
    await worker(receivedJob(BILL, billSend(appId, PLATFORM, BILL_DAY).payload));
    clock.set('2032-07-26T10:00:00+08:00');
    const admin = createAdminSettleCommandDeps(
      { ...ports, auditWriter: (handle, time) => createAuditWriter({ db: handle, clock: time }) },
      { db, clock, logger, idempotency: createIdempotency({ db, clock, logger }) },
    );
    const supplement = await admin.supplement(db).launch(db, {
      appId,
      platform: PLATFORM,
      billId: MONTH,
      requestedAt: clock.now(),
    });
    expect(supplement.batchIds).toEqual([]);
    // 两次任务各有一个校验结果。漏开任一入口，已入账单也会被计入对应任务的处理数。
    const jobs = await db
      .selectFrom('settle_jobs')
      .select(['status', 'processed_count', 'skipped_count'])
      .where('app_id', '=', appId)
      .where('platform', '=', PLATFORM)
      .where('job', '=', 'bill')
      .orderBy('run_at')
      .execute();
    expect(jobs).toEqual([
      { status: 'done', processed_count: 1, skipped_count: 1 },
      { status: 'done', processed_count: 1, skipped_count: 1 },
    ]);
  },
  TIMEOUT,
);
