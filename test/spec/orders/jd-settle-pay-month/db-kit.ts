// B2-19a 落库夹具：京东单经生产适配器 listOrders（可带真实归档传输）取回 DTO，原样（不挑字段）交给真实 worker 入口
// 装配的订单同步流水线（../rebate-wiring/kit.ts keyedWorker，只有队列是替身；结算记录由 settlement 的 recordApi 写）。
// 数据库由测试传进来：本文件不导入 @couli/db/testing。
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { expect, vi } from 'vitest';
import {
  createRootLogger,
  type JobHandler,
  type ReceivedJob,
} from '../../../../apps/api/src/modules/platform/index.ts';
import {
  handleJdSettleRemap,
  type JdSettleRemapJob,
} from '../../../../apps/api/src/modules/orders/jobs/jd-settle-remap.ts';
import type { OrderSyncRuntime } from '../../../../apps/api/src/modules/orders/index.ts';
import {
  createJdArchivedOrders,
  type JdArchivedOrderRef,
} from '../../../../apps/api/src/modules/union/application/jd-archived-orders.ts';
import type {
  RegisteredPlatform,
  UnionOrder,
} from '../../../../apps/api/src/modules/union/index.ts';
import { createArchivingTransport } from '../../../../apps/api/src/modules/union/infra/archive.ts';
import { BEFORE, level } from '../../commission/resolver/kit.ts';
import { seedVersion, version } from '../../commission/snapshot/fixtures.ts';
import { num, row } from '../../union/jd-orders/kit.ts';
import { capture } from '../attribution/kit.ts';
import { keyedWorker } from '../rebate-wiring/kit.ts';
import { runtime } from '../wiring/context-kit.ts';
import { account, at, pid, user } from '../wiring/db-kit.ts';
import { KEY, ON, finishedRow, listed, type SettleSwitch } from './kit.ts';

export const TIMEOUT = 120_000;
export const REMAP_JOB: JdSettleRemapJob = 'jd_settle_remap';
/** 下单（北京 10-30 10:00:01）之后、确认收货之前。 */
export const PAID_NOW = '2026-10-30T04:00:00.000Z';
/** 已收货、payMonth（20261120）未到。 */
export const RECEIVED_NOW = '2026-11-02T02:00:00.000Z';
const ATTR_CODE = 'abcd1234';

/** 合成的十进制单号 / 推广位（不重复）。 */
export function digits(): string {
  return `9${BigInt(`0x${randomUUID().replaceAll('-', '').slice(0, 14)}`)}`;
}

export interface App {
  readonly appId: string;
  readonly accountId: string;
  readonly slot: string;
}

/** 日志的平铺字段里这里只看 reason。 */
interface AlertFields {
  readonly reason?: unknown;
}

interface QueueStub {
  readonly register: { readonly mock: { readonly calls: [string, JobHandler][] } };
}

/** seq、source、金额、settled_at，按 seq。 */
export function brief(
  rows: readonly {
    readonly seq: number;
    readonly source: string;
    readonly settle_commission_fen: bigint;
    readonly settled_at: Date;
  }[],
): [number, string, bigint, string][] {
  return rows.map((r) => [r.seq, r.source, r.settle_commission_fen, r.settled_at.toISOString()]);
}

/** 生产适配器一页的 DTO；archived 为真时经真实归档传输，DTO 的 raw_payload_id 是真的归档行 id。 */
export async function page(
  db: Kysely<DB>,
  appId: string,
  rows: readonly Record<string, unknown>[],
  now: string,
  settle: SettleSwitch = ON,
): Promise<readonly UnionOrder[]> {
  const logger = createRootLogger(
    { level: 'error', entry: 'worker', appEnv: 'test' },
    { write: () => undefined },
  );
  const result = await listed(
    rows,
    {
      now,
      settle,
      archive: (transport, clock) => createArchivingTransport(transport, { db, clock, logger }),
    },
    { appId },
  );
  expect(result.rejected ?? [], 'rejected rows').toEqual([]);
  expect(result.items).toHaveLength(rows.length);
  for (const order of result.items) expect(order.raw_payload_id).toMatch(/^[0-9]+$/);
  return result.items;
}

async function startWorker(db: Kysely<DB>) {
  const worker = await keyedWorker(db);
  try {
    const r: OrderSyncRuntime = await runtime(worker.context);
    const clock = worker.clock;
    const queue = worker.context.get(worker.platform.JOB_QUEUE, { strict: false }) as QueueStub;

    async function app(): Promise<App> {
      const a = await account(db, { platform: 'jd' });
      const owner = await user(db, a.app_id, { attr_code: ATTR_CODE });
      const slot = digits();
      await pid(db, a, { pid: slot });
      await level(db, a.app_id, owner.id, 'L1', BEFORE);
      await seedVersion(db, a.app_id, version());
      return { appId: a.app_id, accountId: a.id, slot };
    }

    async function setConfig(target: App, key: string, value: unknown): Promise<void> {
      await db
        .insertInto('config_items')
        .values({
          app_id: target.appId,
          key,
          value: JSON.stringify(value),
          version: 1,
          updated_by: 'fixture',
        })
        .execute();
    }

    /** 开关的配置行：首次写入或改值（适配器侧另用同值的 SettleSwitch，两处始终一致）。 */
    async function setSwitch(target: App, on: boolean): Promise<void> {
      const stored = await db
        .selectFrom('config_items')
        .select('version')
        .where('app_id', '=', target.appId)
        .where('key', '=', KEY)
        .executeTakeFirst();
      if (stored === undefined) return setConfig(target, KEY, on);
      await db
        .updateTable('config_items')
        .set({ value: JSON.stringify(on), version: stored.version + 1 })
        .where('app_id', '=', target.appId)
        .where('key', '=', KEY)
        .execute();
    }

    /**
     * 直接写库 count 张报文未归档（raw_payload_id 为空）的已收货京东单，下单与入库时刻都是 atIso；
     * 子订单号与订单 id 都以 lead 开头，供排在别的单之前或之后。
     */
    async function strays(target: App, count: number, atIso: string, lead: string): Promise<void> {
      const when = at(atIso);
      const rows = Array.from({ length: count }, () => ({
        order_id: `${lead.repeat(8)}${randomUUID().slice(8)}`,
        app_id: target.appId,
        platform: 'jd',
        sub_order_id: `${lead}${digits()}`,
        attr_at: when,
        created_at: when,
      }));
      for (let start = 0; start < count; start += 200) {
        const keys = rows.slice(start, start + 200);
        await db.insertInto('order_keys').values(keys).execute();
        await db
          .insertInto('orders')
          .values(
            keys.map((key) => ({
              ...key,
              raw_item_id: 'synthetic-item',
              pay_amount_fen: 4410n,
              est_commission_fen: 789n,
              platform_status: 'RECEIVED',
              paid_at: when,
              received_at: when,
              updated_at: when,
            })),
          )
          .execute();
      }
    }

    /** 一条 DTO 经生产流水线；worker 的注入时钟拨到 now。 */
    function process(
      target: Pick<App, 'appId' | 'accountId'>,
      order: UnionOrder,
      now: string,
      platform: RegisteredPlatform = 'jd',
    ) {
      clock.set(now);
      return capture(() =>
        r.pipeline.process(order, {
          app_id: target.appId,
          platform,
          union_account_id: target.accountId,
          query_kind: 'increment',
          scene: '-',
          window_start: '2026-10-01T02:03:04.000Z',
          window_end: clock.now().toISOString(),
          requestId: randomUUID(),
        }),
      );
    }

    function orderBy(target: App, subOrderId: string) {
      const rowsOf = () =>
        db
          .selectFrom('orders')
          .selectAll()
          .where('app_id', '=', target.appId)
          .where('sub_order_id', '=', subOrderId)
          .execute();
      async function stored() {
        const rows = await rowsOf();
        expect(rows, 'the order row').toHaveLength(1);
        return rows[0]!;
      }
      async function records() {
        const current = await stored();
        return db
          .selectFrom('order_settlements')
          .selectAll()
          .where('app_id', '=', target.appId)
          .where('order_id', '=', current.order_id)
          .orderBy('seq')
          .execute();
      }
      /** 平台状态的 history：[from, event, to]，按写入顺序。 */
      async function history() {
        const current = await stored();
        const rows = await db
          .selectFrom('order_status_history')
          .select(['from_status', 'event', 'to_status'])
          .where('app_id', '=', target.appId)
          .where('order_id', '=', current.order_id)
          .where('field', '=', 'platform')
          .orderBy('id')
          .execute();
        return rows.map((h) => [h.from_status, h.event, h.to_status]);
      }
      async function pending() {
        return db
          .selectFrom('order_sync_pending')
          .selectAll()
          .where('app_id', '=', target.appId)
          .where('sub_order_id', '=', subOrderId)
          .where('reason', '=', 'ILLEGAL_TRANSITION')
          .execute();
      }
      /** 同步信号写的维权记录类型（P7 → INVALID_AFTER_SETTLE），按写入先后。 */
      async function rightsTypes(): Promise<string[]> {
        const current = await stored();
        const rows = await db
          .selectFrom('order_rights')
          .select('type')
          .where('app_id', '=', target.appId)
          .where('order_id', '=', current.order_id)
          .orderBy('created_at')
          .execute();
        return rows.map((r) => r.type);
      }
      /** 别的任务导入的结算明细记录（source=STATEMENT）。 */
      async function statement(fen: bigint, settledAt: Date): Promise<void> {
        const current = await stored();
        await db
          .insertInto('order_settlements')
          .values({
            app_id: target.appId,
            order_id: current.order_id,
            seq: 1,
            source: 'STATEMENT',
            settle_commission_fen: fen,
            settled_at: settledAt,
            content_hash: randomUUID(),
            created_at: clock.now(),
          })
          .execute();
      }
      return { subOrderId, stored, records, history, pending, rightsTypes, statement };
    }

    /** 本 App 成员名下的一张京东单：归因串、推广位与夹具一致；报文只改 overrides。 */
    function order(target: App) {
      const subOrderId = digits();
      const orderNo = digits();
      const identity = {
        id: subOrderId,
        orderId: num(orderNo),
        positionId: num(target.slot),
        subUnionId: `n_${ATTR_CODE}`,
      };
      const paidRow = (overrides: Record<string, unknown> = {}) =>
        row({ ...identity, ...overrides });
      const doneRow = (overrides: Record<string, unknown> = {}) =>
        finishedRow({ ...identity, ...overrides });
      async function fetch(input: Record<string, unknown>, now: string, settle?: SettleSwitch) {
        const [dto] = await page(db, target.appId, [input], now, settle);
        return dto!;
      }
      /** 同步一次，必须走通；返回流水线结果。 */
      async function sync(input: Record<string, unknown>, now: string, settle?: SettleSwitch) {
        const result = await process(target, await fetch(input, now, settle), now);
        expect(result).toMatchObject({ ok: true });
        return result.ok ? result.value : undefined;
      }
      return { ...orderBy(target, subOrderId), paidRow, doneRow, fetch, sync };
    }

    function jobOf(target: App): ReceivedJob {
      return {
        id: randomUUID(),
        queue: 'order-sync',
        name: REMAP_JOB,
        payload: { app_id: target.appId, union_account_id: target.accountId },
        attempt: 1,
      };
    }

    /**
     * 直接跑任务处理器：真实流水线、真实归档读取；归档读取的入参与日志可观察。
     * afterRead 在第一次读完归档、结果交给处理器之前跑一次（插入一次新报文同步）。
     */
    async function remap(
      target: App,
      now: string,
      settle: SettleSwitch = ON,
      afterRead?: () => Promise<void>,
    ) {
      clock.set(now);
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const real = createJdArchivedOrders({ db, clock, settleByPayMonth: settle });
      let pendingHook = afterRead;
      const read = vi.fn(async (ref: JdArchivedOrderRef) => {
        const result = await real.read(ref);
        const hook = pendingHook;
        pendingHook = undefined;
        await hook?.();
        return result;
      });
      await handleJdSettleRemap(jobOf(target), {
        db,
        clock,
        logger,
        pipeline: r.pipeline,
        archived: { read },
      });
      const calls = [...logger.warn.mock.calls, ...logger.error.mock.calls];
      const alerts = calls.map(([fields]) => fields as AlertFields);
      return {
        refs: read.mock.calls.map(([ref]) => ref),
        /** 带这个 reason 的告警（warn 或 error）条数。 */
        alerted: (reason: string) => alerts.filter((fields) => fields.reason === reason).length,
        alerts,
        logged: inspect([logger.info.mock.calls, calls], { depth: null }),
      };
    }

    /** 经 worker 装配登记的 order-sync 处理器投递一次任务（生产接线）。 */
    async function deliver(target: App, now: string) {
      clock.set(now);
      const handlers = queue.register.mock.calls.filter(([name]) => name === 'order-sync');
      expect(handlers, 'the order-sync handler of the worker entry').toHaveLength(1);
      return capture(() => handlers[0]![1](jobOf(target)));
    }

    async function eventNames(target: App): Promise<string[]> {
      const rows = await db
        .selectFrom('event_log')
        .select('name')
        .where('app_id', '=', target.appId)
        .execute();
      return rows.map((event) => event.name);
    }

    return {
      clock,
      app,
      setConfig,
      setSwitch,
      strays,
      process,
      order,
      orderBy,
      remap,
      deliver,
      eventNames,
      close: worker.close,
    };
  } catch (error) {
    await worker.close();
    throw error;
  }
}

export type JdWorker = Awaited<ReturnType<typeof startWorker>>;

/** 在 db 上起一个生产 worker 跑 test，总会关掉。 */
export async function withJdWorker(
  db: Kysely<DB>,
  test: (worker: JdWorker) => Promise<void>,
): Promise<void> {
  const worker = await startWorker(db);
  try {
    await test(worker);
  } finally {
    await worker.close();
  }
}
