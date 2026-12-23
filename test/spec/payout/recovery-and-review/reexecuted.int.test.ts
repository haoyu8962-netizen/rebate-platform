import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HOUR, NOW, at, type QueryFixture } from '../query/kit.ts';
import { age, evidence, expectRecovered, suite, transferJobs, waitOn, within } from './kit.ts';

const setup = suite(createTestDatabase);
const due = at(2 * HOUR);
let f: QueryFixture;
beforeEach(async () => {
  f = await setup();
});

afterEach(async () => {
  await sql`UPDATE app.withdrawals SET executed_at = ${due}
    WHERE app_id = ${f.appId} AND status = 'PAYING' AND executed_at < ${due}`.execute(f.h.db);
});

it('[AC-B2-06m#1] 扫描等锁期间重新执行的单应从新执行时间算满两小时再补投，同轮其余单照常补投', async () => {
  const original = await f.seedWithdrawal();
  const other = await f.seedWithdrawal({ userId: await f.newUser() });
  await age(f, original);
  await age(f, other);
  const current = { ...original, executeSeq: original.executeSeq + 1, batchId: randomUUID() };

  let done: Promise<unknown> | undefined;
  const { scanning, released } = await f.h.db
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = '8s'`.execute(trx);
      const lock = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid
        FROM app.withdrawals WHERE app_id = ${original.appId} AND id = ${original.id}
        FOR NO KEY UPDATE`.execute(trx);
      const scanning = f.recovery().scan(f.h.payout, NOW);
      done = Promise.allSettled([scanning]);
      expect(await waitOn(f, lock.rows[0]!.pid), '恢复扫描应在等待甲的提现单行锁').toBe(true);

      await sql`INSERT INTO app.payout_batches (id, app_id, kind, created_by, created_at)
        VALUES (${current.batchId}, ${current.appId}, 'manual', ${f.adminId}, ${NOW})`.execute(trx);
      await sql`UPDATE app.withdrawals SET
        hold_reason = 'channel_disabled', hold_at = ${NOW},
        execute_seq = execute_seq + 1, executed_at = ${NOW},
        executor_id = ${f.adminId}, batch_id = ${current.batchId},
        row_version = row_version + 2, updated_at = ${NOW}
        WHERE app_id = ${current.appId} AND id = ${current.id}`.execute(trx);
      const released = await evidence({ ...f, h: { ...f.h, observer: trx } }, current);
      return { scanning, released };
    })
    .finally(async () => {
      if (done) await within(done, '释放甲的行锁后扫描应结束');
    });

  await scanning;
  expect(await transferJobs(f, current)).toEqual([]);
  expect(await transferJobs(f, original)).toEqual([]);
  expect(await evidence(f, current)).toEqual(released);
  const otherJob = await expectRecovered(f, other);

  await within(f.recovery().scan(f.h.payout, at(2 * HOUR - 1)), '差一毫秒满两小时的扫描应完成');
  expect(await transferJobs(f, current)).toEqual([]);
  expect(await transferJobs(f, original)).toEqual([]);
  expect(await transferJobs(f, other)).toEqual([otherJob]);

  await within(f.recovery().scan(f.h.payout, due), '正好满两小时的扫描应完成');
  await expectRecovered(f, current);
  expect(await transferJobs(f, original)).toEqual([]);
  expect(await transferJobs(f, other)).toEqual([otherJob]);
  expect(await evidence(f, current)).toEqual(released);
});
