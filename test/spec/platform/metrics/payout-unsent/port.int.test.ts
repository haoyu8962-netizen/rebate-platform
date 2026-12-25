import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase } from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { beforeEach, expect, it } from 'vitest';
import * as recoveryTiming from '../../../../../apps/api/src/modules/payout/application/query-recovery.ts';
import {
  readPayoutTransferResent,
  readPayoutUnsentOver24h,
} from '../../../../../apps/api/src/modules/payout/index.ts';
import { FixedClock } from '../../../../../apps/api/src/modules/platform/index.ts';
import {
  DAY,
  HOUR,
  close,
  open,
  setup,
  type QueryFixture,
  type Seeded,
} from '../../../payout/query/kit.ts';
import {
  expectRecovered,
  finishJob,
  transferJobs,
} from '../../../payout/recovery-and-review/kit.ts';
import { readOnlyUrl } from '../kit.ts';

// A scan covers every app, and completed jobs remain visible. Give each case its own database.
let f: QueryFixture;
let clock: FixedClock;
let reader: Kysely<DB>;
beforeEach(async () => {
  const h = await open(createTestDatabase);
  reader = createDb({ connectionString: readOnlyUrl(h.database), max: 2 });
  async function cleanup() {
    await destroyDb(reader);
    await close(h);
  }
  try {
    f = await setup(h);
    // pg-boss writes created_on on the database clock. Freeze that instant for scan and scrape.
    const { rows } = await sql<{ instant: Date }>`SELECT now() AS instant`.execute(h.db);
    clock = new FixedClock(rows[0]!.instant);
  } catch (error) {
    await cleanup();
    throw error;
  }
  return cleanup;
}, 120_000);

function ago(ms: number): Date {
  return new Date(clock.now().getTime() - ms);
}

async function seed(
  age: number,
  appId = f.appId,
  executeSeq = 1,
  status: 'PAYING' | 'APPROVED' | 'PAID_API' | 'FAILED' = 'PAYING',
) {
  const userId = await f.newUser(1_000_000n, appId);
  const w = await f.seedWithdrawal({ appId, userId, executeSeq, status });
  await sql`UPDATE app.withdrawals SET executed_at = ${ago(age)}
    WHERE app_id = ${appId} AND id = ${w.id}`.execute(f.h.db);
  return w;
}

async function job(
  w: Seeded,
  created: Date,
  options: {
    queue?: string;
    name?: string;
    key?: string | null;
    seq?: number;
    appId?: string | null;
    state?: 'created' | 'failed' | 'completed' | 'active';
  } = {},
) {
  const id = randomUUID();
  const seq = options.seq ?? w.executeSeq;
  const key = options.key === undefined ? `${w.id}:${seq}` : options.key;
  const appId = options.appId === undefined ? w.appId : options.appId;
  const data = {
    name: options.name ?? 'transfer',
    payload: {
      withdrawal_id: w.id,
      execute_seq: seq,
      ...(appId === null ? {} : { app_id: appId }),
    },
  };
  await sql`INSERT INTO pgboss.job (id, name, data, singleton_key, state, created_on)
    VALUES (${id}, ${options.queue ?? 'payout'}, ${JSON.stringify(data)}::jsonb,
      ${key}, ${options.state ?? 'completed'}::pgboss.job_state, ${created})`.execute(f.h.db);
  return id;
}

function overdue() {
  return readPayoutUnsentOver24h(reader, clock).catch((e: unknown) => e);
}

function resent() {
  return readPayoutTransferResent(reader, clock).catch((e: unknown) => e);
}

async function mixedWithdrawals() {
  const edge = await seed(DAY);
  const almost = await seed(DAY - 1, 'almost');
  const live = await seed(2 * DAY);
  await job(live, ago(2 * DAY), { state: 'active' });
  const billed = await seed(2 * DAY, 'billed');
  await sql`INSERT INTO app.recon_channel
    (id, app_id, date, bill_date, out_biz_no, our_status, channel_status, result)
    VALUES (${randomUUID()}, ${billed.appId}, '2026-10-19', '2026-10-18',
      ${billed.outBizNo}, 'PAYING', 'FAIL', 'diff')`.execute(f.h.db);
  const disabled = await seed(DAY, 'disabled');
  await f.set('payout.enabled', false, disabled.appId);
  const paused = await seed(DAY, 'paused');
  await f.set('payout.enabled', true, paused.appId);
  await f.set('payout.queue_paused', true, paused.appId);
  const queried = await seed(DAY, 'query_only');
  await f.seedAttempt(queried.id, 'query', 'unknown', ago(HOUR), queried.appId);

  await f.markNeedsManual(await seed(2 * DAY, 'manual'));
  for (const status of ['APPROVED', 'PAID_API', 'FAILED'] as const) {
    await seed(2 * DAY, status, 1, status);
  }
  for (const result of ['pending', 'unknown', 'success', 'fail'] as const) {
    const sent = await seed(2 * DAY, `sent_${result}`, 2);
    await f.seedAttempt(sent.id, 'transfer', result, ago(HOUR), sent.appId);
  }
  return { included: [edge, live, billed, disabled, paused, queried], almost };
}

it('[AC-B2-09zr#4] 满 24 小时含边界，按应用计数，排除已转账尝试、人工和非 PAYING，保留在途、已上账单和开关关闭的单', async () => {
  const { almost } = await mixedWithdrawals();
  const counts = { [f.appId]: 2, billed: 1, disabled: 1, paused: 1, query_only: 1 };
  expect(await overdue()).toEqual({ over24h: counts });
  clock.advanceMs(1);
  expect(await overdue()).toEqual({ over24h: { ...counts, [almost.appId]: 1 } });
}, 60_000);

it('[AC-B2-09zr#5] 同一时钟下按应用汇总恢复扫描的逾期单（含未确认），与读口完全相符', async () => {
  const { included } = await mixedWithdrawals();
  const ids: string[] = [];
  const recovery = f.recovery({
    logger: {
      info: f.logger.info,
      warn(fields, message) {
        if (message !== 'payout_transfer_recovery_overdue') return;
        for (const key of ['withdrawal_ids', 'unconfirmed_withdrawal_ids']) {
          const values = fields[key] ?? [];
          expect(Array.isArray(values)).toBe(true);
          ids.push(...(values as string[]));
        }
      },
    },
  });
  await recovery.scan(f.h.payout, clock.now());
  expect(ids.sort()).toEqual(included.map((w) => w.id).sort());
  const apps = new Map(included.map((w) => [w.id, w.appId]));
  const counts: Record<string, number> = {};
  for (const id of ids) {
    const app = apps.get(id)!;
    counts[app] = (counts[app] ?? 0) + 1;
  }
  expect(await overdue()).toEqual({ over24h: counts });
}, 60_000);

// Read the epoch directly so a real scan's sub-millisecond precision survives pg's Date decoding.
async function scanSample(w: Seeded, id: string) {
  const { rows } = await sql<{ seconds: string }>`
    SELECT extract(epoch FROM created_on)::text AS seconds FROM pgboss.job
    WHERE name = 'payout' AND id = ${id}::uuid AND singleton_key = ${`${w.id}:${w.executeSeq}`}
  `.execute(f.h.observer);
  expect(rows).toHaveLength(1);
  return { appId: w.appId, createdAtSeconds: Number(rows[0]!.seconds) };
}

it('[AC-B2-09zr#6] 首次任务不计，同键两轮真实补投各计一次，重试不增，死信和其他任务不计', async () => {
  const w = await seed(3 * HOUR);
  await job(w, ago(3 * HOUR), { state: 'failed' });
  const recovery = f.recovery();
  await recovery.scan(f.h.payout, clock.now());
  const first = await expectRecovered(f, w);
  const jobs = { [first.id]: await scanSample(w, first.id) };
  expect(await resent()).toEqual({ jobs });

  await sql`UPDATE pgboss.job SET state = 'retry', retry_count = 1
    WHERE name = 'payout' AND id = ${first.id}::uuid`.execute(f.h.db);
  expect(await transferJobs(f, w)).toMatchObject([{ id: first.id, state: 'retry' }]);
  expect(await resent()).toEqual({ jobs });
  await finishJob(f, first, 'failed');
  await job(w, clock.now(), { queue: 'payout.dead', state: 'created' });
  await recovery.scan(f.h.payout, clock.now());
  const second = await expectRecovered(f, w);
  expect(second.id).not.toBe(first.id);
  jobs[second.id] = await scanSample(w, second.id);
  for (const name of ['release', 'review', 'query']) {
    await job(w, clock.now(), { name, key: `${w.id}:1:${name}` });
  }
  await job(w, clock.now(), { name: 'review', queue: 'payout-review' });
  expect(await resent()).toEqual({ jobs });
}, 60_000);

it('[AC-B2-09zr#7] 间隔 1 小时整算补投，差 1 毫秒不算，6 天前仍留存的行也导出', async () => {
  const w = await seed(2 * HOUR);
  const old = await seed(7 * DAY, 'old');
  await job(w, ago(HOUR + 1));
  const edge = await job(w, ago(HOUR));
  const retained = await job(old, ago(6 * DAY));
  expect(await resent()).toEqual({
    jobs: {
      [edge]: { appId: w.appId, createdAtSeconds: ago(HOUR).getTime() / 1000 },
      [retained]: { appId: old.appId, createdAtSeconds: ago(6 * DAY).getTime() / 1000 },
    },
  });
  expect(recoveryTiming).toHaveProperty('RESENT_MIN_GAP_MS', HOUR);
}, 60_000);

it('[AC-B2-09zr#8] 提交后告警中断仍可读到补投，入队后提交前中断并回滚则读不到', async () => {
  const committed = await seed(3 * HOUR);
  const failure = new Error('interrupted');
  const crashAt = (point: string) => {
    function log(_fields: Record<string, unknown>, message: string) {
      if (message === point) throw failure;
    }
    return f.recovery({ logger: { info: log, warn: log } }).scan(f.h.payout, clock.now());
  };
  await expect(crashAt('payout_transfer_recovered')).rejects.toBe(failure);
  const row = await expectRecovered(f, committed);
  const jobs = { [row.id]: await scanSample(committed, row.id) };
  expect(await resent()).toEqual({ jobs });

  const rolledBack = await seed(3 * HOUR);
  await expect(crashAt('payout_transfer_recovery_enqueued')).rejects.toBe(failure);
  expect(await transferJobs(f, rolledBack)).toEqual([]);
  expect(await resent()).toEqual({ jobs });
}, 60_000);

it('[AC-B2-09zr#14] 重执行后旧序号按 paying 的时间顺序取对应执行时刻，最新序号按 executed_at 判定', async () => {
  const w = await seed(HOUR, f.appId, 3);
  // Insert out of time order. The skipped row must not shift the second execution.
  const items = [
    [1, 'paying'],
    [5, 'paying'],
    [8, 'skipped'],
    [10, 'paying'],
  ] as const;
  for (const [hours, result] of items) {
    await sql`INSERT INTO app.payout_batch_items
      (id, app_id, batch_id, withdrawal_id, result, reason, at)
      VALUES (${randomUUID()}, ${w.appId}, ${w.batchId}, ${w.id}, ${result},
        ${result === 'skipped' ? 'synthetic' : null}, ${ago(hours * HOUR)})`.execute(f.h.db);
  }
  await job(w, ago(10 * HOUR), { seq: 1 });
  const first = await job(w, ago(7 * HOUR), { seq: 1 });
  await job(w, ago(5 * HOUR), { seq: 2 });
  const second = await job(w, ago(3 * HOUR), { seq: 2 });
  await job(w, ago(HOUR));
  expect(await resent()).toEqual({
    jobs: {
      [first]: { appId: w.appId, createdAtSeconds: ago(7 * HOUR).getTime() / 1000 },
      [second]: { appId: w.appId, createdAtSeconds: ago(3 * HOUR).getTime() / 1000 },
    },
  });
}, 60_000);

it('[AC-B2-09zr#15] 无单、键无法拆解、序号超前或缺历史均按补投算，应用取自载荷', async () => {
  const w = await seed(0, f.appId, 3);
  const now = clock.now();
  const missing = { ...w, id: randomUUID() };
  const ids = [
    await job(missing, now),
    await job(w, now, { key: null }),
    await job(w, now, { key: 'bad-key' }),
    await job(w, now, { key: 'not-a-uuid:3' }),
    await job(w, now, { key: `${w.id}:bad` }),
    await job(w, now, { seq: 4 }),
    await job(w, now, { seq: 2 }),
  ];
  const matched = await seed(3 * HOUR);
  const different = await job(matched, now, { appId: 'payload_app' });
  const createdAtSeconds = now.getTime() / 1000;
  const jobs = Object.fromEntries(ids.map((id) => [id, { appId: w.appId, createdAtSeconds }]));
  jobs[different] = { appId: 'payload_app', createdAtSeconds };
  expect(await resent()).toEqual({ jobs });
}, 60_000);

it('[AC-B2-09zr#16] 补投载荷缺少 app_id 时整次读取拒绝，不能只返回有效任务', async () => {
  const w = await seed(3 * HOUR);
  const id = await job(w, clock.now());
  const valid = await resent();
  expect(valid).toEqual({
    jobs: { [id]: { appId: w.appId, createdAtSeconds: clock.now().getTime() / 1000 } },
  });
  await job(w, clock.now(), { appId: null });
  const got = await resent();
  expect(got).toBeInstanceOf(Error);
}, 60_000);
