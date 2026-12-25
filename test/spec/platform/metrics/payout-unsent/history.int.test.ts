import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import {
  readPayoutTransferResent,
  readPayoutUnsentOver24h,
} from '../../../../../apps/api/src/modules/payout/index.ts';
import {
  HOUR,
  NOW,
  close,
  open,
  setup,
  type ProcessFixture,
  type Seeded,
} from '../../../payout/process/kit.ts';
import { age, putJob } from '../../../payout/recovery-and-review/kit.ts';

function ago(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR);
}

async function paying(f: ProcessFixture, w: Seeded, at: Date) {
  await sql`INSERT INTO app.payout_batch_items
    (id, app_id, batch_id, withdrawal_id, result, at)
    VALUES (${randomUUID()}, ${w.appId}, ${w.batchId}, ${w.id}, 'paying', ${at})`.execute(f.h.db);
}

// Keep pg-boss's actual transfer payload and key, aligning created_on to the fixture clock.
async function transfer(f: ProcessFixture, w: Seeded, at: Date) {
  const { id } = await putJob(f, w, 'transfer', 'created');
  await sql`UPDATE pgboss.job SET created_on = ${at}, state = 'completed'
    WHERE name = 'payout' AND id = ${id}::uuid`.execute(f.h.db);
  return id;
}

it('[AC-B2-09zr#19] W9 清空执行时间后按当次批次明细区分首次与补投，两处时间都缺失才保守计入', async () => {
  const h = await open(createTestDatabase);
  try {
    const f = await setup(h);
    const returned = await f.seedWithdrawal({ status: 'APPROVED', executeSeq: 2 });
    await sql`UPDATE app.withdrawals SET hold_reason = 'queue_paused', hold_at = ${ago(1)}
      WHERE id = ${returned.id}`.execute(h.db);
    await paying(f, returned, ago(5));
    await paying(f, returned, ago(10));
    await transfer(f, returned, ago(5));
    const resent = await transfer(f, returned, ago(2));

    const missing = await f.seedWithdrawal({ status: 'APPROVED', userId: await f.newUser() });
    const unknown = await transfer(f, missing, ago(1));
    expect(await readPayoutTransferResent(h.observer, f.clock)).toEqual({
      jobs: {
        [resent]: { appId: f.appId, createdAtSeconds: ago(2).getTime() / 1000 },
        [unknown]: { appId: f.appId, createdAtSeconds: ago(1).getTime() / 1000 },
      },
    });
  } finally {
    await close(h);
  }
}, 120_000);

it('[AC-B2-09zr#20] 已付和失败仍保留补投，当前序号也优先取 paying 时间，不能用单上的时间覆盖', async () => {
  const h = await open(createTestDatabase);
  try {
    const f = await setup(h);
    const paid = await f.seedWithdrawal({ status: 'PAID_API' });
    const failed = await f.seedWithdrawal({ status: 'FAILED', userId: await f.newUser() });
    // Using executed_at would miss the paid job and mark the failed job's first send as resent.
    await age(f, paid, HOUR);
    await age(f, failed, 8 * HOUR);
    const jobs: Record<string, { appId: string; createdAtSeconds: number }> = {};
    for (const w of [paid, failed]) {
      await paying(f, w, ago(5));
      await transfer(f, w, ago(5));
      const id = await transfer(f, w, ago(2));
      jobs[id] = { appId: w.appId, createdAtSeconds: ago(2).getTime() / 1000 };
      await f.seedAttempt(w.id, 'transfer', w === paid ? 'success' : 'fail', ago(1));
    }
    expect(await readPayoutTransferResent(h.observer, f.clock)).toEqual({ jobs });
  } finally {
    await close(h);
  }
}, 120_000);

it('[AC-B2-09zr#21] 同一单可同时触发两种告警，出现转账尝试只解除超时告警，旧执行的尝试也排除超时', async () => {
  const h = await open(createTestDatabase);
  try {
    const f = await setup(h);
    const w = await f.seedWithdrawal();
    await age(f, w, 24 * HOUR);
    const id = await transfer(f, w, ago(2));
    const previous = await f.seedWithdrawal({ executeSeq: 2, userId: await f.newUser() });
    await age(f, previous, 25 * HOUR);
    await f.seedAttempt(previous.id, 'transfer', 'unknown', ago(30));

    const jobs = { [id]: { appId: w.appId, createdAtSeconds: ago(2).getTime() / 1000 } };
    expect(await readPayoutUnsentOver24h(h.observer, f.clock)).toEqual({
      over24h: { [w.appId]: 1 },
    });
    expect(await readPayoutTransferResent(h.observer, f.clock)).toEqual({ jobs });
    await f.seedAttempt(w.id, 'transfer', 'pending', NOW);
    expect(await readPayoutUnsentOver24h(h.observer, f.clock)).toEqual({ over24h: {} });
    expect(await readPayoutTransferResent(h.observer, f.clock)).toEqual({ jobs });
  } finally {
    await close(h);
  }
}, 120_000);
