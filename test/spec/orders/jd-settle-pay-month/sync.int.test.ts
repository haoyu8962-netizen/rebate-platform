// B2-19a · 京东已结算经订单同步落库（BR-FUND-01 P4 / P5 / P10 / P12；BR-FUND-02 细则第 1、3、4 点；BR-FUND-09）。
// jd.csv 不改（17 → RECEIVED，冻结）；已结算由 orders 侧按适配器给的信号迁移。
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { at } from '../wiring/db-kit.ts';
import { PAID_NOW, RECEIVED_NOW, TIMEOUT, brief, withJdWorker } from './db-kit.ts';
import { FEE_FEN, FIRST_PAST, LAST_NOT_PAST, LATER, OFF, PAY_MONTH_AT, num } from './kit.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;
beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);
afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 30_000);

const RECEIVED_AT = at('2026-10-31T04:00:00.000Z');
const SETTLED_ISO = PAY_MONTH_AT.toISOString();
const PAID_STEP = [null, 'PLATFORM_PAID', 'PAID'];
const RECEIVED_STEP = ['PAID', 'PLATFORM_RECEIVED', 'RECEIVED'];
const SETTLED_STEP = ['RECEIVED', 'PLATFORM_SETTLED', 'SETTLED'];

// 错实现：17 仍一律 RECEIVED（不迁移、reportedSettleFen 为 null 不写记录）；payMonth 等于当日就写；settled_at 取时钟。
it(
  '[AC-B2-19a#19] 已 RECEIVED 的单走 P4：payMonth 当日仍是 RECEIVED、不写结算；次日同一内容的报文 → SETTLED，orders.settle_commission_fen = 789，order_settlements 一条 source=API，settled_at / union_settled_at = payMonth 当日 00:00（+08:00）',
  async () => {
    await withJdWorker(db, async (w) => {
      const o = w.order(await w.app());
      await o.sync(o.paidRow(), PAID_NOW);
      await o.sync(o.doneRow(), RECEIVED_NOW);
      await o.sync(o.doneRow({ modifyTime: '2026-11-20 10:00:00' }), LAST_NOT_PAST);
      expect(await o.stored()).toMatchObject({
        platform_status: 'RECEIVED',
        est_commission_fen: FEE_FEN,
        settle_commission_fen: null,
        settled_at: null,
        union_settled_at: null,
      });
      expect(await o.records()).toEqual([]);

      const settled = await o.sync(o.doneRow({ modifyTime: '2026-11-20 10:00:00' }), FIRST_PAST);
      expect(settled).toMatchObject({ kind: 'updated' });
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        est_commission_fen: FEE_FEN,
        settle_commission_fen: FEE_FEN,
        received_at: RECEIVED_AT,
        settled_at: PAY_MONTH_AT,
        union_settled_at: PAY_MONTH_AT,
      });
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
      expect(await o.history()).toEqual([PAID_STEP, RECEIVED_STEP, SETTLED_STEP]);
      expect(await o.pending()).toEqual([]);
    });
  },
  TIMEOUT,
);

// 错实现：首次入库只看 csv（落 RECEIVED、无记录），只改了更新步。
it(
  '[AC-B2-19a#20] 首次入库即已结算走 P12：补写 PAID、RECEIVED、SETTLED 三条 history，received_at 取 finishTime，写一条 API 结算记录',
  async () => {
    await withJdWorker(db, async (w) => {
      const o = w.order(await w.app());
      expect(await o.sync(o.doneRow(), LATER)).toMatchObject({ kind: 'inserted' });
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        received_at: RECEIVED_AT,
        settled_at: PAY_MONTH_AT,
        union_settled_at: PAY_MONTH_AT,
      });
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
      expect(await o.history()).toEqual([PAID_STEP, RECEIVED_STEP, SETTLED_STEP]);
    });
  },
  TIMEOUT,
);

// 错实现：只认 RECEIVED → SETTLED 一步，从 PAID 来的结算被丢或报表外事件。
it(
  '[AC-B2-19a#21] 库内还是 PAID、直接收到已结算报文：按状态机 P5 补写 RECEIVED、SETTLED，写一条 API 结算记录',
  async () => {
    await withJdWorker(db, async (w) => {
      const o = w.order(await w.app());
      await o.sync(o.paidRow(), PAID_NOW);
      await o.sync(o.doneRow(), LATER);
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        received_at: RECEIVED_AT,
        settled_at: PAY_MONTH_AT,
      });
      expect(await o.history()).toEqual([PAID_STEP, RECEIVED_STEP, SETTLED_STEP]);
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);

// 错实现：settled_at 取同步时刻（每次内容都不同，每次追加）；结算后锁定（佣金变了不追加）；改写旧记录。
it(
  '[AC-B2-19a#22] 不锁定与去重：同一结算内容过几天再同步不追加；actualFee 变了追加 seq=2、列随之更新、seq=1 原样；变成 0.0 追加 0 分（真实的 0，不是缺失）',
  async () => {
    await withJdWorker(db, async (w) => {
      const o = w.order(await w.app());
      await o.sync(o.doneRow(), RECEIVED_NOW);
      await o.sync(o.doneRow(), FIRST_PAST);
      const first = await o.records();
      expect(brief(first)).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);

      // 内容一模一样、只过了几天；再只挪更新时间：都不追加，列不变。
      await o.sync(o.doneRow(), LATER);
      await o.sync(o.doneRow({ modifyTime: '2026-11-28 12:00:00' }), '2026-11-29T02:00:00.000Z');
      expect(await o.records()).toEqual(first);
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settled_at: PAY_MONTH_AT,
        union_settled_at: PAY_MONTH_AT,
      });

      await o.sync(
        o.doneRow({ modifyTime: '2026-11-30 12:00:00', actualFee: num('6.00') }),
        '2026-12-01T02:00:00.000Z',
      );
      const second = await o.records();
      expect(brief(second)).toEqual([
        [1, 'API', FEE_FEN, SETTLED_ISO],
        [2, 'API', 600n, SETTLED_ISO],
      ]);
      expect(second[0]).toEqual(first[0]);
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: 600n,
      });

      await o.sync(
        o.doneRow({ modifyTime: '2026-12-02 12:00:00', actualFee: num('0.0') }),
        '2026-12-03T02:00:00.000Z',
      );
      expect(brief(await o.records())).toEqual([
        [1, 'API', FEE_FEN, SETTLED_ISO],
        [2, 'API', 600n, SETTLED_ISO],
        [3, 'API', 0n, SETTLED_ISO],
      ]);
      expect((await o.stored()).settle_commission_fen).toBe(0n);
    });
  },
  TIMEOUT,
);

// 错实现：倒退时照写其余列（est、更新时间、raw_payload_id）、清掉结算额、状态退回 RECEIVED、不告警、抛错重试。
it(
  '[AC-B2-19a#23] 倒退：已判已结算后 payMonth 变回未来日期 → P10，写一条待处理并告警（order.illegal_transition），整条报文不落 orders、结算记录不变',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const o = w.order(app);
      await o.sync(o.doneRow(), RECEIVED_NOW);
      await o.sync(o.doneRow(), FIRST_PAST);
      const before = await o.stored();
      const records = await o.records();
      expect(before.platform_status).toBe('SETTLED');
      expect(brief(records)).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
      expect(await w.eventNames(app)).not.toContain('order.illegal_transition');

      const result = await o.sync(
        o.doneRow({
          payMonth: num('20261220'),
          actualFee: num('9.99'),
          modifyTime: '2026-11-28 09:00:00',
        }),
        LATER,
      );
      expect(result).toMatchObject({ kind: 'pending', reason: 'ILLEGAL_TRANSITION' });
      expect(await o.stored()).toEqual(before);
      expect(await o.records()).toEqual(records);
      expect(await o.history()).toEqual([PAID_STEP, RECEIVED_STEP, SETTLED_STEP]);
      expect(await o.pending()).toEqual([
        expect.objectContaining({ status: 'open', raw_status: '17', order_id: before.order_id }),
      ]);
      const names = await w.eventNames(app);
      expect(names.filter((name) => name === 'order.illegal_transition')).toHaveLength(1);
    });
  },
  TIMEOUT,
);

// 错实现：orders 侧自己看 payMonth / settled_at 判已结算，绕过开关。
it(
  '[AC-B2-19a#24] 开关 off：17 且 payMonth 已过的单停在 RECEIVED、不写结算佣金与结算记录；改回 on 后的下一次同步走 P4',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const o = w.order(app);
      await o.sync(o.doneRow(), RECEIVED_NOW, OFF);
      await o.sync(o.doneRow({ modifyTime: '2026-11-27 12:00:00' }), LATER, OFF);
      expect(await o.stored()).toMatchObject({
        platform_status: 'RECEIVED',
        est_commission_fen: FEE_FEN,
        settle_commission_fen: null,
        settled_at: null,
      });
      expect(await o.records()).toEqual([]);

      await o.sync(o.doneRow({ modifyTime: '2026-11-27 12:00:00' }), '2026-11-29T02:00:00.000Z');
      expect(await o.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        settled_at: PAY_MONTH_AT,
      });
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);
