import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lockUsersForUpdate } from '../../../../../apps/api/src/modules/identity/ports/lock-users.ts';
import type { AutoPayoutOptions } from '../../../../../apps/api/src/modules/payout/application/auto-payout.ts';
import { createAutoPayoutRetry } from '../../../../../apps/api/src/modules/payout/application/auto-payout-retry.ts';
import {
  HOUR,
  MINUTE,
  NOW,
  TIMEOUT,
  batches,
  close,
  expectJob,
  items,
  jobs,
  open,
  setup,
  withdrawal,
  type ExecuteFixture,
  type Harness,
  type SeedWithdrawal,
} from '../../execute/kit.ts';

// 每轮会扫描所有应用，各用例独占测试库，避免上一轮留下的受阻单占用名额。
let h: Harness;
beforeEach(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterEach(async () => {
  vi.restoreAllMocks();
  await close(h);
}, TIMEOUT);

const oneWaiting = { scanned: 2, waiting: 1, paying: 1, manual: 0, failed: 0 };

// xmin 也要相同，即使 UPDATE 写回原值也会被发现。
function versionedRow(id: string) {
  return h.db
    .withSchema('app')
    .selectFrom('withdrawals')
    .selectAll()
    .select(sql<string>`xmin::text`.as('xmin'))
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

async function fixture() {
  const f = await setup(h, { watermarks: false });
  await f.set('withdraw.auto_payout.enabled', true);
  const hit = vi.fn<AutoPayoutOptions['blacklist']['hit']>().mockResolvedValue(false);
  const executeBatch = vi.fn(f.execute().executeBatch);
  const options = {
    db: h.db,
    logger: f.options.logger,
    config: f.options.config,
    ledger: f.ledger,
    lockUsersForUpdate,
    blacklist: { hit },
    execute: { executeBatch },
    limit: 2,
  };

  // 按审核先后造单。旧原因与本轮的水位拒绝不同，能区分实际重试和直接跳过。
  async function seed(minutesAgo: number, values: SeedWithdrawal = {}) {
    const createdAt = new Date(NOW.getTime() - minutesAgo * MINUTE);
    const id = await f.seedWithdrawal({ ...values, reviewMode: 'auto', createdAt });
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
    return versionedRow(id);
  }

  return { f, options, hit, executeBatch, seed };
}

async function onlyPayment(f: ExecuteFixture, id: string, at: Date) {
  const row = await withdrawal(f, id);
  expect(row).toMatchObject({ status: 'PAYING', executed_at: at, execute_seq: 1 });
  expect(await batches(f)).toEqual([{ id: row.batch_id, kind: 'auto', created_by: null }]);
  expect(await items(f)).toMatchObject([{ withdrawal_id: id, result: 'paying' }]);
  const queued = await jobs(f);
  expect(queued).toHaveLength(1);
  expectJob(f, queued, id, 1);
}

it('[AC-B2-11i#31] 逐单取锁后计时，首单执行期间水位过期，第二单不建批次也不入队', async () => {
  const { f, options, seed, executeBatch } = await fixture();
  const first = await seed(2);
  const second = await seed(1);
  await f.watermark(100_000n, new Date(NOW.getTime() - 2 * HOUR + 2 * MINUTE));
  const lockedAt = new Date(NOW.getTime() + MINUTE);
  const expiredAt = new Date(NOW.getTime() + 3 * MINUTE);

  // 等首单 FOR UPDATE 真正返回再拨钟，提前在扫描、锁会员或锁余额时取时都会读到 NOW。
  const locks = new WeakSet<object>();
  const db = h.db.withPlugin({
    transformQuery({ node, queryId }) {
      if (
        node.kind === 'SelectQueryNode' &&
        node.endModifiers?.some((m) => m.modifier === 'ForUpdate')
      ) {
        locks.add(queryId);
      }
      return node;
    },
    async transformResult({ result, queryId }) {
      if (locks.has(queryId) && result.rows[0]?.id === first.id) f.clock.set(lockedAt);
      return result;
    },
  });
  executeBatch.mockImplementationOnce(async (trx, input) => {
    const result = await f.execute().executeBatch(trx, input);
    f.clock.set(expiredAt);
    return result;
  });
  const timedOptions = { ...options, db, clock: f.clock };
  expect(await createAutoPayoutRetry(timedOptions).run(NOW)).toEqual(oneWaiting);
  expect(executeBatch.mock.calls.map(([, input]) => [input.members, input.now])).toEqual([
    [[first.id], lockedAt],
    [[second.id], expiredAt],
  ]);
  await onlyPayment(f, first.id, lockedAt);
  expect(await withdrawal(f, second.id)).toMatchObject({
    status: 'APPROVED',
    executed_at: null,
    execute_seq: 0,
    batch_id: null,
    auto_decision: { execute_blocked: 'watermark_stale' },
  });
});

type Row = Awaited<ReturnType<typeof versionedRow>>;

async function firstRound(
  { f, options, hit, executeBatch }: Awaited<ReturnType<typeof fixture>>,
  pair: [Row, Row],
  reason: string,
) {
  const service = createAutoPayoutRetry(options);
  expect(await service.run(NOW)).toEqual({ ...oneWaiting, waiting: 2, paying: 0 });
  expect(hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual(
    pair.map((row) => row.payee_hmac),
  );
  expect(executeBatch.mock.calls.map(([, input]) => input.members)).toEqual(
    pair.map((row) => [row.id]),
  );
  for (const { id } of pair) {
    expect(await withdrawal(f, id)).toMatchObject({
      status: 'APPROVED',
      auto_decision: { execute_blocked: reason },
      batch_id: null,
    });
  }
  expect(await batches(f)).toEqual([]);
  expect(await jobs(f)).toEqual([]);
  hit.mockClear();
  executeBatch.mockClear();
  return service;
}

it('[AC-B2-11i#32] 上限两张，水位过期的两单都等待，第二轮执行另一通道，第三轮恢复后补齐', async () => {
  const ctx = await fixture();
  const { f, seed } = ctx;
  const first = await seed(3, { net: 500n });
  const second = await seed(2, { net: 100n });
  const payable = await seed(1, { channel: 'bank_card', net: 500n });
  await f.watermark(100_000n, new Date(NOW.getTime() - 2 * HOUR - 1));
  await f.watermark(100_000n, NOW, 'bank_card');
  const service = await firstRound(ctx, [first, second], 'watermark_stale');
  expect(await versionedRow(payable.id)).toEqual(payable);

  const next = new Date(NOW.getTime() + 5 * MINUTE);
  expect(await service.run(next)).toEqual({ ...oneWaiting, scanned: 1, waiting: 0 });
  expect(ctx.hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([payable.payee_hmac]);
  await onlyPayment(f, payable.id, next);

  const restored = new Date(NOW.getTime() + 10 * MINUTE);
  await f.watermark(100_000n, restored);
  expect(await service.run(restored)).toEqual({ ...oneWaiting, paying: 2, waiting: 0 });
  const queued = await jobs(f);
  expect(queued).toHaveLength(3);
  for (const { id } of [first, second]) {
    expect(await withdrawal(f, id)).toMatchObject({ status: 'PAYING', executed_at: restored });
    expectJob(f, queued, id, 1);
  }
});

it('[AC-B2-11i#33] 可用 500 分，首轮两张 501 分都等待，第二轮 502 分等待、500 分执行', async () => {
  const ctx = await fixture();
  const { f, seed } = ctx;
  await f.watermark(500n, NOW);
  // 最后一单申请额最大、净额最小，水位按净额判断。
  const first = await seed(4, { net: 501n, fee: 5n });
  const equal = await seed(3, { net: 501n });
  const larger = await seed(2, { net: 502n });
  const payable = await seed(1, { net: 500n, fee: 10n });
  const service = await firstRound(ctx, [first, equal], 'watermark_usable_exceeded');
  for (const row of [larger, payable]) expect(await versionedRow(row.id)).toEqual(row);

  const next = new Date(NOW.getTime() + 5 * MINUTE);
  expect(await service.run(next)).toEqual(oneWaiting);
  expect(ctx.hit.mock.calls.map(([, input]) => input.payeeHmac)).toEqual([
    larger.payee_hmac,
    payable.payee_hmac,
  ]);
  expect(ctx.executeBatch.mock.calls.map(([, input]) => input.members)).toEqual([
    [larger.id],
    [payable.id],
  ]);
  expect(await withdrawal(f, larger.id)).toMatchObject({
    status: 'APPROVED',
    auto_decision: { execute_blocked: 'watermark_usable_exceeded' },
    batch_id: null,
  });
  await onlyPayment(f, payable.id, next);
  expect((await withdrawal(f, payable.id)).auto_decision).not.toHaveProperty('execute_blocked');
});
