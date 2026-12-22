import { performance } from 'node:perf_hooks';
import { sql } from 'kysely';
import { expect } from 'vitest';
import {
  createAssetSnapshot,
  type LedgerAssetSnapshotWorkerOptions,
} from '../../../../apps/api/src/modules/ledger/index.ts';
import { assembledBy } from '../../ledger/asset-snapshot-schedule/kit.ts';
import {
  creditedOnce,
  fixture,
  nth,
  p0Orders,
  untouched,
  type Fixture,
} from '../batch-executor/kit.ts';
import { setConfig, silentRootLogger } from '../worker/kit.ts';
import { completed, LIMIT, worker, type Store, type Suite } from './kit.ts';

const DAY = '2032-07-24';
const START = '2032-07-24T23:59:59+08:00';
const NEXT = '2032-07-25T00:01:00+08:00';
type Start = 'CONFIRMED' | 'EXECUTING';
type Window = 'pending' | 'snapshot' | 'same' | 'ready' | 'late';

async function orders(db: Store, status: Start) {
  const f = await fixture(db);
  await setConfig(db, f.appId, 'settle.auto.enabled', true);
  await setConfig(db, f.appId, 'credit.enabled.taobao', true);
  const list = await p0Orders(f, 'day', 2);
  const batch = await f.batch(list, { status });
  return { f, list, batch };
}

async function writeSnapshot(f: Fixture) {
  const calls = await assembledBy('worker');
  const options = calls[0]![0] as LedgerAssetSnapshotWorkerOptions;
  const runner = createAssetSnapshot({
    clock: f.clock,
    pendingEarnings: options.pendingEarnings(f.clock),
    getAdvanceAlertFen: options.advanceAlertFen(f.db, f.clock),
    logger: silentRootLogger(),
  });
  await completed(runner.run(f.db, { appId: f.appId, nominalRunAt: f.clock.now() }));
  return f.db
    .selectFrom('asset_snapshots')
    .select('total_waiting_fen')
    .where('app_id', '=', f.appId)
    .where('snapshot_date', '=', sql<Date>`${DAY}::date`)
    .executeTakeFirst();
}

async function waiting(db: Store, name: string, pid: number) {
  const start = performance.now();
  while (performance.now() - start < LIMIT) {
    const { rows } = await sql`
      select 1 from pg_stat_activity
      where datname = current_database() and application_name = ${name}
        and ${pid} = any(pg_blocking_pids(pid))
    `.execute(db);
    if (rows.length > 0) return true;
  }
  return false;
}

export async function start(s: Suite, status: Start, mode: Window) {
  const { f, list, batch } = await orders(s.db, status);
  f.clock.set(START);
  await s.run(6, async (db, name) => {
    const w = await worker(db, f.clock, { publish: f.h.publish });
    const deliver = () => w.execute(f.appId, batch.batchId);
    let first: Promise<void> | undefined;
    try {
      await s.db.transaction().execute(async (trx) => {
        const holder = await trx
          .selectFrom('settle_batches')
          .select(sql<number>`pg_backend_pid()`.as('pid'))
          .where('batch_id', '=', batch.batchId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        first = deliver();
        void first.catch(() => undefined);
        expect(await waiting(s.db, name, holder.pid), '执行者应在等待该批次行锁').toBe(true);
        if (mode !== 'same') f.clock.set(NEXT);
        if (mode === 'ready') expect((await writeSnapshot(f))?.total_waiting_fen).toBe(960n);
        if (mode === 'late') f.clock.set('2032-07-25T00:30:01+08:00');
      });
      await completed(first!);
    } finally {
      if (first) await Promise.allSettled([first]);
    }

    if (mode === 'snapshot') {
      // 两单，每单本人 400 分、直推 80 分。
      expect((await writeSnapshot(f))?.total_waiting_fen).toBe(960n);
      return;
    }
    if (mode === 'pending') {
      expect((await f.stored(batch)).status).toBe('EXECUTING');
      for (const o of list) {
        await untouched(f, o);
        expect(await f.h.balance(o.user('direct'))).toBe(0n);
        expect(await f.itemOf(batch, o)).toMatchObject({
          result: null,
          amount_fen: null,
          skip_reason: null,
        });
      }
      expect(await f.h.voucherKeys()).toEqual([]);
      expect(await f.doneEvents()).toEqual([]);
      const stopped = await f.snapshot();
      await completed(deliver());
      expect(await f.snapshot()).toEqual(stopped);
      expect((await writeSnapshot(f))?.total_waiting_fen).toBe(960n);
      await completed(deliver());
    }

    expect((await f.stored(batch)).status).toBe('DONE');
    for (const o of list) {
      await creditedOnce(f, o);
      expect((await f.itemOf(batch, o)).result).toBe('credited');
    }
    expect(await f.doneEvents()).toHaveLength(1);
    const done = await f.snapshot();
    await completed(deliver());
    expect(await f.snapshot()).toEqual(done);
  });
}

export async function switchOff(s: Suite, key: string) {
  const { f, list, batch } = await orders(s.db, 'CONFIRMED');
  const first = nth(list, 0);
  const second = nth(list, 1);
  let changed = false;
  await s.run(
    6,
    async (db) => {
      const w = await worker(db, f.clock, { publish: f.h.publish });
      await completed(w.execute(f.appId, batch.batchId));
    },
    async () => {
      if (changed || (await f.rebateOf(first)) !== 'CREDITED') return;
      await s.db
        .updateTable('config_items')
        .set({ value: false, version: sql<number>`version + 1` })
        .where('app_id', '=', f.appId)
        .where('key', '=', key)
        .executeTakeFirstOrThrow();
      f.clock.advanceMs(11_000);
      changed = true;
    },
  );
  expect((await f.stored(batch)).status).toBe('PARTIAL');
  await creditedOnce(f, first);
  await untouched(f, second);
  expect((await f.itemOf(batch, first)).result).toBe('credited');
  expect((await f.itemOf(batch, second)).result).toBeNull();
}
