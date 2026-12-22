import { performance } from 'node:perf_hooks';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { lockCreditGateExclusive } from '../../../../apps/api/src/modules/settlement/batch/credit-gate.ts';
import { PLATFORM, deferred, fixture, nth, p0Keys, p0Orders } from '../batch-executor/kit.ts';
import { setConfig } from '../worker/kit.ts';
import { start } from './day.ts';
import { LIMIT, completed, suite, worker } from './kit.ts';

const s = suite(createTestDatabase);
const AUTO = 'settle.auto.enabled';

it('[AC-B2-04zzw#1] 接管 EXECUTING 批次时跨日，前一日快照已完成，应一次结清', async () => {
  expect.hasAssertions();
  await start(s, 'EXECUTING', 'ready');
});

it('[AC-B2-04zzw#2] 接管 EXECUTING 批次时跨日，已过 00:30，应一次结清', async () => {
  expect.hasAssertions();
  await start(s, 'EXECUTING', 'late');
});

async function waitForGate(name: string, holder: number) {
  const deadline = performance.now() + LIMIT;
  while (performance.now() < deadline) {
    const { rows } = await sql`
      select 1 from pg_stat_activity
      where datname = current_database() and application_name = ${name}
        and ${holder} = any(pg_blocking_pids(pid))
    `.execute(s.db);
    if (rows.length > 0) return;
  }
  throw new Error('第二单应在时限内等候平台锁');
}

async function stopAtMidnight(timing: 'before' | 'waiting') {
  const f = await fixture(s.db);
  await setConfig(s.db, f.appId, AUTO, true);
  await setConfig(s.db, f.appId, `credit.enabled.${PLATFORM}`, true);
  const orders = await p0Orders(f, 'midnight', 2);
  const first = nth(orders, 0);
  const second = nth(orders, 1);
  const batch = await f.batch(orders);
  f.clock.set('2032-07-24T23:59:59+08:00');

  async function setAuto(enabled: boolean) {
    await s.db
      .updateTable('config_items')
      .set({ value: enabled, version: sql<number>`version + 1` })
      .where('app_id', '=', f.appId)
      .where('key', '=', AUTO)
      .executeTakeFirstOrThrow();
  }

  async function switchOff() {
    await setAuto(false);
    f.clock.set('2032-07-25T00:01:00+08:00');
  }

  async function expectPartial() {
    expect((await f.itemOf(batch, second)).result).toBeNull();
    expect((await f.stored(batch)).status).toBe('PARTIAL');
    expect((await f.itemOf(batch, first)).result).toBe('credited');
    expect(await f.h.voucherKeys()).toEqual(p0Keys(first));
    expect(await f.h.balance(first.user('self'))).toBe(400n);
    expect(await f.h.balance(first.user('direct'))).toBe(80n);
    expect(await f.h.balance(second.user('self'))).toBe(0n);
    expect(await f.h.balance(second.user('direct'))).toBe(0n);
    expect(await f.doneEvents()).toEqual([]);
  }

  let changed = false;
  let gate: Promise<void> | undefined;
  let workerName: string;
  await s.run(
    6,
    async (db, name) => {
      workerName = name;
      const w = await worker(db, f.clock, { publish: f.h.publish });
      const deliver = () => w.execute(f.appId, batch.batchId);
      try {
        await completed(deliver());
      } finally {
        await gate;
      }
      await expectPartial();
      await setAuto(true);
      f.clock.advanceMs(11_000);
      await f.snapshotDone('2032-07-24');
      await completed(deliver());
      await expectPartial();
    },
    async () => {
      if (changed || (await f.itemOf(batch, first)).result !== 'credited') return;
      changed = true;
      if (timing === 'before') return switchOff();

      // 首单提交后应先占住平台锁，第二单开始等锁后才跨日并关闭开关。
      const locked = deferred();
      gate = s.db.transaction().execute(async (trx) => {
        await sql`set local lock_timeout = '6s'`.execute(trx);
        await lockCreditGateExclusive(trx, f.appId, PLATFORM);
        const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx);
        locked.resolve();
        await waitForGate(workerName, rows[0]!.pid);
        await switchOff();
      });
      await Promise.race([locked.promise, gate]);
    },
  );
}

it('[AC-B2-04zzw#3] 第二单取锁前跨日且关停自动结算，应停在 PARTIAL 并等待人工继续', async () => {
  expect.hasAssertions();
  await stopAtMidnight('before');
});

it('[AC-B2-04zzw#4] 第二单等锁时跨日且关停自动结算，应停在 PARTIAL 并等待人工继续', async () => {
  expect.hasAssertions();
  await stopAtMidnight('waiting');
});
