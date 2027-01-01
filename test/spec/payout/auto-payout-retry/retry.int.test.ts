import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { lockUsersForUpdate } from '../../../../apps/api/src/modules/identity/ports/lock-users.ts';
import type { AutoPayoutOptions } from '../../../../apps/api/src/modules/payout/application/auto-payout.ts';
import { createAutoPayoutRetry } from '../../../../apps/api/src/modules/payout/application/auto-payout-retry.ts';
import { fenced } from '../auto-payout/kit.ts';
import {
  MINUTE,
  NOW,
  SYSTEM,
  TIMEOUT,
  batches,
  close,
  expectJob,
  items,
  jobs,
  open,
  setup,
  snapshot,
  withdrawal,
  type Harness,
  type SeedWithdrawal,
} from '../execute/kit.ts';
import { manualExecute, manualHold, watermarks } from './reasons.ts';

let h: Harness;
const apps = new Set<string>();
beforeAll(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterAll(async () => {
  await close(h);
}, TIMEOUT);

// run 扫所有应用。只隔离本用例留下的 APPROVED 样本，避免下一轮从别的用例捞单。
afterEach(async () => {
  if (apps.size === 0) return;
  await h.db
    .withSchema('app')
    .updateTable('withdrawals')
    .set({ blocked_reason: 'NEGATIVE_BALANCE' })
    .where('app_id', 'in', [...apps])
    .where('status', '=', 'APPROVED')
    .execute();
  apps.clear();
});

const enabled = 'withdraw.auto_payout.enabled';
const later = new Date(NOW.getTime() + 5 * MINUTE);
const decision = {
  result: 'auto',
  failed_conditions: [],
  warn_values: {
    high_commission_order_ratio_bp: null,
    invalid_ratio_bp: null,
    withdraw_received_ratio_bp: null,
  },
  decided_at: NOW.toISOString(),
  rule_version: 7,
};
const paidRound = { scanned: 1, paying: 1, waiting: 0, manual: 0, failed: 0 };

async function fixture(limit?: number) {
  const f = await setup(h, { watermarks: false });
  apps.add(f.appId);
  await f.set(enabled, true);
  const logger = { warn: vi.fn(), info: vi.fn() };
  const hit = vi.fn<AutoPayoutOptions['blacklist']['hit']>().mockResolvedValue(false);
  const executeBatch = vi.fn(f.execute().executeBatch);
  const lockUsers = vi.fn(lockUsersForUpdate);
  const options = {
    db: h.db,
    logger,
    config: f.options.config,
    ledger: f.ledger,
    lockUsersForUpdate: lockUsers,
    blacklist: { hit },
    execute: { executeBatch },
    ...(limit === undefined ? {} : { limit }),
  };
  const autoRetry = createAutoPayoutRetry(options);

  async function seed(
    reason: string | null = 'watermark_stale',
    hold: string | null = null,
    input: SeedWithdrawal = {},
    reviewedAt = NOW,
    heldAt = NOW,
  ) {
    const id = await f.seedWithdrawal({ reviewMode: 'auto', ...input });
    const record = reason === null ? decision : { ...decision, execute_blocked: reason };
    await sql`UPDATE app.withdrawals SET auto_decision = ${JSON.stringify(record)}::jsonb,
      reviewed_at = ${reviewedAt}, hold_reason = ${hold}, hold_at = ${hold ? heldAt : null},
      execute_seq = ${hold ? 1 : 0} WHERE app_id = ${input.appId ?? f.appId} AND id = ${id}`.execute(
      h.db,
    );
    return id;
  }

  async function unchanged(id: string, now: Date) {
    const before = await snapshot(f);
    const row = await withdrawal(f, id);
    // xmin 也要相同，避免用同值 UPDATE 掩盖反复写单。
    const version = async () => {
      const result = await sql`SELECT xmin::text FROM app.withdrawals
        WHERE id = ${id}`.execute(h.db);
      return result.rows;
    };
    const original = await version();
    for (let i = 0; i < 2; i++) {
      const result = await autoRetry.run(now);
      expect(result).toMatchObject({ paying: 0, manual: 0, failed: 0 });
      expect(await withdrawal(f, id)).toEqual(row);
      expect(await version()).toEqual(original);
      expect(await snapshot(f)).toEqual(before);
    }
  }

  async function recover(id: string, seq: number, now = later) {
    const original = await withdrawal(f, id);
    expect(await autoRetry.run(now)).toEqual(paidRound);
    await autoRetry.run(now);
    const row = await withdrawal(f, id);
    expect(row).toMatchObject({
      status: 'PAYING',
      review_mode: 'auto',
      reviewer_id: null,
      reviewed_at: original.reviewed_at,
      out_biz_no: original.out_biz_no,
      executor_id: null,
      executed_at: now,
      execute_seq: seq,
    });
    expect(row.auto_decision).toEqual(decision);
    expect(await batches(f)).toEqual([{ id: row.batch_id, kind: 'auto', created_by: null }]);
    expect(await items(f)).toEqual([
      {
        batch_id: row.batch_id,
        withdrawal_id: id,
        result: 'paying',
        reason: null,
        moved_to_batch_id: null,
      },
    ]);
    const queued = await jobs(f);
    expect(queued).toHaveLength(1);
    expectJob(f, queued, id, seq);
    expect(executeBatch).toHaveBeenLastCalledWith(expect.anything(), {
      appId: f.appId,
      members: [id],
      executorId: SYSTEM,
      now,
    });
  }

  return { f, autoRetry, options, executeBatch, logger, hit, lockUsers, seed, unchanged, recover };
}

const controls = [
  ['payout_disabled', 'payout.enabled', false],
  ['queue_paused', 'payout.queue_paused', true],
  ['channel_disabled', 'payout.channel_enabled.bank_card', false],
  ['channel_disabled', 'payout.channel_paused.bank_card', true],
] as const;

it.each(controls)('[AC-B2-11i#7] %s（%s）恢复前零写入，恢复后仅一次', async (reason, key, off) => {
  for (const held of [false, true]) {
    const { f, seed, unchanged, recover, executeBatch } = await fixture();
    const id = await seed(held ? null : reason, held ? reason : null, { channel: 'bank_card' });
    await f.watermark(100_000n, NOW, 'bank_card');
    await f.set(key, off);
    await unchanged(id, NOW);
    expect(executeBatch).not.toHaveBeenCalled();
    await f.set(key, !off);
    await f.set('withdraw.auto_payout.max_amount_fen', 0);
    await recover(id, held ? 2 : 1);
    expect(executeBatch).toHaveBeenCalledTimes(1);
  }
});

it.each(watermarks)('[AC-B2-11i#8] %s 连续受阻不写，更新余额后只执行一次', async (reason) => {
  const { f, seed, unchanged, recover, executeBatch } = await fixture();
  const id = await seed(reason);
  if (reason === 'watermark_below_forecast') {
    const yesterday = new Date('2026-10-18T02:00:00Z');
    await f.seedWithdrawal({ status: 'PAID_API', net: 7_000n, createdAt: yesterday });
    await f.watermark(500n, NOW);
  }
  if (reason === 'watermark_usable_exceeded') await f.watermark(99n, NOW);
  await unchanged(id, NOW);
  expect(executeBatch).toHaveBeenCalledTimes(2);
  await f.watermark(100_000n, later);
  await recover(id, 1);
  expect(executeBatch).toHaveBeenCalledTimes(3);
});

it('[AC-B2-11i#9] 日限额按退回日，次日零点前一毫秒不执行，零点起用新序号执行', async () => {
  const { f, seed, unchanged, recover, executeBatch } = await fixture();
  const held = new Date('2026-10-20T20:00:00+08:00');
  const last = new Date('2026-10-20T23:59:59.999+08:00');
  const next = new Date('2026-10-21T00:00:00+08:00');
  const id = await seed('watermark_stale', 'daily_cap', {}, NOW, held);
  await f.watermark(100_000n, last);
  await unchanged(id, last);
  expect(executeBatch).not.toHaveBeenCalled();
  await recover(id, 2, next);
});

it('[AC-B2-11i#10] 人工、未知、混合或无原因不执行，暂停和非 APPROVED 也排除', async () => {
  const { f, seed, autoRetry, executeBatch } = await fixture();
  await f.watermark(100_000n, NOW);
  for (const reason of manualExecute) {
    await seed(reason);
    await seed(reason, 'queue_paused');
  }
  for (const hold of manualHold) {
    await seed(null, hold);
    await seed('watermark_stale', hold);
  }
  await seed(null);
  await seed('queue_paused', null, { reviewMode: 'manual' });
  await seed('queue_paused', null, { status: 'PAYING' });
  const paused = await seed();
  await sql`UPDATE app.withdrawals SET blocked_reason = 'NEGATIVE_BALANCE'
    WHERE id = ${paused}`.execute(h.db);
  const rows = () =>
    h.db
      .withSchema('app')
      .selectFrom('withdrawals')
      .selectAll()
      .where('app_id', '=', f.appId)
      .orderBy('id')
      .execute();
  const before = await rows();
  await autoRetry.run(NOW);
  expect(await rows()).toEqual(before);
  expect(executeBatch).not.toHaveBeenCalled();
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);
});

it.each(['auto_disabled', 'blacklist_hit'] as const)(
  '[AC-B2-11i#11] %s 优先于打款暂停，写入后即使恢复也不会再自动执行',
  async (reason) => {
    const { f, seed, autoRetry, hit, unchanged, executeBatch } = await fixture();
    const id = await seed('watermark_stale', 'queue_paused');
    const original = await withdrawal(f, id);
    await f.watermark(100_000n, NOW);
    await f.set('payout.queue_paused', true);
    await f.set(enabled, reason !== 'auto_disabled');
    hit.mockResolvedValue(true);
    expect(await autoRetry.run(NOW)).toEqual({ ...paidRound, paying: 0, manual: 1 });
    if (reason === 'auto_disabled') expect(hit).not.toHaveBeenCalled();
    else {
      expect(hit).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        appId: f.appId,
        userId: f.userId,
        payeeHmac: original.payee_hmac,
        payoutMethod: 'alipay',
      });
    }
    const row = await withdrawal(f, id);
    expect(row.status).toBe('APPROVED');
    expect(row.auto_decision).toEqual({ ...decision, execute_blocked: reason });
    await f.set(enabled, true);
    await f.set('payout.queue_paused', false);
    hit.mockResolvedValue(false);
    await unchanged(id, later);
    expect(executeBatch).not.toHaveBeenCalled();
    expect(await batches(f)).toEqual([]);
    expect(await jobs(f)).toEqual([]);
  },
);

it('[AC-B2-11i#12] 从开关受阻变成水位过期，再发现会员阻断转人工，解除后仍只由人处理', async () => {
  const { f, seed, autoRetry, executeBatch, unchanged } = await fixture();
  const id = await seed('payout_disabled');
  expect(await autoRetry.run(NOW)).toEqual({ ...paidRound, paying: 0, waiting: 1 });
  expect((await withdrawal(f, id)).auto_decision).toEqual({
    ...decision,
    execute_blocked: 'watermark_stale',
  });
  await f.watermark(100_000n, NOW);
  f.risk.set(f.userId, { state: 'frozen', frozen_until: null });
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, paying: 0, manual: 1 });
  expect((await withdrawal(f, id)).auto_decision).toEqual({
    ...decision,
    execute_blocked: 'member_blocked',
  });
  f.risk.clear();
  await unchanged(id, later);
  expect(executeBatch).toHaveBeenCalledTimes(2);
  expect(await jobs(f)).toEqual([]);
});

it('[AC-B2-11i#13] 已有任何结果的转账尝试均不再执行，查询记录本身不阻止执行', async () => {
  const { f, seed, autoRetry, executeBatch } = await fixture();
  await f.watermark(100_000n, NOW);
  const blocked = [];
  for (const result of ['pending', 'success', 'fail', 'unknown'] as const) {
    const id = await seed();
    await f.seedAttempt(id, 'transfer', result);
    blocked.push(await withdrawal(f, id));
  }
  const query = await seed();
  await f.seedAttempt(query, 'query', 'unknown');
  await autoRetry.run(NOW);
  await autoRetry.run(later);
  for (const row of blocked) expect(await withdrawal(f, row.id)).toEqual(row);
  expect(executeBatch).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ members: [query] }),
  );
  expect(await batches(f)).toHaveLength(1);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, query, 1);
});

it('[AC-B2-11i#14] 两轮并发扫描同一张单，只有一次 EXECUTE、一个批次和一个任务', async () => {
  const { f, seed, autoRetry, options, executeBatch } = await fixture();
  const id = await seed();
  await f.watermark(100_000n, NOW);
  const other = createAutoPayoutRetry({ ...options, db: h.observer });
  const results = await Promise.all([autoRetry.run(NOW), other.run(NOW)]);
  expect(results.map((r) => r.paying).sort()).toEqual([0, 1]);
  expect(results.map((r) => r.failed)).toEqual([0, 0]);
  expect(executeBatch).toHaveBeenCalledTimes(1);
  expect(await batches(f)).toHaveLength(1);
  expect(await items(f)).toHaveLength(1);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, id, 1);
  expect(await withdrawal(f, id)).toMatchObject({ status: 'PAYING', execute_seq: 1 });
});

it('[AC-B2-11i#41] 首个 worker 执行期间另一实例立即空返，整轮结束后可接手', async () => {
  const { f, seed, autoRetry, options, executeBatch } = await fixture();
  const first = await seed();
  const second = await seed('watermark_stale', null, { userId: await f.newUser() }, later);
  await f.watermark(100_000n, later);
  const hit = vi.fn<AutoPayoutOptions['blacklist']['hit']>().mockResolvedValue(false);
  const executeOther = vi.fn(f.execute().executeBatch);
  const other = createAutoPayoutRetry({
    ...options,
    db: h.observer,
    blacklist: { hit },
    execute: { executeBatch: executeOther },
  });

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  executeBatch.mockImplementationOnce(async (trx, input) => {
    entered.resolve();
    await release.promise;
    return f.execute().executeBatch(trx, input);
  });
  const running = autoRetry.run(later);
  await Promise.race([entered.promise, running]);
  const competing = other.run(later);
  // 即使另一实例错误地等锁，也要放行首单并等两个连接池收尾。
  const timeout = Promise.withResolvers<void>();
  const timer = setTimeout(timeout.resolve, 5_000);
  try {
    expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([[first]]);
    expect(await Promise.race([competing, timeout.promise])).toEqual({
      scanned: 0,
      paying: 0,
      waiting: 0,
      manual: 0,
      failed: 0,
    });
    expect(hit).not.toHaveBeenCalled();
    expect(executeOther).not.toHaveBeenCalled();
  } finally {
    clearTimeout(timer);
    release.resolve();
    await Promise.allSettled([running, competing]);
  }
  expect(await running).toEqual({ ...paidRound, scanned: 2, paying: 2 });
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([[first], [second]]);
  const next = await seed('watermark_stale', null, {}, later);
  expect(await other.run(later)).toEqual(paidRound);
  expect(hit).toHaveBeenCalledTimes(1);
  expect(executeOther.mock.calls.map(([, input]) => input.members)).toEqual([[next]]);
});

it('[AC-B2-11i#15] 人工批次先锁定并执行，系统扫描到旧状态也必须在锁内重读后退出', async () => {
  const { f, seed, autoRetry, executeBatch } = await fixture();
  const id = await seed();
  await f.watermark(100_000n, NOW);
  const race = await fenced(h, f.body(f.execute(), [id]), () => autoRetry.run(NOW));
  expect(race.first).toMatchObject({ kind: 'executed', paying: [id] });
  expect(race.second).toMatchObject({ paying: 0, failed: 0 });
  expect(executeBatch).not.toHaveBeenCalled();
  const row = await withdrawal(f, id);
  expect(row).toMatchObject({
    status: 'PAYING',
    review_mode: 'auto',
    execute_seq: 1,
    executor_id: f.adminId,
  });
  expect(await batches(f)).toEqual([{ id: row.batch_id, kind: 'manual', created_by: f.adminId }]);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, id, 1);
});

it('[AC-B2-11i#16] 依次锁会员、余额、单据，在同一事务内复查黑名单后执行', async () => {
  const { f, seed, options, lockUsers, executeBatch } = await fixture();
  const id = await seed();
  await f.watermark(100_000n, NOW);
  const selection = { appId: f.appId, userIds: [f.userId] };
  const free = async () => {
    const found = await sql`SELECT id FROM app.withdrawals WHERE id = ${id}
      FOR UPDATE SKIP LOCKED`.execute(h.observer);
    return found.rows.length === 1;
  };
  const observations: boolean[] = [];
  const lockBalances = vi.fn<typeof f.ledger.lockBalances>(async (trx, input) => {
    observations.push(await free());
    return f.ledger.lockBalances(trx, input);
  });
  const hit = vi.fn<AutoPayoutOptions['blacklist']['hit']>(async () => {
    observations.push(await free());
    return false;
  });
  const autoRetry = createAutoPayoutRetry({
    ...options,
    ledger: { ...f.ledger, lockBalances },
    blacklist: { hit },
  });
  expect(await autoRetry.run(NOW)).toEqual(paidRound);
  expect(observations).toEqual([true, false]);
  expect(lockUsers).toHaveBeenCalledBefore(lockBalances);
  expect(lockBalances).toHaveBeenCalledBefore(hit);
  expect(hit).toHaveBeenCalledBefore(executeBatch);
  const trx = executeBatch.mock.calls[0]![0];
  expect(trx.isTransaction).toBe(true);
  expect(lockUsers).toHaveBeenCalledWith(trx, selection);
  expect(lockBalances).toHaveBeenCalledWith(trx, selection);
  expect(hit.mock.calls[0]![0]).toBe(trx);
});

it('[AC-B2-11i#17] 跨应用按审核时间而非申请顺序取最早两单，一单执行后抛错只回滚该单', async () => {
  const { f, seed, autoRetry, executeBatch, logger } = await fixture(2);
  const other = await fixture();
  await f.watermark(100_000n, NOW);
  await other.f.watermark(100_000n, NOW);
  const earliest = new Date(NOW.getTime() - MINUTE);
  const newest = await seed('queue_paused', null, { createdAt: earliest }, later);
  const middle = await other.seed('watermark_stale', null, {}, new Date(NOW.getTime() + MINUTE));
  const first = await seed();
  const before = await withdrawal(f, first);
  executeBatch.mockImplementationOnce(async (trx, input) => {
    await f.execute().executeBatch(trx, input);
    throw new Error('synthetic rollback');
  });
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, scanned: 2, failed: 1 });
  expect(executeBatch.mock.calls.map(([, input]) => [input.appId, input.members])).toEqual([
    [f.appId, [first]],
    [other.f.appId, [middle]],
  ]);
  expect(logger.warn).toHaveBeenCalled();
  expect(await withdrawal(f, first)).toEqual(before);
  expect((await withdrawal(f, newest)).status).toBe('APPROVED');
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);
  expect((await withdrawal(other.f, middle)).status).toBe('PAYING');
  expectJob(other.f, await jobs(other.f), middle, 1);
  expect(await autoRetry.run(later)).toEqual(paidRound);
  expect((await withdrawal(f, newest)).status).toBe('PAYING');
  expect(await withdrawal(f, first)).toEqual(before);
  expect(await autoRetry.run(later)).toEqual(paidRound);
  expect((await withdrawal(f, first)).status).toBe('PAYING');
  const queued = await jobs(f);
  expect(queued).toHaveLength(2);
  expectJob(f, queued, first, 1);
  expectJob(f, queued, newest, 1);
});

it('[AC-B2-11i#18] 默认每轮上限一百张，同一审核时刻按单号排序，下一轮处理余单', async () => {
  const { f, seed, autoRetry } = await fixture();
  await f.set(enabled, false);
  const ids: string[] = [];
  for (let i = 0; i < 101; i++) ids.push(await seed());
  ids.sort();
  expect(await autoRetry.run(NOW)).toEqual({
    scanned: 100,
    manual: 100,
    paying: 0,
    waiting: 0,
    failed: 0,
  });
  expect((await withdrawal(f, ids[100]!)).auto_decision).toEqual({
    ...decision,
    execute_blocked: 'watermark_stale',
  });
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, paying: 0, manual: 1 });
  expect((await withdrawal(f, ids[100]!)).auto_decision).toEqual({
    ...decision,
    execute_blocked: 'auto_disabled',
  });
  expect(await jobs(f)).toEqual([]);
}, 60_000);

it('[AC-B2-11i#20] 取得会员锁前出现转账尝试，锁内复查必须优先于黑名单与执行', async () => {
  const { f, seed, autoRetry, lockUsers, hit, executeBatch } = await fixture();
  const id = await seed();
  const before = await withdrawal(f, id);
  await f.watermark(100_000n, NOW);
  lockUsers.mockImplementationOnce(async (trx, input) => {
    await f.seedAttempt(id, 'transfer', 'unknown');
    return lockUsersForUpdate(trx, input);
  });
  const result = await autoRetry.run(NOW);
  expect(lockUsers).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ paying: 0, failed: 0 });
  expect(hit).not.toHaveBeenCalled();
  expect(executeBatch).not.toHaveBeenCalled();
  expect(await withdrawal(f, id)).toEqual(before);
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);
});

it('[AC-B2-11i#21] W9 仍挂在原批次，恢复后改挂新自动批次，旧批次保留移出记录', async () => {
  const { f, seed, autoRetry } = await fixture();
  const id = await seed(null);
  await f.watermark(100_000n, NOW);
  const initial = await f.run(f.execute(), [id], { executorId: SYSTEM });
  expect(initial).toMatchObject({ kind: 'executed', paying: [id] });
  const old = (await withdrawal(f, id)).batch_id;
  const original = await items(f);
  await sql`UPDATE app.withdrawals SET status = 'APPROVED', hold_reason = 'channel_disabled',
    hold_at = ${NOW}, executed_at = NULL WHERE id = ${id} AND status = 'PAYING'`.execute(h.db);
  expect(await autoRetry.run(later)).toEqual(paidRound);
  const row = await withdrawal(f, id);
  expect(row).toMatchObject({ status: 'PAYING', review_mode: 'auto', execute_seq: 2 });
  expect(row.batch_id).not.toBe(old);
  const all = await batches(f);
  expect(all).toHaveLength(2);
  expect(all).toContainEqual({ id: row.batch_id, kind: 'auto', created_by: null });
  const history = await items(f);
  expect(history).toHaveLength(3);
  expect(history).toEqual(expect.arrayContaining(original));
  expect(history).toContainEqual({
    batch_id: old,
    withdrawal_id: id,
    result: 'moved_out',
    reason: null,
    moved_to_batch_id: row.batch_id,
  });
  const queued = await jobs(f);
  expect(queued).toHaveLength(2);
  expectJob(f, queued, id, 1);
  expectJob(f, queued, id, 2);
});

async function disableAutoPayout(appId: string) {
  await sql`UPDATE app.config_items SET value = 'false'::jsonb, version = version + 1
    WHERE app_id = ${appId} AND key = ${enabled}`.execute(h.observer);
}

it('[AC-B2-11i#22] 第一张执行期间关总开关，同轮第二张转人工且不建批次、不入队', async () => {
  const { f, seed, autoRetry, executeBatch, hit } = await fixture();
  const first = await seed();
  const second = await seed('watermark_stale', null, {}, later);
  await f.watermark(100_000n, later);
  executeBatch.mockImplementationOnce(async (trx, input) => {
    await disableAutoPayout(f.appId);
    return f.execute().executeBatch(trx, input);
  });
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, scanned: 2, manual: 1 });
  expect(hit).toHaveBeenCalledTimes(1);
  expect(executeBatch).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ members: [first] }),
  );
  expect((await withdrawal(f, first)).status).toBe('PAYING');
  expect(await withdrawal(f, second)).toMatchObject({
    status: 'APPROVED',
    batch_id: null,
    execute_seq: 0,
    auto_decision: { ...decision, execute_blocked: 'auto_disabled' },
  });
  expect(await batches(f)).toHaveLength(1);
  expect(await items(f)).toEqual([expect.objectContaining({ withdrawal_id: first })]);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, first, 1);
});

it('[AC-B2-11i#23] 扫描后、取会员锁前关闭总开关，锁内重读后直接转人工', async () => {
  const { f, seed, autoRetry, lockUsers, hit, executeBatch } = await fixture();
  const id = await seed();
  await f.watermark(100_000n, NOW);
  lockUsers.mockImplementationOnce(async (trx, input) => {
    await disableAutoPayout(f.appId);
    return lockUsersForUpdate(trx, input);
  });
  expect(await autoRetry.run(NOW)).toEqual({ ...paidRound, paying: 0, manual: 1 });
  expect(lockUsers).toHaveBeenCalledTimes(1);
  expect(hit).not.toHaveBeenCalled();
  expect(executeBatch).not.toHaveBeenCalled();
  expect(await withdrawal(f, id)).toMatchObject({
    status: 'APPROVED',
    auto_decision: { ...decision, execute_blocked: 'auto_disabled' },
  });
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);
});

it.each(['single_cap', 'daily_cap', 'blacklist_hit'])(
  '[AC-B2-11i#24] 扫描后变为 %s，锁内重读退回原因、时间和执行受阻原因后不再处理',
  async (reason) => {
    const { f, seed, autoRetry, lockUsers, hit, executeBatch } = await fixture();
    const yesterday = new Date('2026-10-18T02:00:00Z');
    const hold = reason === 'daily_cap' ? 'daily_cap' : 'queue_paused';
    const id = await seed('watermark_stale', hold, { createdAt: yesterday }, yesterday, yesterday);
    await f.watermark(100_000n, NOW);
    let changed: Awaited<ReturnType<typeof withdrawal>> | undefined;
    lockUsers.mockImplementationOnce(async (trx, input) => {
      if (reason === 'blacklist_hit') {
        await sql`UPDATE app.withdrawals SET auto_decision =
          jsonb_set(auto_decision, '{execute_blocked}', '"blacklist_hit"'::jsonb)
          WHERE id = ${id}`.execute(h.observer);
      } else {
        await sql`UPDATE app.withdrawals SET hold_reason = ${reason}, hold_at = ${NOW}
          WHERE id = ${id}`.execute(h.observer);
      }
      changed = await withdrawal(f, id, h.observer);
      return lockUsersForUpdate(trx, input);
    });
    expect(await autoRetry.run(NOW)).toMatchObject({ paying: 0, manual: 0, failed: 0 });
    expect(lockUsers).toHaveBeenCalledTimes(1);
    expect(hit).not.toHaveBeenCalled();
    expect(executeBatch).not.toHaveBeenCalled();
    expect(await withdrawal(f, id)).toEqual(changed);
    expect(await batches(f)).toEqual([]);
    expect(await jobs(f)).toEqual([]);
  },
);

it.each(['auto_disabled', 'blacklist_hit', 'member_blocked'])(
  '[AC-B2-11i#25] 仅因 W9 暂停退回的单新增 %s，恢复后仍留给人工',
  async (reason) => {
    const { f, seed, autoRetry, hit, executeBatch, unchanged } = await fixture();
    const id = await seed(null, 'queue_paused');
    await f.watermark(100_000n, NOW);
    await f.set(enabled, reason !== 'auto_disabled');
    hit.mockResolvedValue(reason === 'blacklist_hit');
    if (reason === 'member_blocked') {
      f.risk.set(f.userId, { state: 'frozen', frozen_until: null });
    }
    expect(await autoRetry.run(NOW)).toEqual({ ...paidRound, paying: 0, manual: 1 });
    const row = await withdrawal(f, id);
    expect(row.status).toBe('APPROVED');
    expect(row.auto_decision).toEqual({ ...decision, execute_blocked: reason });
    await f.set(enabled, true);
    hit.mockResolvedValue(false);
    f.risk.clear();
    await unchanged(id, later);
    expect(executeBatch).toHaveBeenCalledTimes(reason === 'member_blocked' ? 1 : 0);
    expect(await jobs(f)).toEqual([]);
  },
);

it.each(['alipay', 'bank_card', 'auto_disabled'] as const)(
  '[AC-B2-11i#26] 配置行缺失时按默认开关处理 %s',
  async (scenario) => {
    const { f, seed, autoRetry, executeBatch, hit } = await fixture();
    // couli_app 无 DELETE 权限。用新应用只写入对照开关，待测配置行始终不存在。
    const appId = randomUUID();
    apps.add(appId);
    const app = { ...f, appId };
    const userId = await f.newUser(100_000n, appId);
    const channel = scenario === 'bank_card' ? 'bank_card' : 'alipay';
    if (scenario === 'auto_disabled') {
      await f.set('payout.enabled', true, appId);
      await f.set('payout.queue_paused', false, appId);
      await f.set('payout.channel_enabled.alipay', true, appId);
      await f.set('payout.channel_paused.alipay', false, appId);
    } else {
      await f.set(enabled, true, appId);
    }
    await f.watermark(100_000n, NOW, channel, appId);
    const id = await seed('watermark_stale', null, { appId, userId, channel });
    const before = await withdrawal(app, id);
    if (scenario === 'alipay') {
      expect(await autoRetry.run(NOW)).toEqual(paidRound);
      expect((await withdrawal(app, id)).status).toBe('PAYING');
      expect(await batches(app)).toHaveLength(1);
      const queued = await jobs(app);
      expect(queued).toHaveLength(1);
      expectJob(app, queued, id, 1);
      return;
    }
    if (scenario === 'bank_card') {
      for (const now of [NOW, later]) {
        expect(await autoRetry.run(now)).toEqual({ ...paidRound, paying: 0, waiting: 1 });
        expect(await withdrawal(app, id)).toEqual(before);
      }
    } else {
      expect(await autoRetry.run(NOW)).toEqual({ ...paidRound, paying: 0, manual: 1 });
      expect(hit).not.toHaveBeenCalled();
      expect(await withdrawal(app, id)).toMatchObject({
        status: 'APPROVED',
        auto_decision: { ...decision, execute_blocked: 'auto_disabled' },
      });
    }
    expect(executeBatch).not.toHaveBeenCalled();
    expect(await batches(app)).toEqual([]);
    expect(await jobs(app)).toEqual([]);
  },
);

it('[AC-B2-11i#27] 第二单执行时，另一连接已能读到第一单提交的 PAYING、批次和任务', async () => {
  const { f, seed, autoRetry, executeBatch } = await fixture();
  const first = await seed();
  const second = await seed('watermark_stale', null, {}, later);
  await f.watermark(100_000n, later);
  let committed: Awaited<ReturnType<typeof snapshot>> | undefined;
  executeBatch.mockImplementation(async (trx, input) => {
    if (input.members[0] === second) committed = await snapshot(f, h.observer);
    return f.execute().executeBatch(trx, input);
  });
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, scanned: 2, paying: 2 });
  expect(committed).toMatchObject({
    withdrawals: expect.arrayContaining([
      expect.objectContaining({ id: first, status: 'PAYING' }),
      expect.objectContaining({ id: second, status: 'APPROVED' }),
    ]),
    batches: [{ kind: 'auto' }],
    items: [{ withdrawal_id: first, result: 'paying' }],
    jobs: [{ singleton_key: `${first}:1` }],
  });
});

it.each(['daily_cap', ...controls.map(([, key]) => key)])(
  '[AC-B2-11i#28] 上限一张，未跨日的日限额不占名额，开关受阻仍按审核顺序轮转（%s）',
  async (key) => {
    const { f, seed, autoRetry, executeBatch, hit } = await fixture(1);
    const other = await fixture();
    const control = controls.find(([, name]) => name === key);
    if (control) await f.set(control[1], control[2]);
    // 两单的旧原因相同，当前开关只影响轮到后的处理。
    const first = await seed('watermark_stale', control ? null : 'daily_cap', {
      channel: 'bank_card',
    });
    const readFirst = () =>
      h.db
        .withSchema('app')
        .selectFrom('withdrawals')
        .selectAll()
        .select(sql<string>`xmin::text`.as('xmin'))
        .where('id', '=', first)
        .executeTakeFirstOrThrow();
    const before = await readFirst();
    const second = await other.seed('watermark_stale', null, {}, later);
    await f.watermark(100_000n, later, 'bank_card');
    await other.f.watermark(100_000n, later);
    if (control) {
      const original = await snapshot(f);
      expect(await autoRetry.run(later)).toEqual({ ...paidRound, paying: 0, waiting: 1 });
      expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([before.payee_hmac]);
      expect(executeBatch).not.toHaveBeenCalled();
      expect(await readFirst()).toEqual(before);
      expect(await snapshot(f)).toEqual(original);
      expect((await withdrawal(other.f, second)).status).toBe('APPROVED');
      expect(await batches(other.f)).toEqual([]);
      expect(await jobs(other.f)).toEqual([]);
    }
    expect(await autoRetry.run(later)).toEqual(paidRound);
    expect(await readFirst()).toEqual(before);
    expect(await batches(f)).toEqual([]);
    expect(await jobs(f)).toEqual([]);
    expect((await withdrawal(other.f, second)).status).toBe('PAYING');
    expectJob(other.f, await jobs(other.f), second, 1);
    expect(hit).toHaveBeenCalledTimes(control ? 2 : 1);
    // 回到队首时，开关仍未恢复也要查黑名单，未跨日的日限额单仍不查。
    hit.mockResolvedValue(true);
    if (control) {
      expect(await autoRetry.run(later)).toEqual({ ...paidRound, paying: 0, manual: 1 });
      expect((await withdrawal(f, first)).auto_decision).toEqual({
        ...decision,
        execute_blocked: 'blacklist_hit',
      });
    } else {
      await autoRetry.run(later);
      expect(hit).toHaveBeenCalledTimes(1);
      expect(await readFirst()).toEqual(before);
    }
    expect(executeBatch).toHaveBeenCalledTimes(1);
  },
);

it('[AC-B2-11i#29] 首单黑名单读取异常计失败，原单不动，下一单照常执行', async () => {
  const { f, seed, autoRetry, hit, executeBatch } = await fixture();
  const first = await seed();
  const before = await withdrawal(f, first);
  const second = await seed('watermark_stale', null, { userId: await f.newUser() }, later);
  await f.watermark(100_000n, later);
  hit.mockRejectedValueOnce(new Error('synthetic blacklist failure'));
  expect(await autoRetry.run(later)).toEqual({ ...paidRound, scanned: 2, failed: 1 });
  expect(hit).toHaveBeenCalledTimes(2);
  expect(await withdrawal(f, first)).toEqual(before);
  expect(executeBatch).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({ members: [second] }),
  );
  expect((await withdrawal(f, second)).status).toBe('PAYING');
  expect(await batches(f)).toHaveLength(1);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, second, 1);
});
