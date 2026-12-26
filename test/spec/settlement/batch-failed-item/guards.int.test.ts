import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { getAssetSnapshotStatus } from '../../../../apps/api/src/modules/ledger/index.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/index.ts';
import { lockCreditGateExclusive } from '../../../../apps/api/src/modules/settlement/batch/credit-gate.ts';
import {
  createBatchExecutor,
  type BatchExecutorDependencies,
} from '../../../../apps/api/src/modules/settlement/batch/executor/executor.ts';
import {
  PLATFORM,
  TIMEOUT,
  creditedOnce,
  databaseFixture,
  fixture,
  nth,
  p0Orders,
  untouched,
} from '../batch-executor/kit.ts';

const p = databaseFixture(createTestDatabase);
const MIDNIGHT = '2032-07-25T00:01:00+08:00';

// D10-4634：第一单的入账错误可以越过。第二单的守卫错误必须盖过首错，
// 第三单完全正常，即使事务随后回滚，也不能尝试它。
async function takeover() {
  const f = await fixture(p.db);
  const orders = await p0Orders(f, 'guard', 3);
  const bad = nth(orders, 0);
  const second = nth(orders, 1);
  const batch = await f.batch(orders, { status: 'EXECUTING', settle_run_id: randomUUID() });
  const attempted: string[] = [];
  const lines: string[] = [];
  const credit = f.h.boot();
  const firstError = new Error('first order credit failed');

  function run(
    ports: Partial<Pick<BatchExecutorDependencies, 'configOn' | 'snapshotStatus' | 'db'>>,
    afterSecondCredit?: () => Promise<void>,
  ) {
    const executor = createBatchExecutor({
      db: f.db,
      clock: f.clock,
      logger: createRootLogger(
        { level: 'info', entry: 'test', appEnv: 'test' },
        { write: (line: string) => void lines.push(line) },
      ),
      config: f.config,
      snapshotStatus: getAssetSnapshotStatus,
      creditOrder: {
        async credit(trx, input) {
          attempted.push(input.orderId);
          if (input.orderId === bad.orderId) throw firstError;
          const result = await credit.credit(trx, input);
          if (input.orderId === second.orderId) await afterSecondCredit?.();
          return result;
        },
      },
      creditBeneficiary: { execute: async () => ({ result: 'deferred' }) },
      events: { publish: f.executorPublish },
      ...ports,
    });
    return executor.run({ appId: f.appId, batchId: batch.batchId });
  }

  async function stopped(stage: 'before_credit' | 'after_credit', conflict?: 'batch' | 'item') {
    expect(attempted).toEqual(
      stage === 'before_credit' ? [bad.orderId] : [bad.orderId, second.orderId],
    );
    for (const order of orders) {
      await untouched(f, order);
      expect(await f.h.balance(order.user('direct'))).toBe(0n);
      const item = await f.itemOf(batch, order);
      if (conflict === 'item' && order === second) {
        expect(item).toMatchObject({ result: 'skipped', skip_reason: 'hold' });
      } else {
        expect(item.result).toBeNull();
      }
    }
    expect(await f.stored(batch)).toMatchObject({
      status: conflict === 'batch' ? 'PARTIAL' : 'EXECUTING',
      credited_count: 0,
      finished_at: null,
    });
    expect(f.executorPublish).not.toHaveBeenCalled();
    // 守卫失败本身是否记日志不限。只有第一张订单入账失败，末单不能被报成坏单。
    const failures = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((row) => row['event'] === 'settle_batch_item_failed')
      .map((row) => row['item_id'])
      .filter((id) => id !== batch.items.get(second.orderId));
    expect(failures).toEqual([batch.items.get(bad.orderId)]);
  }

  return { f, batch, orders, second, attempted, firstError, run, stopped };
}

it(
  '[AC-B2-18e#11] BR-FUND-04 ⑦ SB9 越过坏单后，平台锁内复读开关抛普通错误，原样抛出并立即停止',
  async () => {
    const t = await takeover();
    const failure = new Error('switch read failed');
    let failed = false;
    const delivery = t.run({
      configOn(on) {
        if (!on.isTransaction || !t.attempted.length || failed) return t.f.config;
        return {
          async get(appId, key) {
            if (key === `credit.enabled.${PLATFORM}`) {
              failed = true;
              throw failure;
            }
            return t.f.config.get(appId, key);
          },
        };
      },
    });
    await expect(delivery).rejects.toBe(failure);
    await t.stopped('before_credit');
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#12] BR-FUND-04 ⑦ SB9 越过坏单后，下一单提交前跨日读快照失败，整单回滚并原样抛出快照错误',
  async () => {
    const t = await takeover();
    const failure = new Error('snapshot read failed');
    let failed = false;
    const delivery = t.run(
      {
        async snapshotStatus(on, input, clock) {
          if (on.isTransaction && input.accountingDate === '2032-07-24' && !failed) {
            failed = true;
            throw failure;
          }
          return getAssetSnapshotStatus(on, input, clock);
        },
      },
      async () => {
        t.f.clock.set(MIDNIGHT);
        // 若吞掉本次读错，下一次检查可以通过，第三单就会被错误地执行。
        await t.f.snapshotDone('2032-07-24');
      },
    );
    await expect(delivery).rejects.toBe(failure);
    await t.stopped('after_credit');
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#13] BR-FUND-04 ⑦ SB9 越过坏单后，下一单等待平台锁超时，立即抛出数据库锁错误',
  async () => {
    const t = await takeover();
    const holder = await p.db.startTransaction().execute();
    let blocked = false;
    try {
      const delivery = t.run({
        db: p.pool(),
        configOn(on) {
          if (on.isTransaction || !t.attempted.length) return t.f.config;
          return {
            async get(appId, key) {
              // 首单已回滚放锁。只挡第二单，若执行器继续到第三单，先解除阻塞。
              if (key === 'settle.auto.enabled') {
                if (!blocked) {
                  await lockCreditGateExclusive(holder, appId, PLATFORM);
                  await sql`SET lock_timeout = '200ms'`.execute(on);
                  blocked = true;
                } else if (!holder.isRolledBack) {
                  await holder.rollback().execute();
                }
              }
              return t.f.config.get(appId, key);
            },
          };
        },
      });
      await expect(delivery).rejects.toMatchObject({ code: '55P03' });
      expect(blocked).toBe(true);
      expect(holder.isRolledBack).toBe(false);
      await t.stopped('before_credit');
    } finally {
      if (!holder.isRolledBack) await holder.rollback().execute();
    }
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#14] BR-FUND-04 ⑦ SB6/SB9 越过坏单后，批次已退出执行中，计数失败须回滚当前单并立即停下',
  async () => {
    const t = await takeover();
    const delivery = t.run({}, async () => {
      // 独立连接提交状态变化，让当前事务里的入账计数无法落到执行中批次。
      await p.db
        .updateTable('settle_batches')
        .set({ status: 'PARTIAL' })
        .where('app_id', '=', t.f.appId)
        .where('batch_id', '=', t.batch.batchId)
        .where('status', '=', 'EXECUTING')
        .execute();
    });
    await expect(delivery).rejects.toThrow(
      `settle batch ${t.batch.batchId} credited_count not counted`,
    );
    await t.stopped('after_credit', 'batch');
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#15] BR-FUND-04 ⑦ SB9 越过坏单后，下一条明细已被处理，保留并发结果并立即抛错',
  async () => {
    const t = await takeover();
    const delivery = t.run({}, async () => {
      await p.db
        .updateTable('settle_batch_items')
        .set({ result: 'skipped', skip_reason: 'hold' })
        .where('app_id', '=', t.f.appId)
        .where('batch_id', '=', t.batch.batchId)
        .where('order_id', '=', t.second.orderId)
        .where('result', 'is', null)
        .execute();
    });
    const itemId = t.batch.items.get(t.second.orderId);
    await expect(delivery).rejects.toThrow(`settle batch item ${itemId} was already processed`);
    await t.stopped('after_credit', 'item');
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#16] BR-FUND-04 ⑦ 跨日细则、SB9 越过坏单后，提交前跨日且快照未就绪，正常暂停并在快照完成后续跑',
  async () => {
    const t = await takeover();
    const delivery = t.run({}, async () => t.f.clock.set(MIDNIGHT));
    const outcome = await delivery.catch((error: unknown) => {
      if (error !== t.firstError) throw error;
      return error;
    });
    expect(outcome).toMatchObject({ outcome: 'day_rollover' });
    await t.stopped('after_credit');
    await t.f.snapshotDone('2032-07-24');
    expect(await t.f.run(t.batch)).toMatchObject({ outcome: 'done' });
    for (const order of t.orders) await creditedOnce(t.f, order);
    expect(await t.f.doneEvents()).toHaveLength(1);
  },
  TIMEOUT,
);
