import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect } from 'vitest';
import type { ReceivedJob } from '../../../../apps/api/src/modules/platform/queue/index.ts';
import {
  HOUR,
  NOW,
  TIMEOUT,
  attempts,
  balanceOf,
  close,
  gate,
  open,
  settle,
  withdrawal,
  type Harness,
  type ProcessFixture,
  type Seeded,
} from '../process/kit.ts';
import { setup } from '../query/kit.ts';

export function suite() {
  let h: Harness;
  beforeAll(async () => {
    h = await open(createTestDatabase);
  }, 120_000);
  afterAll(async () => {
    await close(h);
  }, TIMEOUT);
  return () => setup(h);
}

export async function within<T>(run: Promise<T>, message: string): Promise<T> {
  const expiry = new AbortController();
  const deadline = Symbol('deadline');
  try {
    const result = await Promise.race([
      run,
      delay(6500, deadline, { signal: expiry.signal, ref: false }),
    ]);
    expect(result, message).not.toBe(deadline);
    return result as T;
  } finally {
    expiry.abort();
  }
}

export function jobOf(
  f: ProcessFixture,
  w: Seeded,
  name: 'transfer' | 'review' | 'release',
): ReceivedJob {
  return { ...f.jobOf(w), queue: name === 'review' ? 'payout-review' : 'payout', name };
}

export async function age(f: ProcessFixture, w: Seeded, elapsed = 2 * HOUR) {
  const executedAt = new Date(NOW.getTime() - elapsed);
  await sql`UPDATE app.withdrawals SET executed_at = ${executedAt}
    WHERE app_id = ${w.appId} AND id = ${w.id}`.execute(f.h.db);
}

export async function money(f: ProcessFixture, w: Seeded) {
  return balanceOf({ ...f, appId: w.appId }, w.userId);
}

export async function evidence(f: ProcessFixture, w: Seeded) {
  const [row, balance, records] = await Promise.all([
    withdrawal(f, w.id),
    money(f, w),
    attempts(f, w.id),
  ]);
  return { row, balance, transfers: records.filter((record) => record.kind === 'transfer') };
}

interface QueueRow {
  id: string;
  queue: string;
  state: string;
  singleton_key: string;
  data: { name: string; payload: ReceivedJob['payload'] };
}

export async function transferJobs(f: ProcessFixture, w: Seeded): Promise<QueueRow[]> {
  const found = await sql<QueueRow>`SELECT id::text, name AS queue, state::text, singleton_key, data
    FROM pgboss.job
    WHERE name = 'payout' AND data->>'name' = 'transfer'
      AND data->'payload'->>'app_id' = ${w.appId}
      AND data->'payload'->>'withdrawal_id' = ${w.id}
      AND data->'payload'->>'execute_seq' = ${String(w.executeSeq)}
      AND state IN ('created', 'retry', 'active')`.execute(f.h.observer);
  return found.rows;
}

export async function expectRecovered(f: ProcessFixture, w: Seeded) {
  const rows = await transferJobs(f, w);
  expect(rows).toEqual([
    expect.objectContaining({
      state: 'created',
      singleton_key: `${w.id}:${w.executeSeq}`,
      data: { name: 'transfer', payload: f.jobOf(w).payload },
    }),
  ]);
  return rows[0]!;
}

export async function finishJob(
  f: ProcessFixture,
  row: Pick<QueueRow, 'id' | 'queue'>,
  state: 'completed' | 'failed',
) {
  await sql`UPDATE pgboss.job SET state = ${state}::pgboss.job_state, completed_on = now()
    WHERE name = ${row.queue} AND id = ${row.id}::uuid`.execute(f.h.observer);
}

export async function putJob(
  f: ProcessFixture,
  w: Seeded,
  name: 'transfer' | 'review' | 'release',
  state: 'created' | 'retry' | 'active' | 'failed',
  seq = w.executeSeq,
) {
  const job = jobOf(f, w, name);
  const key = name === 'transfer' ? `${w.id}:${seq}` : `${w.id}:${seq}:${name}`;
  const id = await f.send(
    job.queue,
    name,
    { ...job.payload, execute_seq: seq },
    {
      trx: null,
      singletonKey: key,
    },
  );
  expect(id).not.toBeNull();
  await sql`UPDATE pgboss.job SET state = ${state}::pgboss.job_state
    WHERE name = ${job.queue} AND id = ${id}::uuid`.execute(f.h.observer);
  return { id: id!, queue: job.queue };
}

export async function holdRow(f: ProcessFixture, w: Seeded, table: 'users' | 'withdrawals') {
  const ready = gate();
  const release = gate();
  let pid = 0;
  const done = settle(
    f.h.observer.transaction().execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = '8s'`.execute(trx);
      const id = table === 'users' ? w.userId : w.id;
      await sql`SELECT id FROM app.${sql.id(table)} WHERE id = ${id}
        AND app_id = ${w.appId} FOR NO KEY UPDATE`.execute(trx);
      const backend = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      pid = backend.rows[0]!.pid;
      ready.open();
      await release.wait();
    }),
  );
  try {
    await within(Promise.race([ready.wait(), done]), '应取得行锁');
    expect(pid).toBeGreaterThan(0);
  } catch (error) {
    release.open();
    await done;
    throw error;
  }
  return {
    pid,
    async release() {
      release.open();
      expect(await done).toEqual({ ok: true });
    },
  };
}

export async function waitOn(f: ProcessFixture, pid: number, count = 1) {
  const expiry = new AbortController();
  const stop = setTimeout(() => expiry.abort(), 6500);
  try {
    while (!expiry.signal.aborted) {
      const blocked = await sql<{ waiting: boolean }>`WITH RECURSIVE waiters(pid) AS (
        SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND ${pid}::integer = ANY(pg_blocking_pids(pg_stat_activity.pid))
        UNION
        SELECT activity.pid FROM pg_stat_activity activity JOIN waiters
          ON waiters.pid = ANY(pg_blocking_pids(activity.pid))
        WHERE activity.datname = current_database()
      ) SELECT count(*) >= ${count} AS waiting FROM waiters`.execute(f.h.observer);
      if (blocked.rows[0]?.waiting === true) return true;
      await delay(10);
    }
    return false;
  } finally {
    clearTimeout(stop);
  }
}

export function freshApp() {
  return `recovery_${randomUUID()}`;
}
