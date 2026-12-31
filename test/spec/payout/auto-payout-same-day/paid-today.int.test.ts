import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { hasWithdrawalPaidToday } from '../../../../apps/api/src/modules/payout/infra/paid-today.ts';
import { success } from '../apply/kit.ts';
import {
  DAY_START,
  NOW,
  TIMEOUT,
  close,
  decision,
  expectOneExecute,
  fenced,
  open,
  setup,
  type Harness,
} from '../auto-payout/kit.ts';
import { seedWithdrawal } from '../read-port/kit.ts';
import { applyWith, memberSubject, riskService } from '../risk-flags/kit.ts';

let h: Harness;
beforeAll(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterAll(async () => {
  await close(h);
}, TIMEOUT);

it('[AC-B2-11g#1] 月结入账当天申请，保留 credited_today 标签，尚无提现到账时自动审核并执行一次', async () => {
  const f = await setup(h);
  const member = await f.member(0n);
  await f.post(10_000n, new Date('2026-10-19T09:00:00+08:00'), 'REBATE_CREDIT', member);
  const apply = applyWith(member, riskService({ config: member.options.rules.config }));
  const input = { ...member.actor, amountFen: 10_000n, stepUpValid: true };
  const result = await h.db.transaction().execute((trx) => apply.apply(trx, input));
  const id = success(result).withdrawal_id;
  await f.consumer().consume(await f.event(id));
  const row = await f.row(id);
  expect(row.risk_flags).toContainEqual({ code: 'credited_today', value: true, threshold: null });
  expect(row.auto_decision).toEqual(decision('auto', []));
  expect(row).toMatchObject({ review_mode: 'auto', status: 'APPROVED' });
  expectOneExecute(f, id);
});

it.each([
  { status: 'PAID_API', reviewMode: 'auto' },
  { status: 'PAID_MANUAL', reviewMode: 'manual' },
] as const)(
  '[AC-B2-11g#2] 昨日申请，判定日零点另一收款方式已有 $status 到账 → 仅 same_day，留待人工',
  async ({ status, reviewMode }) => {
    const f = await setup(h, { method: 'bank_card' });
    await f.set('payout.channel_enabled.bank_card', true);
    const id = await f.start(100n);
    // 旧单用支付宝，上月已审核，避开本月自动到账次数限制。
    const priorId = await f.seedReviewed({
      userId: f.actor.userId,
      status,
      reviewMode,
      reviewedAt: new Date('2026-09-30T20:00:00+08:00'),
    });
    await h.db
      .withSchema('app')
      .updateTable('withdrawals')
      .set({ paid_at: new Date('2026-10-20T00:00:00.000+08:00') })
      .where('id', '=', priorId)
      .where('paid_at', 'is not', null)
      .execute();
    const decidedAt = new Date('2026-10-20T10:00:00+08:00');
    f.clock.set(decidedAt);
    await f.consumer().consume(await f.event(id));
    const row = await f.row(id);
    expect(row.auto_decision).toEqual(decision('manual', ['same_day'], {}, decidedAt));
    expect(row).toMatchObject({ review_mode: 'manual', status: 'PENDING_REVIEW' });
    expect(f.execute).not.toHaveBeenCalled();
  },
);

it('[AC-B2-11g#3] paid_at 按东八区自然日取左闭右开区间，前一日最后一毫秒与次日零点均不计', async () => {
  const f = await setup(h);
  const member = await f.member();
  const subject = memberSubject(member, NOW);
  async function seedPaid(paidAt: Date) {
    const id = await f.seedReviewed({
      userId: member.actor.userId,
      reviewedAt: new Date('2026-10-18T09:00:00+08:00'),
    });
    await h.db
      .withSchema('app')
      .updateTable('withdrawals')
      .set({ paid_at: paidAt })
      .where('id', '=', id)
      .where('paid_at', 'is not', null)
      .execute();
  }
  await seedPaid(new Date('2026-10-18T23:59:59.999+08:00'));
  await seedPaid(new Date('2026-10-20T00:00:00.000+08:00'));
  expect(await hasWithdrawalPaidToday(h.db, subject)).toBe(false);
  const yesterday = { ...subject, now: new Date('2026-10-18T10:00:00+08:00') };
  expect(await hasWithdrawalPaidToday(h.db, yesterday)).toBe(true);
  await seedPaid(DAY_START);
  expect(await hasWithdrawalPaidToday(h.db, subject)).toBe(true);
});

it('[AC-B2-11g#4] 仅本应用本会员的到账有效，FAILED、PAYING、REJECTED 即使有当日时间戳也不计', async () => {
  const f = await setup(h);
  const member = await f.member();
  const subject = memberSubject(member, NOW);
  await f.seedReviewed({ userId: f.actor.userId });
  for (const status of ['FAILED', 'PAYING', 'REJECTED'] as const) {
    const id = await f.seedReviewed({ userId: member.actor.userId, status });
    await sql`UPDATE app.withdrawals SET paid_at = ${NOW} WHERE id = ${id}`.execute(h.db);
  }
  expect(await hasWithdrawalPaidToday(h.db, subject)).toBe(false);
  await f.seedReviewed({ userId: member.actor.userId });
  expect(await hasWithdrawalPaidToday(h.db, subject)).toBe(true);
  // users.id 全局唯一，固定 userId 只换查询的 appId，单独验证应用过滤。
  const other = { ...subject, appId: `other_${f.appId}` };
  expect(await hasWithdrawalPaidToday(h.db, other)).toBe(false);
});

it('[AC-B2-11g#8] 申请日 09:00 已人工打款到账，10:00 申请，次日 10:00 判定 → 自动审核并执行一次', async () => {
  const f = await setup(h);
  await f.seedReviewed({
    userId: f.actor.userId,
    status: 'PAID_MANUAL',
    reviewMode: 'manual',
    reviewedAt: new Date('2026-10-19T09:00:00+08:00'),
  });
  const id = await f.start(100n);
  const decidedAt = new Date('2026-10-20T10:00:00+08:00');
  f.clock.set(decidedAt);
  await f.consumer().consume(await f.event(id));
  expect(await f.row(id)).toMatchObject({
    created_at: NOW,
    status: 'APPROVED',
    review_mode: 'auto',
    auto_decision: decision('auto', [], {}, decidedAt),
  });
  expectOneExecute(f, id, decidedAt);
  const { appId, userId } = f.actor;
  expect(await hasWithdrawalPaidToday(h.db, { appId, userId, now: NOW })).toBe(true);
  expect(await hasWithdrawalPaidToday(h.db, { appId, userId, now: decidedAt })).toBe(false);
});

it('[AC-B2-11g#9] 当日已有银行卡 PAID_API 到账也算当日提现', async () => {
  const f = await setup(h);
  await seedWithdrawal(h.db, f.actor, {
    payout_channel: 'bank_card',
    status: 'PAID_API',
    paid_at: new Date('2026-10-19T09:00:00+08:00'),
  });
  const { appId, userId } = f.actor;
  expect(await hasWithdrawalPaidToday(h.db, { appId, userId, now: NOW })).toBe(true);
});

it('[AC-B2-11g#10] 等待会员行锁期间旧单到账时间从昨日改为今日，提交后判定 → 仅 same_day，留待人工', async () => {
  const f = await setup(h);
  const priorId = await f.seedReviewed({
    userId: f.actor.userId,
    status: 'PAID_MANUAL',
    reviewMode: 'manual',
    reviewedAt: new Date('2026-10-18T09:00:00+08:00'),
  });
  const id = await f.start(100n);
  const event = await f.event(id);
  const consumer = f.consumer();
  const outcome = await fenced(
    h,
    async (trx) => {
      await f.lockUsers(trx, { appId: f.appId, userIds: [f.actor.userId] });
      await trx
        .withSchema('app')
        .updateTable('withdrawals')
        .set({ paid_at: NOW })
        .where('id', '=', priorId)
        .execute();
    },
    () => consumer.consume(event),
  );
  expect(outcome.waited).toBe(true);
  expect(await f.row(id)).toMatchObject({
    status: 'PENDING_REVIEW',
    review_mode: 'manual',
    auto_decision: decision('manual', ['same_day']),
  });
  expect(f.execute).not.toHaveBeenCalled();
});
