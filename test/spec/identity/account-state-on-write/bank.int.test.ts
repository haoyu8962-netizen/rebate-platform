import { randomInt, randomUUID } from 'node:crypto';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  ALIPAY,
  BANK_CONTEXT,
  account,
  bankBody,
  card,
  close,
  deferred,
  fixture,
  open,
  reset,
  seedAttempt,
  state,
  type Kit,
} from '../payout-bank-card/kit.ts';
import {
  bounded,
  cooling,
  deletion,
  duringDeletion,
  interleave,
  ordered,
  queued,
  response,
  unstored,
  userLock,
} from './race.ts';

let db: TestDatabase;
let redis: TestRedis;
let kit: Kit;
beforeAll(async () => {
  db = await createTestDatabase();
  redis = await acquireTestRedis();
  kit = await open(db, redis);
}, 180_000);
beforeEach(() => reset(kit));
afterAll(async () => {
  try {
    await close(kit);
  } finally {
    try {
      await redis?.stop();
    } finally {
      await db?.drop();
    }
  }
});

for (const [n, method, change] of [
  [16, '支付宝', false],
  [17, '支付宝', true],
  [18, '银行卡', false],
  [19, '银行卡', true],
] as const) {
  it(`[AC-B1-15ze#${n}] ${method}${change ? '换绑' : '首绑'}前进入冷静期，不写账号、不预占，撤回后原键可办`, async () => {
    const f = await fixture(kit);
    if (change) {
      if (method === '银行卡') await account(kit, f, card(8), { method: 'bank_card' });
      else await account(kit, f);
    }
    const before = await state(kit, f);
    const key = randomUUID();
    const body = method === '支付宝' ? ALIPAY : bankBody();
    const token = await f.stepUp('payout_account_change', body);
    const resume = await duringDeletion(kit, f, key, () => f.submit(body, key, token));
    expect(await state(kit, f)).toEqual(before);
    expect(await f.attempts()).toEqual([]);
    expect(kit.verify).toHaveBeenCalledTimes(0);
    expect(kit.query).toHaveBeenCalledTimes(0);
    await resume();
    const after = await state(kit, f);
    expect(after.accounts.filter((r) => r.is_current)).toMatchObject([
      { payout_method: body.payout_method },
    ]);
    expect(after.changes).toHaveLength(change ? 1 : 0);
    expect(kit.verify).toHaveBeenCalledTimes(method === '银行卡' ? 1 : 0);
  });
}

it('[AC-B1-15ze#20] 收款户名不符遇冷静期，不存 30307，撤回后同键返回 30307', async () => {
  const f = await fixture(kit);
  const key = randomUUID();
  const body = { ...ALIPAY, payee_name: '测试乙' };
  const token = await f.stepUp('payout_account_change', body);
  const resume = await duringDeletion(kit, f, key, () => f.submit(body, key, token));
  expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
  await resume(30307);
  expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
});

for (const [n, check, outcome, next] of [
  [21, '核验', 'match', '原卡'],
  [22, '核验', 'mismatch', '原卡'],
  [23, '跨键复核', 'match', '原卡'],
  [24, '跨键复核', 'mismatch', '原卡'],
  [25, '跨键复核', 'mismatch', '新卡'],
  [26, '跨键复核', 'match', '超过30天'],
  [50, '跨键复核', 'match', '满29天'],
  [51, '跨键复核', 'mismatch', '超过30天'],
] as const) {
  it(`[AC-B1-15ze#${n}] 银行卡${check}期间进入冷静期，保留 ${outcome} 与一次占额，撤回后同键提交${next}`, async () => {
    const f = await fixture(kit);
    const d = await deletion(kit, f.appId, f.uid);
    const key = randomUUID();
    const recheck = check === '跨键复核';
    const origin = recheck ? randomUUID() : key;
    let applied: Awaited<ReturnType<typeof response>> | undefined;
    const answer = async (): Promise<'match' | 'mismatch'> => {
      applied = await response(d.apply);
      return outcome;
    };
    if (recheck) {
      await seedAttempt(kit, f, { key: origin, status: 'unknown' });
      kit.query.mockImplementationOnce(answer);
    } else {
      kit.verify.mockImplementationOnce(answer);
    }
    const token = await f.stepUp();
    const send = () => f.submit(bankBody(), key, token);
    const result = await response(send);
    expect(applied).toMatchObject({ code: 0 });
    expect(result).toMatchObject(cooling);
    await unstored(kit.db, f.appId, key);
    expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
    expect(await f.attempts()).toMatchObject([
      {
        idempotency_key: origin,
        status: outcome === 'match' ? 'matched' : 'mismatched',
        resolved_at: expect.any(Date),
      },
    ]);
    const occupied = await kit.db
      .selectFrom('payout_account_verify_attempts')
      .select('id')
      .where('app_id', '=', f.appId)
      .where('user_id', '=', f.uid)
      .where(sql<string>`verify_date::text`, '=', '2026-10-18')
      .where('status', '!=', 'released')
      .execute();
    expect(occupied).toHaveLength(1);
    expect(kit.verify).toHaveBeenCalledTimes(recheck ? 0 : 1);
    expect(kit.query).toHaveBeenCalledTimes(recheck ? 1 : 0);

    expect(await response(d.cancel)).toMatchObject({ code: 0 });
    const hours = next === '超过30天' ? 31 * 24 : next === '满29天' ? 29 * 24 : 25;
    if (recheck) kit.clock.advanceMs(hours * 3600_000);
    const number = next === '新卡' ? card(2) : card();
    const again = () => f.submit(bankBody(number), key);
    const reuse = next === '原卡' || next === '满29天';
    const saved = !reuse || outcome === 'match';
    expect(await response(recheck ? again : send)).toMatchObject({ code: saved ? 0 : 30307 });
    expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
    const after = await state(kit, f);
    expect(after.accounts).toHaveLength(saved ? 1 : 0);
    if (saved) {
      expect(after.accounts[0]).toMatchObject({
        is_current: true,
        bank_card_hmac: kit.crypto.blindIndex(number, BANK_CONTEXT),
      });
    }
    expect(kit.verify).toHaveBeenCalledTimes(recheck && reuse ? 0 : 1);
    expect(kit.query).toHaveBeenCalledTimes(recheck ? 1 : 0);
    expect(await f.attempts()).toHaveLength(reuse ? 1 : 2);
  });
}

it('[AC-B1-15ze#47] 跨键复用一致结果后、保存前注销，撤回后超过普通复用期仍可保存', async () => {
  const f = await fixture(kit);
  const d = await deletion(kit, f.appId, f.uid);
  const key = randomUUID();
  const original = await seedAttempt(kit, f, { status: 'matched' });
  const send = () => f.submit(bankBody(), key);
  // 先让查复用记录的短事务排队，注销排第二，保存事务最后取得用户锁。
  const [result, applied] = await interleave(kit.db, userLock(f.appId, f.uid), send, d.apply);
  expect(await response(d.apply, applied)).toMatchObject({ code: 0 });
  expect(await response(send, result)).toMatchObject(cooling);
  await unstored(kit.db, f.appId, key);
  expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
  expect(await response(d.cancel)).toMatchObject({ code: 0 });
  kit.clock.advanceMs(25 * 3600_000);
  expect(await response(send)).toMatchObject({ code: 0 });
  expect((await state(kit, f)).accounts).toHaveLength(1);
  expect(await f.attempts()).toMatchObject([{ id: original.id, status: 'matched' }]);
  expect(kit.verify).toHaveBeenCalledTimes(0);
  expect(kit.query).toHaveBeenCalledTimes(0);
});

async function waitingForAttempt(holder: number): Promise<number> {
  const deadline = performance.now() + 6000;
  for (;;) {
    const { rows } = await sql<{ pid: number }>`SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND ${holder}::int = ANY(pg_blocking_pids(pid))`.execute(kit.db);
    if (rows[0]) return rows[0].pid;
    if (performance.now() >= deadline) expect.fail('应在 6 秒内等到保存请求');
  }
}

for (const [n, outcome] of [
  [48, 'match'],
  [49, 'mismatch'],
] as const) {
  it(`[AC-B1-15ze#${n}] 保存事务断开又遇注销，保留 ${outcome} 与一次占额，两次撤回后同键沿用结果`, async () => {
    const f = await fixture(kit);
    const d1 = await deletion(kit, f.appId, f.uid);
    const d2 = await deletion(kit, f.appId, f.uid);
    const key = randomUUID();
    const token = await f.stepUp();
    const send = () => f.submit(bankBody(), key, token);
    const entered = deferred<void>();
    const answer = deferred<typeof outcome>();
    kit.verify.mockImplementationOnce(() => {
      entered.resolve();
      return answer.promise;
    });
    const initial = send();
    let applied!: ReturnType<typeof d1.apply>;
    try {
      await bounded(entered.promise);
      await kit.db.transaction().execute(async (trx) => {
        await sql`SET LOCAL lock_timeout = '6s'`.execute(trx);
        const holder = await trx
          .selectFrom('payout_account_verify_attempts')
          .select(sql<number>`pg_backend_pid()`.as('pid'))
          .where('app_id', '=', f.appId)
          .where('user_id', '=', f.uid)
          .where('idempotency_key', '=', key)
          .forUpdate()
          .executeTakeFirst();
        expect(holder).toBeDefined();
        answer.resolve(outcome);
        const pid = await waitingForAttempt(holder!.pid);
        applied = d1.apply();
        await queued(kit.db, applied, 2);
        await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE datname = current_database() AND pid = ${pid}
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`.execute(trx);
      });
    } finally {
      answer.resolve(outcome);
      await bounded(Promise.allSettled([initial, applied]));
    }
    expect(await response(d1.apply, await applied)).toMatchObject({ code: 0 });
    const { code } = (await initial).json<{ code: number }>();
    expect(code).not.toBe(0);
    expect(code < 30000 || code >= 40000).toBe(true);
    const match = outcome === 'match';
    const attempts = await kit.db
      .selectFrom('payout_account_verify_attempts')
      .select(['idempotency_key', 'status', 'resolved_at'])
      .select(sql<string>`verify_date::text`.as('day'))
      .where('app_id', '=', f.appId)
      .where('user_id', '=', f.uid)
      .execute();
    expect(attempts).toMatchObject([
      {
        idempotency_key: key,
        status: match ? 'matched' : 'mismatched',
        resolved_at: expect.any(Date),
        day: '2026-10-18',
      },
    ]);
    await unstored(kit.db, f.appId, key);
    expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
    expect(await response(send)).toMatchObject(cooling);
    await unstored(kit.db, f.appId, key);

    expect(await response(d1.cancel)).toMatchObject({ code: 0 });
    kit.clock.advanceMs(1000);
    expect(await ordered(kit.db, f.uid, f.appId, d2.apply, send)).toMatchObject(cooling);
    await unstored(kit.db, f.appId, key);
    expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
    expect(await response(d2.cancel)).toMatchObject({ code: 0 });
    expect(await response(send)).toMatchObject({ code: match ? 0 : 30307 });
    expect((await state(kit, f)).accounts).toHaveLength(match ? 1 : 0);
    expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
    expect(await f.attempts()).toHaveLength(1);
    expect(kit.verify).toHaveBeenCalledTimes(1);
    expect(kit.query).toHaveBeenCalledTimes(0);
  });
}

it('[AC-B1-15ze#52] 跨键复核不一致遇注销，撤回后第三个键重新核验，原请求键沿用复核结果', async () => {
  const f = await fixture(kit);
  const d = await deletion(kit, f.appId, f.uid);
  const origin = await seedAttempt(kit, f, { status: 'unknown' });
  const key = randomUUID();
  const third = randomUUID();
  const send = () => f.submit(bankBody(), key);
  let applied: Awaited<ReturnType<typeof response>> | undefined;
  kit.query.mockImplementationOnce(async (): Promise<'mismatch'> => {
    applied = await response(d.apply);
    return 'mismatch';
  });
  kit.verify.mockResolvedValue('mismatch');
  const result = await response(send);
  expect(applied).toMatchObject({ code: 0 });
  expect(result).toMatchObject(cooling);
  await unstored(kit.db, f.appId, key);
  expect(await f.attempts()).toMatchObject([{ id: origin.id, status: 'mismatched' }]);
  expect(kit.verify).toHaveBeenCalledTimes(0);
  expect(kit.query).toHaveBeenCalledTimes(1);
  expect(await response(d.cancel)).toMatchObject({ code: 0 });
  expect(await response(() => f.submit(bankBody(), third))).toMatchObject({ code: 30307 });
  expect(kit.verify).toHaveBeenCalledTimes(1);
  expect(kit.query).toHaveBeenCalledTimes(1);
  expect(await f.attempts()).toHaveLength(2);
  expect(await response(send)).toMatchObject({ code: 30307 });
  expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
  expect(kit.verify).toHaveBeenCalledTimes(1);
  expect(kit.query).toHaveBeenCalledTimes(1);
  expect(await f.attempts()).toHaveLength(2);
});

it('[AC-B1-15ze#53] 银行卡户名不符遇冷静期，不预占、不核验，撤回后同键返回 30307', async () => {
  const f = await fixture(kit);
  const key = randomUUID();
  const body = bankBody(card(), { payee_name: '测试乙' });
  const token = await f.stepUp('payout_account_change', body);
  const resume = await duringDeletion(kit, f, key, () => f.submit(body, key, token));
  expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
  expect(await f.attempts()).toEqual([]);
  await resume(30307);
  expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
  expect(await f.attempts()).toEqual([]);
  expect(kit.verify).toHaveBeenCalledTimes(0);
  expect(kit.query).toHaveBeenCalledTimes(0);
});

for (const [n, outcome, day] of [
  [60, 'mismatch', 45],
  [61, 'match', 45],
  [62, 'mismatch', 51],
] as const) {
  const reuse = day === 45;
  it(`[AC-B1-15ze#${n}] 银行卡跨键复核 ${outcome}，同键再次复用遇注销，距第二次 10007 已过 ${day - 20} 天时${reuse ? '沿用原记录' : '重新核验'}`, async () => {
    const f = await fixture(kit);
    const key = randomUUID();
    const body = bankBody(card(randomInt(1, 1_000_000_000)));
    const send = () => f.submit(body, key);
    const origin = await seedAttempt(kit, f, { status: 'unknown', cardNo: body.card_no });
    const original = {
      id: origin.id,
      idempotency_key: origin.idempotency_key,
      verify_date: origin.verify_date,
      status: outcome === 'match' ? 'matched' : 'mismatched',
    };
    const unchanged = async () => {
      await unstored(kit.db, f.appId, key);
      expect(await state(kit, f)).toEqual({ accounts: [], changes: [] });
      expect(await f.attempts()).toMatchObject([original]);
      expect(kit.query).toHaveBeenCalledTimes(1);
      expect(kit.verify).toHaveBeenCalledTimes(0);
    };
    const first = await deletion(kit, f.appId, f.uid);
    let applied: Awaited<ReturnType<typeof response>> | undefined;
    kit.query.mockImplementationOnce(async () => {
      applied = await response(first.apply);
      return outcome;
    });
    expect(await response(send)).toMatchObject(cooling);
    expect(applied).toMatchObject({ code: 0 });
    await unchanged();
    expect(await response(first.cancel)).toMatchObject({ code: 0 });

    // 第 20 天先复用原记录，注销在保存账号或幂等结果之前生效。
    const dayMs = 86_400_000;
    kit.clock.advanceMs(20 * dayMs);
    const second = await deletion(kit, f.appId, f.uid);
    const [result, appliedAgain] = await interleave(
      kit.db,
      userLock(f.appId, f.uid),
      send,
      second.apply,
    );
    expect(await response(second.apply, appliedAgain)).toMatchObject({ code: 0 });
    expect(await response(send, result)).toMatchObject(cooling);
    await unchanged();

    // 第 22 天撤回，30 天仍从第 20 天的 10007 起算。
    kit.clock.advanceMs(2 * dayMs);
    const current = await deletion(kit, f.appId, f.uid);
    expect(await response(current.cancel)).toMatchObject({ code: 0 });
    kit.clock.advanceMs((day - 22) * dayMs);
    const saved = !reuse || outcome === 'match';
    expect(await response(send)).toMatchObject({ code: saved ? 0 : 30307 });
    expect(kit.verify).toHaveBeenCalledTimes(reuse ? 0 : 1);
    expect(kit.query).toHaveBeenCalledTimes(1);
    expect(await f.attempts()).toMatchObject(
      reuse ? [original] : [original, { idempotency_key: key, status: 'matched' }],
    );
    expect(await f.idempotency(key)).toMatchObject([{ status: 'completed' }]);
    const { accounts } = await state(kit, f);
    expect(accounts).toHaveLength(saved ? 1 : 0);
    if (saved) {
      expect(accounts[0]).toMatchObject({
        is_current: true,
        bank_card_hmac: kit.crypto.blindIndex(body.card_no, BANK_CONTEXT),
      });
    }
  });
}
