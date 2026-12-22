import { randomUUID } from 'node:crypto';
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
  fixture,
  open,
  reset,
  seedAttempt,
  state,
  type Kit,
} from '../payout-bank-card/kit.ts';
import {
  cooling,
  deletion,
  duringDeletion,
  interleave,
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
    if (recheck) kit.clock.advanceMs((next === '超过30天' ? 31 * 24 : 25) * 3600_000);
    const number = next === '新卡' ? card(2) : card();
    const again = () => f.submit(bankBody(number), key);
    const saved = next !== '原卡' || outcome === 'match';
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
    expect(kit.verify).toHaveBeenCalledTimes(recheck && next === '原卡' ? 0 : 1);
    expect(kit.query).toHaveBeenCalledTimes(recheck ? 1 : 0);
    expect(await f.attempts()).toHaveLength(next === '原卡' ? 1 : 2);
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
