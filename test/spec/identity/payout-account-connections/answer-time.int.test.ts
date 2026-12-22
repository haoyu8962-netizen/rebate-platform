import { randomUUID, type UUID } from 'node:crypto';
import { setTimeout as deadline } from 'node:timers/promises';
import { createDb, destroyDb, type DB } from '@couli/db';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { sql, type Kysely, type Transaction } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  ALIPAY,
  bankBody,
  close,
  config,
  deferred,
  envelope,
  fixture,
  open,
  reset,
  seedAttempt,
  state,
  type Fixture,
  type Kit,
} from '../payout-bank-card/kit.ts';

const pool = vi.hoisted(() => ({ name: '' }));

vi.mock('@couli/db', async (original) => {
  const db = await original<typeof import('@couli/db')>();
  return {
    ...db,
    createDb(options: Parameters<typeof db.createDb>[0]) {
      if (options.max !== 12 || options.connectionString === undefined) return db.createDb(options);
      return db.createDb({ ...options, max: 4, applicationName: pool.name });
    },
  };
});

let database: TestDatabase;
let redis: TestRedis;
let observer: Kysely<DB>;
let kit: Kit;

beforeAll(async () => {
  database = await createTestDatabase();
  redis = await acquireTestRedis();
  observer = createDb({ connectionString: database.urlFor('couli_app'), max: 1 });
  pool.name = `b1-13q-${randomUUID()}`;
  kit = await open(database, redis);
});

beforeEach(() => reset(kit));

afterAll(async () => {
  try {
    await close(kit);
  } finally {
    try {
      if (observer) await destroyDb(observer);
    } finally {
      try {
        await redis?.stop();
      } finally {
        await database?.drop();
      }
    }
  }
});

const WAIT_MS = 6_000;
type Pending = ReturnType<Fixture['submit']>;
type Answer = 'match' | 'mismatch';

async function within<T>(work: Promise<T>, message: string, ms = WAIT_MS): Promise<T> {
  const timer = new AbortController();
  try {
    const result = await Promise.race([
      work.then((value) => ({ kind: 'done' as const, value })),
      deadline(ms, { kind: 'timeout' as const }, { signal: timer.signal }),
    ]);
    if (result.kind === 'timeout') return expect.fail(message);
    return result.value;
  } finally {
    timer.abort();
  }
}

async function waitingSession(holder: Transaction<DB>) {
  const end = performance.now() + WAIT_MS;
  do {
    await sql`SELECT pg_stat_clear_snapshot()`.execute(holder);
    const { rows } = await sql<{ pid: number }>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = ${pool.name}
        AND wait_event_type = 'Lock' AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
    `.execute(holder);
    if (rows.length === 1) return rows[0]!.pid;
  } while (performance.now() < end);
  return expect.fail('保存连接应在等待本事务持有的行锁');
}

async function submitWithLock(
  f: Fixture,
  key: UUID,
  call: 'verify' | 'query',
  answer: Answer,
  run: (holder: Transaction<DB>, reply: () => void, pending: Pending) => Promise<void>,
) {
  const entered = deferred<void>();
  const result = deferred<Answer>();
  const respond = () => {
    entered.resolve();
    return result.promise;
  };
  if (call === 'verify') kit.verify.mockImplementationOnce(respond);
  else kit.query.mockImplementationOnce(respond);

  const reply = () => result.resolve(answer);
  const pending = f.submit(bankBody(), key);
  const settled = Promise.allSettled([pending]);
  try {
    await within(entered.promise, '绑卡请求应进入供应商调用');
    await observer.transaction().execute(async (holder) => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(holder);
      await run(holder, reply, pending);
    });
    return await within(pending, '绑卡请求应在时限内应答');
  } finally {
    reply();
    await within(settled, '绑卡请求应在释放行锁后结束');
  }
}

function lockAttempt(holder: Transaction<DB>, f: Fixture, key: string) {
  return holder
    .selectFrom('payout_account_verify_attempts')
    .select(['id', 'status', 'resolved_at'])
    .where('app_id', '=', f.appId)
    .where('user_id', '=', f.uid)
    .where('idempotency_key', '=', key)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
}

async function interruptSave(
  f: Fixture,
  key: UUID,
  answer: Answer,
  options: { recheckKey: string } | { hold: boolean },
) {
  const recheckKey = 'recheckKey' in options ? options.recheckKey : undefined;
  const call = recheckKey === undefined ? 'verify' : 'query';
  const response = await submitWithLock(f, key, call, answer, async (holder, reply, pending) => {
    await lockAttempt(holder, f, recheckKey ?? key);
    reply();
    const pid = await waitingSession(holder);
    const { rows } = await sql<{ ended: boolean }>`
      SELECT pg_terminate_backend(${pid}, 2000) AS ended
    `.execute(holder);
    if (!rows[0]?.ended) throw new Error('保存连接应在提交前断开');
    if ('hold' in options && options.hold) {
      await within(pending, '补写等锁超时后应在占位期间返回原应答', 5_000);
    }
  });
  return { status: response.statusCode, code: response.json<{ code: number }>().code };
}

function expectFailure(code: number) {
  expect(code).toEqual(expect.any(Number));
  expect(code).not.toBe(0);
  expect(code >= 30000 && code < 40000).toBe(false);
}

async function expectUnfinished(f: Fixture, key: string) {
  const results = await f.idempotency(key);
  expect(results.filter((row) => row.status === 'completed')).toEqual([]);
}

it('[AC-B1-13q#1] 一致结果从供应商答复起复用 24 小时，期满后新键应重新核验', async () => {
  const f = await fixture(kit);
  const key = randomUUID();
  // 每次检查复用期前应先换绑支付宝，让同一张卡再次需要绑定。
  await config(kit, f, 'withdraw.payout_account_change_per_month', 4);
  const hour = 3_600_000;
  const answeredAt = new Date(kit.clock.now().getTime() + 5_000);
  const first = await submitWithLock(f, key, 'verify', 'match', async (holder, reply) => {
    await holder
      .selectFrom('users')
      .select('id')
      .where('app_id', '=', f.appId)
      .where('id', '=', f.uid)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    kit.clock.set(answeredAt);
    reply();
    await waitingSession(holder);
    kit.clock.set(new Date(answeredAt.getTime() + 2 * hour));
  });
  envelope(kit, first);
  const matched = { idempotency_key: key, status: 'matched', resolved_at: answeredAt };
  expect(await f.attempts()).toMatchObject([matched]);
  expect(kit.verify).toHaveBeenCalledTimes(1);

  const expires = answeredAt.getTime() + 24 * hour;
  envelope(kit, await within(f.submit(ALIPAY), '应换绑支付宝'));
  kit.clock.set(new Date(expires - 1_000));
  envelope(kit, await within(f.submit(bankBody(), randomUUID()), '期内应复用一致结果'));
  expect(kit.verify).toHaveBeenCalledTimes(1);
  expect(await f.attempts()).toMatchObject([matched]);

  envelope(kit, await within(f.submit(ALIPAY), '应再次换绑支付宝'));
  kit.clock.set(new Date(expires + 1_000));
  const newKey = randomUUID();
  envelope(kit, await within(f.submit(bankBody(), newKey), '期满后应完成新核验'));
  expect(kit.verify).toHaveBeenCalledTimes(2);
  expect(await f.attempts()).toMatchObject([
    matched,
    { idempotency_key: newKey, status: 'matched' },
  ]);
  expect(kit.query).not.toHaveBeenCalled();
});

it.each(['match', 'mismatch'] as const)(
  '[AC-B1-13q#2] 核验答复为 %s 时，补写等锁超时应保留预占记录并返回原应答',
  async (answer) => {
    const control = await fixture(kit);
    const controlKey = randomUUID();
    const baseline = await interruptSave(control, controlKey, answer, { hold: false });
    expectFailure(baseline.code);
    expect(await control.attempts()).toMatchObject([
      { idempotency_key: controlKey, status: answer === 'match' ? 'matched' : 'mismatched' },
    ]);
    expect(kit.verify).toHaveBeenCalledTimes(1);
    kit.verify.mockClear();

    const f = await fixture(kit);
    const key = randomUUID();
    const blocked = await interruptSave(f, key, answer, { hold: true });
    expect(blocked).toEqual(baseline);
    expectFailure(blocked.code);
    // 放开后应排在已等锁的写入之后读取结果。
    const row = await observer.transaction().execute(async (trx) => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      return lockAttempt(trx, f, key);
    });
    expect(row).toMatchObject({ status: 'reserved', resolved_at: null });
    expect(await f.attempts()).toHaveLength(1);
    expect((await state(kit, f)).accounts).toEqual([]);
    await expectUnfinished(f, key);
    expect(kit.verify).toHaveBeenCalledTimes(1);
    expect(kit.query).not.toHaveBeenCalled();
  },
);

it('[AC-B1-13q#3] 别的键的复核不一致应随 30307 一起提交，中断后同键应按原请求标识再查', async () => {
  const f = await fixture(kit);
  const recheckKey = randomUUID();
  const original = await seedAttempt(kit, f, { key: recheckKey, status: 'unknown' });
  const key = randomUUID();
  const failed = await interruptSave(f, key, 'mismatch', { recheckKey });
  expectFailure(failed.code);
  const record = {
    id: original.id,
    idempotency_key: recheckKey,
    vendor_request_id: original.vendor_request_id,
  };
  expect(await f.attempts()).toMatchObject([{ ...record, status: 'unknown', resolved_at: null }]);
  await expectUnfinished(f, key);
  expect(kit.verify).not.toHaveBeenCalled();
  expect(kit.query.mock.calls).toEqual([[original.vendor_request_id]]);

  kit.query.mockResolvedValue('mismatch');
  const resubmitted = await within(f.submit(bankBody(), key), '同键再提交应完成复核');
  envelope(kit, resubmitted, 30307);
  expect(await f.attempts()).toMatchObject([
    { ...record, status: 'mismatched', resolved_at: expect.any(Date) },
  ]);
  expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
  expect(kit.verify).not.toHaveBeenCalled();
  expect(kit.query.mock.calls).toEqual([
    [original.vendor_request_id],
    [original.vendor_request_id],
  ]);
});
