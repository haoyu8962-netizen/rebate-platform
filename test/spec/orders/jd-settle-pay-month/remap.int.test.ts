// B2-19a · 本地日跑补拉（BR-FUND-02 细则第 1 点；D10-2603 payMonth 过后京东不再更新）。归档行由生产适配器经真实归档
// 传输写入；任务经 raw_payload_id 取归档、按 sub_order_id 找行、用此刻的注入时钟重映射后走流水线（update-step）。
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createJdArchivedOrders } from '../../../../apps/api/src/modules/union/application/jd-archived-orders.ts';
import { order as unionOrder } from '../attribution/kit.ts';
import { account, at, pid } from '../wiring/db-kit.ts';
import {
  PAID_NOW,
  RECEIVED_NOW,
  TIMEOUT,
  brief,
  digits,
  page,
  withJdWorker,
  type App,
  type JdWorker,
} from './db-kit.ts';
import {
  FEE_FEN,
  FIRST_PAST,
  KEY,
  LAST_NOT_PAST,
  LATER,
  OFF,
  ON,
  PAY_MONTH_AT,
  expectNotSettled,
  expectSettled,
  num,
} from './kit.ts';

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

const SETTLED_ISO = PAY_MONTH_AT.toISOString();
/** 没有这个 id 的归档行：已过保留期（按月整分区删除）。 */
const EXPIRED_ID = '9007199254740993';

/** 一张已收货、payMonth 未到、报文已归档的京东单。 */
async function receivedOrder(w: JdWorker, app: App) {
  const o = w.order(app);
  await o.sync(o.paidRow(), PAID_NOW);
  await o.sync(o.doneRow(), RECEIVED_NOW);
  expect(await o.stored()).toMatchObject({
    platform_status: 'RECEIVED',
    settle_commission_fen: null,
  });
  return o;
}

// 错实现：用归档时刻而不是此刻的时钟判（永远未过）；给别的行；不按 App 限定；过期时编一条；旧 JSON.parse 丢精度。
it(
  '[AC-B2-19a#25] 归档读取：按 sub_order_id 找行、用此刻的注入时钟重映射（同一归档，未过 → 不结算，过了 → 已结算），raw_payload_id 仍是该归档行；归档不在 → payload_missing，别的 App 的归档也算不在，页里没有这一行 → row_missing；开关关 → 不结算',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const other = await w.app();
      const [a, b] = [w.order(app), w.order(app)];
      const [first, second] = await page(
        db,
        app.appId,
        [a.doneRow(), b.doneRow({ actualFee: num('3.21') })],
        RECEIVED_NOW,
      );
      const rawPayloadId = first!.raw_payload_id!;
      expect(second!.raw_payload_id).toBe(rawPayloadId);
      const ref = { appId: app.appId, rawPayloadId, subOrderId: b.subOrderId };
      const archived = createJdArchivedOrders({ db, clock: w.clock, settleByPayMonth: ON });

      w.clock.set(LAST_NOT_PAST);
      const early = await archived.read(ref);
      expect(early).toMatchObject({ kind: 'order' });
      if (early.kind === 'order') {
        expectNotSettled(early.order);
        // 未过时与当初同步的 DTO 一模一样（content_hash 不变，流水线即 unchanged）。
        expect(early.order).toEqual(second);
      }

      w.clock.set(FIRST_PAST);
      const late = await archived.read(ref);
      expect(late).toMatchObject({ kind: 'order' });
      if (late.kind === 'order') {
        expectSettled(late.order, 321n);
        expect(late.order.sub_order_id).toBe(b.subOrderId);
        expect(late.order.raw_payload_id).toBe(rawPayloadId);
      }

      const off = createJdArchivedOrders({ db, clock: w.clock, settleByPayMonth: OFF });
      const kept = await off.read(ref);
      expect(kept).toMatchObject({ kind: 'order' });
      if (kept.kind === 'order') expectNotSettled(kept.order);

      expect(await archived.read({ ...ref, rawPayloadId: EXPIRED_ID })).toEqual({
        kind: 'payload_missing',
      });
      expect(await archived.read({ ...ref, appId: other.appId })).toEqual({
        kind: 'payload_missing',
      });
      expect(await archived.read({ ...ref, subOrderId: digits() })).toEqual({
        kind: 'row_missing',
      });
    });
  },
  TIMEOUT,
);

// 错实现：不重映射、绕过 update-step（不写 history / 结算记录）、settled_at 取任务时刻、重复跑再追加、未过就写。
it(
  '[AC-B2-19a#26] payMonth 过后没有新报文：当日跑不动，次日跑 → P4、结算佣金 789、一条 API 记录、settled_at = payMonth 当日 00:00，raw_payload_id 不变；再跑（含隔天）幂等，不追加',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const o = await receivedOrder(w, app);
      const before = await o.stored();

      await w.remap(app, LAST_NOT_PAST);
      expect(await o.stored()).toEqual(before);
      expect(await o.records()).toEqual([]);

      const run = await w.remap(app, FIRST_PAST);
      expect(run.refs).toEqual([
        {
          appId: app.appId,
          rawPayloadId: String(before.raw_payload_id),
          subOrderId: o.subOrderId,
        },
      ]);
      const settled = await o.stored();
      expect(settled).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        settled_at: PAY_MONTH_AT,
        union_settled_at: PAY_MONTH_AT,
        raw_payload_id: before.raw_payload_id,
      });
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
      expect((await o.history()).at(-1)).toEqual(['RECEIVED', 'PLATFORM_SETTLED', 'SETTLED']);
      expect(run.alerts).toEqual([]);

      await w.remap(app, FIRST_PAST);
      const again = await w.remap(app, LATER);
      expect(again.refs).toEqual([]);
      expect(await o.stored()).toEqual(settled);
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);

// 错实现：不限平台 / 状态 / App，不排除已有结算记录（含结算明细）的单。
it(
  '[AC-B2-19a#27] 只挑本 App、京东、RECEIVED、尚无结算记录的单：PAID 的、已有结算明细记录的、别的 App 的、拼多多 RECEIVED 的都不读归档、不改',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const other = await w.app();
      const picked = await receivedOrder(w, app);
      const stated = await receivedOrder(w, app);
      await stated.statement(555n, PAY_MONTH_AT);
      const elsewhere = await receivedOrder(w, other);

      // 库内还是 PAID，raw_payload_id 却指着一页已完成的报文。
      const paid = w.order(app);
      const donePage = await paid.fetch(paid.doneRow(), RECEIVED_NOW);
      const paidDto = await paid.fetch(paid.paidRow(), PAID_NOW);
      expect(
        await w.process(app, { ...paidDto, raw_payload_id: donePage.raw_payload_id! }, PAID_NOW),
      ).toMatchObject({ ok: true, value: { kind: 'inserted' } });

      const pddAccount = await account(db, { platform: 'pdd', app_id: app.appId });
      const pddSlot = `slot-${digits()}`;
      await pid(db, pddAccount, { pid: pddSlot });
      const pddSub = digits();
      const pddOrder = unionOrder({
        platform: 'pdd',
        sub_order_id: pddSub,
        promotion_slot: pddSlot,
        raw_status: '2',
        received_at: at('2026-10-31T04:00:00.000Z'),
        service_fee_fen: 0n,
        raw_payload_id: donePage.raw_payload_id!,
      });
      expect(
        await w.process(
          { appId: app.appId, accountId: pddAccount.id },
          pddOrder,
          RECEIVED_NOW,
          'pdd',
        ),
      ).toMatchObject({ ok: true, value: { kind: 'inserted' } });
      const pdd = w.orderBy(app, pddSub);

      const untouched = [stated, elsewhere, paid, pdd];
      const before = await Promise.all(untouched.map((o) => o.stored()));
      expect(before.map((row) => row.platform_status)).toEqual([
        'RECEIVED',
        'RECEIVED',
        'PAID',
        'RECEIVED',
      ]);

      const run = await w.remap(app, LATER);
      expect(run.refs.map((ref) => ref.subOrderId)).toEqual([picked.subOrderId]);
      expect(await picked.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
      });
      expect(await Promise.all(untouched.map((o) => o.stored()))).toEqual(before);
      expect(brief(await stated.records())).toEqual([[1, 'STATEMENT', 555n, SETTLED_ISO]]);
      expect(await elsewhere.records()).toEqual([]);
      expect(await paid.records()).toEqual([]);
      expect(await pdd.records()).toEqual([]);
      expect(run.alerts).toEqual([]);
    });
  },
  TIMEOUT,
);

// 错实现：报文没了就按 est / 当前时间臆造结算；静默跳过；一单失败整批停（坏单先入库，后面的好单不跑）；日志带单号。
it(
  '[AC-B2-19a#28] 报文已过保留期、raw_payload_id 为空、归档页里找不到该行：各记一条告警（reason）、不写结算、订单不变；同一轮的好单照常补上；日志不带子订单号',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const stray = w.order(app);
      const strayPage = await stray.fetch(stray.doneRow(), RECEIVED_NOW);
      const broken = async (rawPayloadId: string | null) => {
        const o = w.order(app);
        const dto = await o.fetch(o.doneRow(), RECEIVED_NOW);
        expect(
          await w.process(app, { ...dto, raw_payload_id: rawPayloadId }, RECEIVED_NOW),
        ).toMatchObject({ ok: true, value: { kind: 'inserted' } });
        return o;
      };
      const expired = await broken(EXPIRED_ID);
      const unarchived = await broken(null);
      const rowless = await broken(strayPage.raw_payload_id!);
      const good = await receivedOrder(w, app);
      const bad = [expired, unarchived, rowless];
      const before = await Promise.all(bad.map((o) => o.stored()));

      const run = await w.remap(app, LATER);
      expect(run.alerted('payload_missing')).toBe(2);
      expect(run.alerted('row_missing')).toBe(1);
      for (const o of [...bad, good]) expect(run.logged).not.toContain(o.subOrderId);
      expect(await Promise.all(bad.map((o) => o.stored()))).toEqual(before);
      for (const o of bad) expect(await o.records()).toEqual([]);
      expect(await good.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
      });
      expect(brief(await good.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);

// 错实现：补拉路径不看开关。
it(
  '[AC-B2-19a#29] 开关 off 时日跑不写结算：订单停在 RECEIVED、没有结算记录；on 后下一轮补上',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const o = await receivedOrder(w, app);
      const before = await o.stored();
      await w.remap(app, FIRST_PAST, OFF);
      expect(await o.stored()).toEqual(before);
      expect(await o.records()).toEqual([]);
      await w.remap(app, LATER);
      expect((await o.stored()).platform_status).toBe('SETTLED');
      expect(brief(await o.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);

// 错实现：处理器没接到 worker 的 order-sync 队列；app.module 没注入归档读取；生产开关读成未配 = 关，或不看 false。
it(
  '[AC-B2-19a#30] 生产接线：worker 入口登记的 order-sync 处理器认任务 jd_settle_remap；开关取 config_items（显式 false 不写；未配 = 开 → 补上），按 App 各读各的',
  async () => {
    await withJdWorker(db, async (w) => {
      const onApp = await w.app();
      const offApp = await w.app();
      await w.setConfig(offApp, KEY, false);
      const on = await receivedOrder(w, onApp);
      const off = await receivedOrder(w, offApp);
      const offBefore = await off.stored();

      expect(await w.deliver(onApp, LATER)).toMatchObject({ ok: true });
      expect(await w.deliver(offApp, LATER)).toMatchObject({ ok: true });
      expect(await on.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        settled_at: PAY_MONTH_AT,
      });
      expect(brief(await on.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
      expect(await off.stored()).toEqual(offBefore);
      expect(await off.records()).toEqual([]);

      expect(await w.deliver(onApp, '2026-11-29T02:00:00.000Z')).toMatchObject({ ok: true });
      expect(brief(await on.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);

/** 说明、新报文改的字段、新报文同步后的订单列、新报文同步后的结算记录。 */
type Interleaved = [
  string,
  Record<string, unknown>,
  Record<string, unknown>,
  ReturnType<typeof brief>,
];
const INTERLEAVED: Interleaved[] = [
  [
    '改金额（actualFee 6.00）',
    { actualFee: num('6.00') },
    { platform_status: 'SETTLED', settle_commission_fen: 600n },
    [[1, 'API', 600n, SETTLED_ISO]],
  ],
  ['失效（validCode 3）', { validCode: num('3') }, { platform_status: 'INVALID' }, []],
];

// 错实现：整批列出候选后不在处理前重核 raw_payload_id 与状态：旧归档把新报文的金额 / 失效盖回去（多一条旧金额记录，
// 失效的单经 P9 回到 SETTLED，raw_payload_id 退回旧报文）。
it.each(INTERLEAVED)(
  '[AC-B2-19a#40] 读完归档、处理之前插入一次新报文同步——%s：最终状态、金额、raw_payload_id 都取新报文，旧归档不追加记录、不改订单',
  async (_name, overrides, expected, records) => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      const o = await receivedOrder(w, app);
      const old = await o.stored();
      const synced: Awaited<ReturnType<typeof o.stored>>[] = [];
      const run = await w.remap(app, LATER, ON, async () => {
        await o.sync(o.doneRow({ ...overrides, modifyTime: '2026-11-28 09:00:00' }), LATER);
        synced.push(await o.stored());
      });
      expect(run.refs).toHaveLength(1);
      expect(synced).toHaveLength(1);
      expect(synced[0]).toMatchObject(expected);
      expect(synced[0]!.raw_payload_id).not.toEqual(old.raw_payload_id);
      expect(await o.stored()).toEqual(synced[0]);
      expect(brief(await o.records())).toEqual(records);
    });
  },
  TIMEOUT,
);

// 错实现：固定 LIMIT、固定顺序、不翻页：补不上的单一直占满一批，后面 payMonth 已过的单永远轮不到（正序、倒序各占一头）。
it(
  '[AC-B2-19a#41] 同一 App 前后各有 600 张补不上的 RECEIVED 京东单（报文未归档）：夹在中间的好单一轮就补上',
  async () => {
    await withJdWorker(db, async (w) => {
      const app = await w.app();
      await w.strays(app, 600, '2026-10-29T02:00:00.000Z', '0');
      const good = await receivedOrder(w, app);
      await w.strays(app, 600, '2026-11-10T02:00:00.000Z', '9');

      const run = await w.remap(app, LATER);
      expect(run.refs.map((ref) => ref.subOrderId)).toContain(good.subOrderId);
      expect(await good.stored()).toMatchObject({
        platform_status: 'SETTLED',
        settle_commission_fen: FEE_FEN,
        settled_at: PAY_MONTH_AT,
      });
      expect(brief(await good.records())).toEqual([[1, 'API', FEE_FEN, SETTLED_ISO]]);
    });
  },
  TIMEOUT,
);
