// A sub-order that fails on every delivery must not keep the ones behind it unpaid (BR-FUND-04 ⑦,
// SB6, SB9). The delivery that starts the batch still stops at the first failure ([AC-B2-04p#11]);
// a take-over goes on with the other orders, then rejects, and the batch stays EXECUTING until the
// failing item itself is processed. Real PostgreSQL, the real executor and the real single credit.
import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { getAssetSnapshotStatus } from '../../../../apps/api/src/modules/ledger/index.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/index.ts';
import { createBatchExecutor } from '../../../../apps/api/src/modules/settlement/batch/executor/executor.ts';
import {
  TIMEOUT,
  creditedOnce,
  databaseFixture,
  fixture,
  nth,
  p0Orders,
  untouched,
  type Fixture,
} from '../batch-executor/kit.ts';
import { failAfter, type SeededOrder } from '../credit/kit.ts';

const p = databaseFixture(createTestDatabase);

/** The next credit of `o` fails with an ordinary error. */
function failNext(f: Fixture, o: SeededOrder, message = `bad order ${o.orderId}`): void {
  f.onCredit(o, () => Promise.reject(new Error(message)));
}

const deliver = (f: Fixture, ...args: Parameters<Fixture['run']>) =>
  Promise.resolve().then(() => f.run(...args));

it(
  '[AC-SETTLE-FAILED-ITEM#1] 第 2 单一直报错：首次投递停在它那里；接管时整笔回滚它、其余照常入账一次，仍以它的错误拒绝，批次保持 EXECUTING、不发完成事件；它恢复后只补它一单并 DONE',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'poison', 4);
    const b = await f.batch(orders);
    const bad = nth(orders, 1);

    failNext(f, bad, 'poison');
    await expect(deliver(f, b)).rejects.toThrow('poison');
    await creditedOnce(f, nth(orders, 0));
    for (const o of orders.slice(1)) await untouched(f, o);

    // 接管：故障点放在明细结果写入之后，余额、凭证、订单都已写过，才验证得出整笔回滚。
    const target = b.items.get(bad.orderId);
    const faulty = failAfter(
      p.db,
      (q) =>
        /^update\s+(?:"app"\.)?"settle_batch_items"/i.test(q.sql) &&
        q.parameters.some((v) => v === target),
    );
    await expect(deliver(f, b, faulty.db)).rejects.toThrow(
      'injected failure after the statement ran',
    );
    expect(faulty.injected()).toBe(1);
    await untouched(f, bad);
    expect((await f.itemOf(b, bad)).result).toBeNull();
    for (const o of [nth(orders, 0), nth(orders, 2), nth(orders, 3)]) {
      await creditedOnce(f, o);
      expect((await f.itemOf(b, o)).result).toBe('credited');
    }
    expect(await f.stored(b)).toMatchObject({
      status: 'EXECUTING',
      credited_count: 3,
      finished_at: null,
    });
    expect(await f.doneEvents()).toHaveLength(0);

    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const o of orders) await creditedOnce(f, o);
    expect(await f.stored(b)).toMatchObject({ status: 'DONE', credited_count: 4 });
    expect(await f.doneEvents()).toHaveLength(1);
    const calls = (o: SeededOrder) =>
      f.creditCalls.filter((c) => c.input.orderId === o.orderId).length;
    expect(orders.map(calls)).toEqual([1, 3, 1, 1]);
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#2] 接管时某单入账失败，同一次投递不再试这单的受益人补记项；别的订单的补记项照常执行',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'same-order', 3);
    const [first, bad, other] = [nth(orders, 0), nth(orders, 1), nth(orders, 2)];
    const b = await f.batch([first, bad]);
    const own = await f.beneficiaryItem(b, bad, 'self');
    const others = await f.beneficiaryItem(b, other, 'self');
    for (const { beneficiaryCreditId } of [own, others]) {
      f.beneficiaryAnswers.set(beneficiaryCreditId, { result: 'credited', amountFen: 1n });
    }
    failNext(f, first);
    await expect(deliver(f, b)).rejects.toThrow(first.orderId);

    failNext(f, bad);
    await expect(deliver(f, b)).rejects.toThrow(bad.orderId);
    await creditedOnce(f, first);
    expect(f.beneficiaryCalls.map((c) => c.input.beneficiaryCreditId)).toEqual([
      others.beneficiaryCreditId,
    ]);
    expect((await f.item(b, own.beneficiaryCreditId)).result).toBeNull();

    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    expect((await f.item(b, own.beneficiaryCreditId)).result).toBe('credited');
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#3] 接管时绕过坏单之后开关被关：照 SB7 停为 PARTIAL，坏单与后面的单都未处理；继续执行后各入账一次',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'switch', 3);
    const b = await f.batch(orders);
    failNext(f, nth(orders, 0));
    await expect(deliver(f, b)).rejects.toThrow();

    f.onCredit(nth(orders, 0), () => {
      f.switches.set('settle.auto.enabled', false);
      return Promise.reject(new Error('bad order'));
    });
    expect(await f.run(b)).toMatchObject({ outcome: 'partial' });
    expect((await f.stored(b)).status).toBe('PARTIAL');
    for (const o of orders) await untouched(f, o);

    f.switches.set('settle.auto.enabled', true);
    await f.resume(b);
    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const o of orders) await creditedOnce(f, o);
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#4] 一次接管里连续失败满 50 单即停（不是某一单的问题），不再试后面的单，也不写任何结果',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'systemic', 52);
    const b = await f.batch(orders);
    failNext(f, nth(orders, 0));
    await expect(deliver(f, b)).rejects.toThrow();
    const before = f.creditCalls.length;

    for (const o of orders) failNext(f, o);
    await expect(deliver(f, b)).rejects.toThrow(nth(orders, 0).orderId);
    expect(f.creditCalls.length - before).toBe(50);
    expect(await f.stored(b)).toMatchObject({ status: 'EXECUTING', credited_count: 0 });
    expect((await f.itemOf(b, nth(orders, 51))).result).toBeNull();
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#5] 接管时在明细事务里连续读不到有效的开关：不算某一单的问题，立即以该错误拒绝，不再处理后面的单',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'stale', 2);
    const b = await f.batch(orders);
    failNext(f, nth(orders, 0));
    await expect(deliver(f, b)).rejects.toThrow();

    // 第 1 次在明细事务外读（有效），接着事务内的 3 轮每轮两次读之间都超过缓存期，之后恢复正常。
    let creditReads = 0;
    f.config.get.mockImplementation((_appId: string, key: string) => {
      if (key.startsWith('credit.enabled.')) {
        creditReads += 1;
        if (creditReads >= 2 && creditReads <= 4) {
          f.clock.set(new Date(f.clock.now().getTime() + 60_000));
        }
      }
      return Promise.resolve(f.switches.get(key));
    });
    await expect(deliver(f, b)).rejects.toThrow('could not be read together');
    expect(creditReads).toBe(4);
    for (const o of orders) await untouched(f, o);
    expect((await f.stored(b)).status).toBe('EXECUTING');

    expect(await f.run(b)).toMatchObject({ outcome: 'done' });
    for (const o of orders) await creditedOnce(f, o);
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#6] 坏单夹着正常单、坏单总数超过 50 但没有连续满 50：一次接管把正常单全部入账，坏单都留待处理，批次保持 EXECUTING',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'mixed', 58);
    const b = await f.batch(orders);
    const good = [30, 57].map((i) => nth(orders, i));
    const bad = orders.filter((o) => !good.includes(o));
    failNext(f, nth(orders, 0));
    await expect(deliver(f, b)).rejects.toThrow();

    for (const o of bad) failNext(f, o);
    await expect(deliver(f, b)).rejects.toThrow(nth(orders, 0).orderId);
    for (const o of good) await creditedOnce(f, o);
    for (const o of bad) expect((await f.itemOf(b, o)).result).toBeNull();
    expect(await f.stored(b)).toMatchObject({ status: 'EXECUTING', credited_count: 2 });
  },
  TIMEOUT,
);

it(
  '[AC-SETTLE-FAILED-ITEM#7] 接管时每张失败的单各记一条日志：带明细号与错误类型，不带错误正文',
  async () => {
    const f = await fixture(p.db);
    const orders = await p0Orders(f, 'logged', 2);
    const b = await f.batch(orders);
    failNext(f, nth(orders, 0));
    await expect(deliver(f, b)).rejects.toThrow();

    const lines: string[] = [];
    const errors = new Map<string, Error>([
      [nth(orders, 0).orderId, new TypeError('secret one')],
      [nth(orders, 1).orderId, new RangeError('secret two')],
    ]);
    const executor = createBatchExecutor({
      db: p.db,
      clock: f.clock,
      logger: createRootLogger(
        { level: 'info', entry: 'test', appEnv: 'test' },
        { write: (line: string) => void lines.push(line) },
      ),
      config: f.config,
      snapshotStatus: getAssetSnapshotStatus,
      creditOrder: {
        credit: (_trx, input) => Promise.reject(errors.get(input.orderId) ?? new Error('unknown')),
      },
      creditBeneficiary: { execute: () => Promise.reject(new Error('not used')) },
      events: { publish: () => Promise.reject(new Error('not used')) },
    });
    await expect(executor.run({ appId: f.appId, batchId: b.batchId })).rejects.toThrow(
      'secret one',
    );

    const failed = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line['event'] === 'settle_batch_item_failed');
    expect(failed.map((line) => [line['item_id'], line['error_name']])).toEqual([
      [b.items.get(nth(orders, 0).orderId), 'TypeError'],
      [b.items.get(nth(orders, 1).orderId), 'RangeError'],
    ]);
    expect(lines.join('')).not.toContain('secret');
  },
  TIMEOUT,
);
