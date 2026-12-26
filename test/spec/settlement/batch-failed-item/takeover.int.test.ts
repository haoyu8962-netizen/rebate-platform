import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { getAssetSnapshotStatus } from '../../../../apps/api/src/modules/ledger/index.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/index.ts';
import {
  createBatchExecutor,
  type BatchExecutorDependencies,
} from '../../../../apps/api/src/modules/settlement/batch/executor/executor.ts';
import {
  TIMEOUT,
  creditedOnce,
  databaseFixture,
  fixture,
  nth,
  p0Orders,
  untouched,
  type Fixture,
  type SeededBatch,
} from '../batch-executor/kit.ts';
import { beneficiaryItemOf } from '../worker/credit-kit.ts';

const p = databaseFixture(createTestDatabase);

// 只替换故障点，明细和批次仍由执行器写入，捕获实际序列化后的日志。
function delivery(
  f: Fixture,
  batch: SeededBatch,
  ports: Partial<Pick<BatchExecutorDependencies, 'creditOrder' | 'creditBeneficiary' | 'configOn'>>,
) {
  const lines: string[] = [];
  const executor = createBatchExecutor({
    db: f.db,
    clock: f.clock,
    logger: createRootLogger(
      { level: 'info', entry: 'test', appEnv: 'test' },
      { write: (line: string) => void lines.push(line) },
    ),
    snapshotStatus: getAssetSnapshotStatus,
    config: f.config,
    events: { publish: f.executorPublish },
    creditOrder: f.h.boot(),
    creditBeneficiary: { execute: async () => ({ result: 'deferred' }) },
    ...ports,
  });
  return {
    run: () => executor.run({ appId: f.appId, batchId: batch.batchId }),
    lines,
    failures: () =>
      lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((row) => row['event'] === 'settle_batch_item_failed')
        .map((row) => [row['item_id'], row['error_name']]),
  };
}

it(
  '[AC-B2-18e#1] BR-FUND-04 ⑦ SB9/SB6 首投遇错即停，接管只回滚坏单，其余各入账一次，全部成功才发完成事件',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'rollback', 4);
    const bad = nth(orders, 1);
    const b = await f.batch(orders, { settle_run_id: randomUUID() });
    const failure = new Error('after credit');
    const credit = f.h.boot();
    const attempt = delivery(f, b, {
      creditOrder: {
        async credit(trx, input) {
          const result = await credit.credit(trx, input);
          // 凭证、余额、返利状态都已写入这张单的事务，此时才出错。
          if (input.orderId === bad.orderId) throw failure;
          return result;
        },
      },
    });
    await expect(attempt.run()).rejects.toBe(failure);
    await creditedOnce(f, nth(orders, 0));
    for (const order of orders.slice(1)) await untouched(f, order);
    expect(await f.stored(b)).toMatchObject({ status: 'EXECUTING', credited_count: 1 });

    await expect(attempt.run()).rejects.toBe(failure);
    expect(await f.stored(b)).toMatchObject({
      status: 'EXECUTING',
      finished_at: null,
      credited_count: 3,
    });
    await untouched(f, bad);
    expect(await f.h.balance(bad.user('direct'))).toBe(0n);
    expect((await f.itemOf(b, bad)).result).toBeNull();
    for (const order of orders.filter((o) => o !== bad)) {
      await creditedOnce(f, order);
      expect((await f.itemOf(b, order)).result).toBe('credited');
    }
    const completions = async () =>
      (await f.h.published()).map((e) => e.name).filter((name) => name.startsWith('settle.'));
    expect(await completions()).toEqual([]);

    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const order of orders) {
      await creditedOnce(f, order);
      expect((await f.itemOf(b, order)).result).toBe('credited');
    }
    expect(await f.stored(b)).toMatchObject({ status: 'DONE', credited_count: 4 });
    expect((await completions()).sort()).toEqual(['settle.batch_done', 'settle.run_done']);
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#2] BR-FUND-04 ⑦⑫ SB9 同单补记失败后跳过余项，别单继续，逐单记明细号和错误类型且不泄露正文，最后抛首错',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'obligations', 3, (i) =>
      i === 2
        ? {}
        : {
            people: [
              { role: 'self', ratioBp: 4000, state: i === 1 ? 'frozen' : 'normal' },
              { role: 'direct', ratioBp: 800, state: 'frozen' },
            ],
          },
    );
    const own = nth(orders, 0);
    const bad = nth(orders, 1);
    const other = nth(orders, 2);
    for (const o of [own, other]) {
      expect(await f.h.credit(o)).toMatchObject({ outcome: 'credited' });
    }
    const b = await f.batch([bad], { status: 'EXECUTING' });
    const obligations = await f.h.obligations();
    expect(obligations).toHaveLength(3);
    for (const row of obligations) {
      const o = row.order_id === own.orderId ? own : other;
      const id = await beneficiaryItemOf(f.h, b.batchId, o, row);
      b.items.set(row.beneficiary_credit_id, id);
      f.beneficiaryAnswers.set(row.beneficiary_credit_id, { result: 'deferred' });
    }

    const first = new RangeError('private-beneficiary-detail');
    let failedItem: string | undefined;
    const attempt = delivery(f, b, {
      creditBeneficiary: {
        async execute(_trx, input) {
          if (input.orderId === own.orderId && failedItem === undefined) {
            failedItem = input.itemId;
            throw first;
          }
          return { result: 'deferred' };
        },
      },
      creditOrder: {
        async credit() {
          throw new Error('private-order-detail');
        },
      },
    });
    await expect(attempt.run()).rejects.toBe(first);
    expect(attempt.failures()).toEqual([
      [failedItem, 'RangeError'],
      [b.items.get(bad.orderId), 'Error'],
    ]);
    expect(attempt.lines.join('')).not.toContain('private-');
    for (const row of obligations) {
      const item = await f.item(b, row.beneficiary_credit_id);
      expect(item.result).toBe(row.order_id === own.orderId ? null : 'deferred');
    }
    await untouched(f, bad);
    expect((await f.itemOf(b, bad)).result).toBeNull();
    expect((await f.stored(b)).status).toBe('EXECUTING');
    expect(await f.doneEvents()).toHaveLength(0);
    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    await creditedOnce(f, bad);
    for (const row of obligations) {
      expect((await f.item(b, row.beneficiary_credit_id)).result).toBe('deferred');
    }
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#3] BR-FUND-04 ⑦ SB9 接管连续失败 49 单后成功一单清零，再连续失败 50 单即停',
  async () => {
    const f = await fixture(p.db);
    // 两组分别按两位序号排序，第二组首尾正常，中间恰好 50 张坏单。
    const prefix = await p0Orders(f, 'a', 49);
    const tail = await p0Orders(f, 'b', 52);
    const reset = nth(tail, 0);
    const untried = nth(tail, 51);
    const failed = [...prefix, ...tail.slice(1, -1)];
    const b = await f.batch([...prefix, ...tail], { status: 'EXECUTING' });
    const failures = new Map(failed.map((o) => [o.orderId, new Error(o.orderId)]));
    const credit = f.h.boot();
    const attempt = delivery(f, b, {
      creditOrder: {
        async credit(trx, input) {
          const error = failures.get(input.orderId);
          if (error) throw error;
          return credit.credit(trx, input);
        },
      },
    });
    await expect(attempt.run()).rejects.toBe(failures.get(nth(prefix, 0).orderId));
    await creditedOnce(f, reset);
    expect(attempt.failures()).toEqual(failed.map((o) => [b.items.get(o.orderId), 'Error']));
    await untouched(f, untried);
    for (const o of [...failed, untried]) expect((await f.itemOf(b, o)).result).toBeNull();
    expect(await f.stored(b)).toMatchObject({ status: 'EXECUTING', credited_count: 1 });
    expect(await f.doneEvents()).toHaveLength(0);
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#4] BR-FUND-04 ⑦ SB9 跳过坏单后，下一单事务内开关读数过期，立即抛开关错误，后续订单不入账',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'stale', 3);
    const b = await f.batch(orders, { status: 'EXECUTING' });
    const bad = nth(orders, 0);
    let afterFailure = false;
    let slow: Fixture['db'] | undefined;
    const credit = f.h.boot();
    const attempt = delivery(f, b, {
      creditOrder: {
        async credit(trx, input) {
          if (input.orderId === bad.orderId) {
            afterFailure = true;
            throw new Error('order failed');
          }
          return credit.credit(trx, input);
        },
      },
      configOn(on) {
        if (!afterFailure || !on.isTransaction) return f.config;
        // 仅这次明细事务读不到同时有效的两个值，若错误地继续，后面的单可以入账。
        slow ??= on;
        if (slow !== on) return f.config;
        return {
          async get(appId, key) {
            if (key.startsWith('credit.enabled.')) f.clock.advanceMs(60_000);
            return f.config.get(appId, key);
          },
        };
      },
    });
    await expect(attempt.run()).rejects.toMatchObject({ name: 'SwitchReadStale' });
    for (const o of orders) {
      await untouched(f, o);
      expect((await f.itemOf(b, o)).result).toBeNull();
    }
    expect(await f.stored(b)).toMatchObject({ status: 'EXECUTING', credited_count: 0 });
    expect(await f.doneEvents()).toHaveLength(0);
    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const o of orders) await creditedOnce(f, o);
  },
  TIMEOUT,
);

it(
  '[AC-B2-18e#5] BR-FUND-04 ⑦ SB7/SB8 接管遇坏单后开关关闭，转为 PARTIAL，恢复开关仍须手动继续',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'pause', 3);
    const b = await f.batch(orders, { status: 'EXECUTING' });
    const failure = new Error('item failed before switch check');
    f.onCredit(nth(orders, 1), async () => {
      f.switches.set('settle.auto.enabled', false);
      throw failure;
    });
    const outcome = await f.run(b).catch((error: unknown) => {
      if (error !== failure) throw error;
      return failure;
    });
    expect(outcome).toMatchObject({ outcome: 'partial' });
    expect(await f.stored(b)).toMatchObject({ status: 'PARTIAL', credited_count: 1 });
    await creditedOnce(f, nth(orders, 0));
    for (const o of orders.slice(1)) {
      await untouched(f, o);
      expect((await f.itemOf(b, o)).result).toBeNull();
    }
    expect(await f.doneEvents()).toHaveLength(0);
    f.switches.set('settle.auto.enabled', true);
    expect(await f.run(b)).toMatchObject({ outcome: 'idle' });
    await f.resume(b);
    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const o of orders) await creditedOnce(f, o);
  },
  TIMEOUT,
);
