import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lockUsersForUpdate } from '../../../../../apps/api/src/modules/identity/ports/lock-users.ts';
import type { AutoPayoutOptions } from '../../../../../apps/api/src/modules/payout/application/auto-payout.ts';
import { createAutoPayoutRetry } from '../../../../../apps/api/src/modules/payout/application/auto-payout-retry.ts';
import {
  MINUTE,
  NOW,
  TIMEOUT,
  batches,
  close,
  expectJob,
  expectUntouched,
  jobs,
  open,
  setup,
  withdrawal,
  type Harness,
} from '../../execute/kit.ts';

let h: Harness;
beforeEach(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterEach(async () => {
  await close(h);
}, TIMEOUT);

async function fixture(limit = 3) {
  const f = await setup(h, { watermarks: false });
  await f.set('withdraw.auto_payout.enabled', true);
  await f.watermark(500n, NOW);
  const hit = vi.fn<AutoPayoutOptions['blacklist']['hit']>().mockResolvedValue(false);
  const executeBatch = vi.fn(f.execute().executeBatch);
  const service = createAutoPayoutRetry({
    db: h.db,
    logger: f.options.logger,
    config: f.options.config,
    ledger: f.ledger,
    lockUsersForUpdate,
    blacklist: { hit },
    execute: { executeBatch },
    limit,
  });

  // seedWithdrawal 用 createdAt 填入 reviewed_at，逐单错开审核时间。
  async function seed(minutesAgo: number, net: bigint) {
    const createdAt = new Date(NOW.getTime() - minutesAgo * MINUTE);
    const id = await f.seedWithdrawal({ net, reviewMode: 'auto', createdAt });
    const decision = {
      result: 'auto',
      failed_conditions: [],
      warn_values: {},
      rule_version: 1,
      decided_at: createdAt.toISOString(),
      execute_blocked: 'queue_paused',
    };
    await sql`UPDATE app.withdrawals SET auto_decision = ${JSON.stringify(decision)}::jsonb
      WHERE app_id = ${f.appId} AND id = ${id}`.execute(h.db);
    return id;
  }

  async function expectOverLimit(id: string) {
    expect(await withdrawal(f, id)).toMatchObject({
      status: 'APPROVED',
      batch_id: null,
      auto_decision: { execute_blocked: 'watermark_usable_exceeded' },
    });
  }

  async function expectTurn(id: string) {
    const row = await withdrawal(f, id);
    hit.mockClear();
    expect(await service.run(NOW)).toEqual({
      scanned: 1,
      paying: 0,
      waiting: 1,
      manual: 0,
      failed: 0,
    });
    expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([row.payee_hmac]);
  }

  // 模拟两轮之间人工已驳回，保留原审核时间和单号。
  async function reject(id: string) {
    const result = await h.db
      .withSchema('app')
      .updateTable('withdrawals')
      .set({ status: 'REJECTED', reject_reason_code: 'OTHER' })
      .where('app_id', '=', f.appId)
      .where('id', '=', id)
      .where('status', '=', 'APPROVED')
      .executeTakeFirstOrThrow();
    expect(result.numUpdatedRows).toBe(1n);
  }

  return { f, service, seed, hit, executeBatch, expectOverLimit, expectTurn, reject };
}

it('[AC-B2-11i#34] 600 分被拒后，先审核的 500 分用足水位，后审核的 300 分不能抢先', async () => {
  const { f, service, seed } = await fixture();
  const first = await seed(3, 600n);
  const earlier = await seed(2, 500n);
  const later = await seed(1, 300n);

  await service.run(NOW);

  expect(await withdrawal(f, first)).toMatchObject({
    status: 'APPROVED',
    auto_decision: { execute_blocked: 'watermark_usable_exceeded' },
  });
  const paying = await withdrawal(f, earlier);
  expect(paying.status).toBe('PAYING');
  await expectUntouched(f, later, 'APPROVED');
  expect(await batches(f)).toEqual([{ id: paying.batch_id, kind: 'auto', created_by: null }]);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, earlier, 1);
});

it('[AC-B2-11i#35] 每轮限三张，前四张净额递减但均超水位，第五张 500 分第二轮执行', async () => {
  const { f, service, seed, executeBatch, expectOverLimit } = await fixture();
  const backlog = [
    await seed(5, 504n),
    await seed(4, 503n),
    await seed(3, 502n),
    await seed(2, 501n),
  ] as const;
  const payable = await seed(1, 500n);

  expect(await service.run(NOW)).toMatchObject({ scanned: 3, waiting: 3, paying: 0 });
  for (const id of backlog.slice(0, 3)) await expectOverLimit(id);
  for (const id of [backlog[3], payable]) {
    expect((await withdrawal(f, id)).auto_decision).toMatchObject({
      execute_blocked: 'queue_paused',
    });
  }
  expect(await jobs(f)).toEqual([]);

  expect(await service.run(NOW)).toMatchObject({ scanned: 2, waiting: 1, paying: 1 });
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual(
    [...backlog, payable].map((id) => [id]),
  );
  expect((await withdrawal(f, payable)).status).toBe('PAYING');
  for (const id of backlog) await expectOverLimit(id);
  expectJob(f, await jobs(f), payable, 1);
});

it('[AC-B2-11i#36] 同通道首单超水位，次单仍查黑名单并转人工，解除后只执行首单', async () => {
  const { f, service, seed, hit, executeBatch, expectOverLimit } = await fixture();
  const first = await seed(2, 600n);
  const second = await seed(1, 550n);
  const clear = (await withdrawal(f, first)).payee_hmac;
  const blocked = (await withdrawal(f, second)).payee_hmac;
  hit.mockImplementation(async (_, input) => input.payeeHmac === blocked);

  expect(await service.run(NOW)).toEqual({
    scanned: 2,
    waiting: 1,
    manual: 1,
    paying: 0,
    failed: 0,
  });
  expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([clear, blocked]);
  await expectOverLimit(first);
  const manual = await withdrawal(f, second);
  expect(manual).toMatchObject({
    status: 'APPROVED',
    auto_decision: { execute_blocked: 'blacklist_hit' },
    batch_id: null,
  });
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([[first]]);
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);

  hit.mockResolvedValue(false);
  const next = new Date(NOW.getTime() + 5 * MINUTE);
  await f.watermark(2_000n, next);
  expect(await service.run(next)).toMatchObject({ scanned: 1, paying: 1 });
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([[first], [first]]);
  expect((await withdrawal(f, first)).status).toBe('PAYING');
  expect(await withdrawal(f, second)).toEqual(manual);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, first, 1);
});

it('[AC-B2-11i#37] 候选恰好两张且上限两张，水位恢复只够一张时先执行较早的单', async () => {
  const { f, service, seed, executeBatch, expectOverLimit } = await fixture(2);
  const first = await seed(2, 600n);
  const second = await seed(1, 550n);
  expect(await service.run(NOW)).toMatchObject({ scanned: 2, waiting: 2, paying: 0 });
  await expectOverLimit(first);
  await expectOverLimit(second);

  const next = new Date(NOW.getTime() + 5 * MINUTE);
  await f.watermark(600n, next);
  executeBatch.mockClear();
  expect(await service.run(next)).toMatchObject({ scanned: 2, waiting: 1, paying: 1 });
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([[first], [second]]);
  expect((await withdrawal(f, first)).status).toBe('PAYING');
  await expectOverLimit(second);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, first, 1);
});

it('[AC-B2-11i#40] 上限三张，两张受阻单已轮完，新来的单排在它们之后', async () => {
  const { f, service, seed, hit } = await fixture(3);
  await f.set('payout.queue_paused', true);
  const first = await withdrawal(f, await seed(3, 500n));
  const second = await withdrawal(f, await seed(2, 500n));
  expect(await service.run(NOW)).toMatchObject({ scanned: 2, waiting: 2 });
  expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([
    first.payee_hmac,
    second.payee_hmac,
  ]);

  hit.mockClear();
  const third = await withdrawal(f, await seed(1, 500n));
  expect(await service.run(NOW)).toMatchObject({ scanned: 3, waiting: 3 });
  expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([
    first.payee_hmac,
    second.payee_hmac,
    third.payee_hmac,
  ]);
});

it('[AC-B2-11i#38] 上限一张，轮到乙后人工驳回乙，接着轮到丙，再回到甲', async () => {
  const { f, seed, expectTurn, reject, executeBatch } = await fixture(1);
  await f.set('payout.queue_paused', true);
  const first = await seed(3, 500n);
  const second = await seed(2, 500n);
  const third = await seed(1, 500n);

  await expectTurn(first);
  await expectTurn(second);
  await reject(second);
  await expectTurn(third);
  await expectTurn(first);
  expect(executeBatch).not.toHaveBeenCalled();
});

it('[AC-B2-11i#42] 上限一张，审核时刻相同的三张单按单号各轮一次，再回到首单', async () => {
  const { f, seed, expectTurn, executeBatch } = await fixture(1);
  await f.set('payout.queue_paused', true);
  const ids = [await seed(1, 500n), await seed(1, 500n), await seed(1, 500n)].sort();
  for (const id of ids) await expectTurn(id);
  await expectTurn(ids[0]!);
  expect(executeBatch).not.toHaveBeenCalled();
});

it('[AC-B2-11i#39] 上限一张，轮到甲后人工驳回仅剩的后续单乙，下一轮直接回到甲', async () => {
  const { f, seed, expectTurn, reject, executeBatch } = await fixture(1);
  await f.set('payout.queue_paused', true);
  const first = await seed(2, 500n);
  const second = await seed(1, 500n);

  await expectTurn(first);
  await reject(second);
  await expectTurn(first);
  expect(executeBatch).not.toHaveBeenCalled();
});

it('[AC-B2-11i#43] 上限一张，乙当天因日限额退回，连续两轮都轮到较早的甲', async () => {
  const { f, seed, expectTurn, executeBatch } = await fixture(1);
  await f.set('payout.queue_paused', true);
  const first = await seed(2, 500n);
  const second = await seed(1, 500n);
  await sql`UPDATE app.withdrawals SET hold_reason = 'daily_cap', hold_at = ${NOW}, execute_seq = 1
    WHERE app_id = ${f.appId} AND id = ${second}`.execute(h.db);

  await expectTurn(first);
  await expectTurn(first);
  expect(executeBatch).not.toHaveBeenCalled();
});
