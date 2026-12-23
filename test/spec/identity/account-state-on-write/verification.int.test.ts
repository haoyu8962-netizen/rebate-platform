import { randomUUID } from 'node:crypto';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { accountingDate } from '@couli/domain';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, nothingMoved } from '../../payout/withdraw-no-step-up/kit.ts';
import * as labor from '../labor-agreement/kit.ts';
import * as accounts from '../payout-account/kit.ts';
import * as real from '../realname/kit.ts';
import { bounded, cooling, deletion, duringDeletion, queued, response, unstored } from './race.ts';

let database: TestDatabase;
let redis: TestRedis;
let kit: accounts.Kit;
let names: real.Kit;
let agreements: labor.Kit;
beforeAll(async () => {
  database = await createTestDatabase();
  redis = await acquireTestRedis();
  kit = await accounts.open(database, redis);
  names = await real.open(database, redis);
  agreements = await labor.open(database, redis);
}, 180_000);
afterAll(async () => {
  try {
    await Promise.all([real.close(names), labor.close(agreements), accounts.close(kit)]);
  } finally {
    try {
      await redis?.stop();
    } finally {
      await database?.drop();
    }
  }
});

for (const [n, outcome] of [
  [27, 'match'],
  [28, 'mismatch'],
] as const) {
  it(`[AC-B1-15ze#${n}] 实名核验期间注销，${outcome} 只计一次，撤回后原键按原结果应答`, async () => {
    real.reset(names);
    kit.clock.set(real.NOW);
    const f = await real.fixture(names);
    const d = await deletion(kit, f.appId, f.uid);
    const key = randomUUID();
    const submit = () => f.submit(real.BODY, key);
    const count = () =>
      names.redis.namespace('realname_attempts').get(`${f.appId}:2026-09-29:${f.uid}`);
    let applied: Awaited<ReturnType<typeof response>> | undefined;
    names.vendor.mockImplementationOnce(async () => {
      applied = await response(d.apply);
      return { outcome, provider: 'test-two-elements' };
    });
    const result = await response(submit);
    expect(applied).toMatchObject({ code: 0 });
    expect(result).toMatchObject(cooling);
    await unstored(kit.db, f.appId, key);
    expect(await f.rows()).toEqual([]);
    expect(await count()).toBe('1');
    expect(names.vendor).toHaveBeenCalledTimes(1);
    expect(await response(d.cancel)).toMatchObject({ code: 0 });
    const match = outcome === 'match';
    expect(await response(submit)).toMatchObject({ code: match ? 0 : 30406 });
    expect(await f.rows()).toMatchObject([{ status: match ? 'verified' : 'failed' }]);
    expect(await count()).toBe('1');
    expect(names.vendor).toHaveBeenCalledTimes(1);
  });
}

it('[AC-B1-15ze#29] 实名年龄不符遇冷静期，不存 30407，不计次', async () => {
  real.reset(names);
  kit.clock.set(real.NOW);
  const f = await real.fixture(names);
  const key = randomUUID();
  const body = { ...real.BODY, id_no: real.residentId('2020-01-01') };
  const resume = await duringDeletion(kit, f, key, () => f.submit(body, key));
  expect(await f.rows()).toEqual([]);
  const counter = names.redis.namespace('realname_attempts');
  expect(await counter.get(`${f.appId}:2026-09-29:${f.uid}`)).toBeNull();
  await resume(30407);
  expect(names.vendor).toHaveBeenCalledTimes(0);
});

for (const [n, verified] of [
  [30, true],
  [31, false],
] as const) {
  it(`[AC-B1-15ze#${n}] ${verified ? '已' : '未'}实名签协议遇冷静期，不落签署记录与幂等结果`, async () => {
    kit.clock.set(labor.NOW);
    const f = await labor.fixture(agreements, { verified });
    const key = randomUUID();
    const resume = await duringDeletion(kit, f, key, () => f.sign(labor.BODY, key));
    expect(await f.rows()).toEqual([]);
    await resume(verified ? 0 : 30304);
    expect(await f.rows()).toHaveLength(verified ? 1 : 0);
  });
}

// 让提现在风控检查处等到注销成功。不能占余额行，届时提现已锁住本人行，注销只能排在后面。
const duringWithdrawal: typeof duringDeletion = async (kit, f, key, send) => {
  const d = await deletion(kit, f.appId, f.uid);
  const holder = await kit.db.startTransaction().execute();
  let pending!: ReturnType<typeof send>;
  let waited = false;
  try {
    await sql`SET LOCAL lock_timeout = '5s'`.execute(holder);
    await holder
      .withSchema('app')
      .insertInto('risk_rules')
      .values({
        id: randomUUID(),
        app_id: f.appId,
        rule_id: 'SAME_DEVICE_MULTI_ACCOUNT',
        scene: 'withdrawal',
        conditions: {},
        risk_action: 'manual_review',
        status: 'enabled',
        version: 1,
        created_at: kit.clock.now(),
        updated_at: kit.clock.now(),
      })
      .execute();
    pending = send();
    waited = await queued(kit.db, pending);
    expect(await response(d.apply)).toMatchObject({ code: 0 });
  } finally {
    await holder.rollback().execute();
    await bounded(Promise.allSettled([pending]));
  }
  expect(await response(send, await pending)).toMatchObject(cooling);
  expect(waited).toBe(true);
  await unstored(kit.db, f.appId, key);
  return async (code = 0) => {
    expect(await response(d.cancel)).toMatchObject({ code: 0 });
    expect(await response(send)).toMatchObject({ code });
  };
};

for (const [n, enough] of [
  [32, true],
  [33, false],
] as const) {
  it(`[AC-B1-15ze#${n}] 余额${enough ? '充足' : '不足'}提现遇冷静期，不建单、不冻结、不存结果`, async () => {
    kit.clock.set(accounts.NOW);
    const c = await client(kit, enough ? {} : { balance: 0n });
    const key = randomUUID();
    const before = await c.state();
    const submit = () => c.post({ key });
    const arrange = enough ? duringWithdrawal : duringDeletion;
    const resume = await arrange(kit, c.f, key, submit);
    const after = await c.state();
    expect(after.withdrawals).toEqual([]);
    expect(after.vouchers).toEqual([]);
    nothingMoved(after, before);
    await resume(enough ? 0 : 30301);
    expect(await response(submit)).toMatchObject({ code: enough ? 0 : 30301 });
    const saved = await c.state();
    expect(saved.withdrawals).toHaveLength(enough ? 1 : 0);
    expect(saved.vouchers).toHaveLength(enough ? 1 : 0);
  });
}

it('[AC-B1-15ze#54] 证件已被同一应用的其他账号实名，冷静期不存结果，撤回后同键返回 30405', async () => {
  real.reset(names);
  kit.clock.set(real.NOW);
  const f = await real.fixture(names);
  const owner = await real.fixture(names, { appId: f.appId });
  await real.seedVerified(names, owner);
  const key = randomUUID();
  const resume = await duringDeletion(kit, f, key, () => f.submit(real.BODY, key));
  expect(await f.rows()).toEqual([]);
  await resume(30405);
  expect(names.vendor).toHaveBeenCalledTimes(0);
});

it('[AC-B1-15ze#55] 当日实名已满三次，冷静期不存结果，撤回后同键返回 30410 且不再计次', async () => {
  real.reset(names);
  kit.clock.set(real.NOW);
  const f = await real.fixture(names);
  for (let i = 0; i < 3; i++) {
    const key = randomUUID();
    expect(await response(() => f.submit(real.BODY, key))).toMatchObject({ code: 30406 });
  }
  const key = randomUUID();
  const resume = await duringDeletion(kit, f, key, () => f.submit(real.BODY, key));
  await resume(30410);
  expect(names.vendor).toHaveBeenCalledTimes(3);
  const counter = names.redis.namespace('realname_attempts');
  expect(await counter.get(`${f.appId}:2026-09-29:${f.uid}`)).toBe('3');
});

for (const [n, outcome, cancelHour, submitHour] of [
  [57, 'match', 47, 47],
  [57, 'mismatch', 47, 47],
  [58, 'match', 49, 49],
  [58, 'mismatch', 49, 49],
  [59, 'match', 30, 49],
] as const) {
  const reuse = submitHour === 47;
  it(`[AC-B1-15ze#${n}] 实名 ${outcome} 遇注销，第 ${cancelHour} 小时撤回，第 ${submitHour} 小时同键提交${reuse ? '沿用原结果' : '重新核验并计次'}`, async () => {
    real.reset(names);
    names.clock.set('2026-09-30T02:00:00+08:00');
    kit.clock.set(names.clock.now());
    const start = names.clock.now().getTime();
    const atHour = (hour: number) => {
      names.clock.set(new Date(start + hour * 3_600_000));
      kit.clock.set(names.clock.now());
    };
    const f = await real.fixture(names);
    const key = randomUUID();
    const submit = () => f.submit(real.BODY, key);
    const counter = names.redis.namespace('realname_attempts');
    const count = async () => {
      const day = accountingDate(names.clock.now());
      return Number((await counter.get(`${f.appId}:${day}:${f.uid}`)) ?? '0');
    };
    const d = await deletion(kit, f.appId, f.uid);
    let applied: Awaited<ReturnType<typeof response>> | undefined;
    const next = outcome === 'match' ? 'mismatch' : 'match';
    names.vendor.mockImplementationOnce(async () => {
      applied = await response(d.apply);
      // 首次提交后两小时才收到核验结果，保存期仍从提交时算。
      atHour(2);
      return { outcome, provider: 'test-two-elements' };
    });
    names.vendor.mockResolvedValue({ outcome: next, provider: 'test-two-elements' });
    expect(await response(submit)).toMatchObject(cooling);
    expect(applied).toMatchObject({ code: 0 });
    expect(names.vendor).toHaveBeenCalledTimes(1);
    expect(await count()).toBe(1);
    expect(await f.rows()).toEqual([]);
    await unstored(kit.db, f.appId, key);

    atHour(cancelHour);
    const current = await deletion(kit, f.appId, f.uid);
    expect(await response(current.cancel)).toMatchObject({ code: 0 });
    atHour(submitHour);
    expect(await count()).toBe(0);
    const match = (reuse ? outcome : next) === 'match';
    expect(await response(submit)).toMatchObject({ code: match ? 0 : 30406 });
    expect(names.vendor).toHaveBeenCalledTimes(reuse ? 1 : 2);
    expect(await count()).toBe(reuse ? 0 : 1);
    expect(await f.rows()).toMatchObject([{ status: match ? 'verified' : 'failed' }]);
  });
}
