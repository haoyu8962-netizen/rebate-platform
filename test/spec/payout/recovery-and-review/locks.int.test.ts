import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { landJobOf, seedSuccess } from '../landing/kit.ts';
import { gate, jobs, pauseFirstRead, reachedBefore, settle } from '../process/kit.ts';
import { execute, manualNotApproved, manualPaid, notApproved, responseOf } from './admin-kit.ts';
import { evidence, holdRow, jobOf, suite, waitOn, within } from './kit.ts';

const setup = suite(createTestDatabase);

it.each(['复核', '重复执行'] as const)(
  '[AC-B2-06k#13] %s 先到时复核与重复执行都正常结束',
  async (first) => {
    const f = await setup();
    const w = await f.seedWithdrawal();
    const before = await evidence(f, w);
    const review = f.reviewJob();
    const start = pauseFirstRead(f, 'payout.enabled');
    const holder = await holdRow(f, w, 'users');
    let reviewing: ReturnType<typeof settle> | undefined;
    let repeated: ReturnType<typeof execute> | undefined;
    try {
      if (first === '重复执行') {
        repeated = execute(f, w, { config: start.config });
        repeated.catch(() => undefined);
        expect(await within(reachedBefore(start.inside, repeated), '重复执行应已开始')).toBe(true);
      }
      reviewing = settle(review(jobOf(f, w, 'review')));
      expect(await waitOn(f, holder.pid)).toBe(true);
      repeated ??= execute(f, w);
      start.resume.open();

      const answer = await within(repeated, '打款中单的重复执行应正常应答');
      expect(responseOf(answer)).toMatchObject(notApproved(w));
    } finally {
      start.resume.open();
      await holder.release();
      await Promise.allSettled([reviewing, repeated]);
    }

    expect(await within(reviewing!, '复核应正常结束')).toEqual({ ok: true });
    expect(await evidence(f, w)).toEqual(before);
    expect((await jobs(f)).filter((row) => row.data.name === 'release')).toHaveLength(1);
    expect(await sql`SELECT 1 AS ready`.execute(f.h.db)).toMatchObject({ rows: [{ ready: 1 }] });
  },
);

it('[AC-B2-06k#14] 登记已付先到，单据进入打款中后与复核并行，登记照常返回当前状态', async () => {
  const f = await setup();
  const approved = await f.seedWithdrawal({ status: 'APPROVED', executeSeq: 0 });
  const holder = await holdRow(f, approved, 'users');
  let reviewing: ReturnType<typeof settle> | undefined;
  let pending: ReturnType<typeof manualPaid> | undefined;
  const w = { ...approved, executeSeq: 1 };
  const before = await evidence(f, w);
  try {
    pending = manualPaid(f, approved);
    pending.catch(() => undefined);
    expect(await waitOn(f, holder.pid)).toBe(true);
    const started = await within(execute(f, approved), '首次执行应正常应答');
    expect(responseOf(started)).toMatchObject({
      status: 200,
      body: { code: 0, data: { paying: [w.id], left: [] } },
    });
    reviewing = settle(f.reviewJob()(jobOf(f, w, 'review')));
    expect(await waitOn(f, holder.pid, 2)).toBe(true);
  } finally {
    await holder.release();
    await Promise.allSettled([pending, reviewing]);
  }

  expect(await within(reviewing!, '复核应正常结束')).toEqual({ ok: true });
  await expect(within(pending!.then(responseOf), '登记已付应正常应答')).resolves.toMatchObject(
    manualNotApproved(w),
  );
  const after = await evidence(f, w);
  expect(after.row).toMatchObject({ status: 'PAYING', execute_seq: 1, net_fen: w.net });
  expect(after.balance).toEqual(before.balance);
  expect(after.transfers).toEqual([]);
  expect((await jobs(f)).filter((row) => row.data.name === 'release')).toHaveLength(1);
  expect(await sql`SELECT 1 AS ready`.execute(f.h.db)).toMatchObject({ rows: [{ ready: 1 }] });
});

it.each(['落账', '重复执行'] as const)(
  '[AC-B2-06k#15] %s 先到时落账与重复执行都正常应答，冻结只结清一次',
  async (first) => {
    const f = await setup();
    const w = await f.seedWithdrawal();
    const attemptId = await seedSuccess(f, w);
    const before = await evidence(f, w);
    const balanceStep = gate();
    const resumeLanding = gate();
    const start = pauseFirstRead(f, 'payout.enabled');
    const ledger = {
      ...f.ledger,
      async lockBalances(...args: Parameters<typeof f.ledger.lockBalances>) {
        balanceStep.open();
        await resumeLanding.wait();
        return f.ledger.lockBalances(...args);
      },
    };
    const landing = f.landingJob({ ledger });
    const holder = await holdRow(f, w, 'users');
    let repeated: ReturnType<typeof execute> | undefined;
    let booked: ReturnType<typeof settle> | undefined;
    try {
      if (first === '重复执行') {
        repeated = execute(f, w, { config: start.config });
        repeated.catch(() => undefined);
        expect(await within(reachedBefore(start.inside, repeated), '重复执行应已开始')).toBe(true);
      }
      booked = settle(landing(landJobOf(w, attemptId)));
      expect(await waitOn(f, holder.pid)).toBe(true);
      await holder.release();
      expect(await within(reachedBefore(balanceStep, booked), '落账应开始处理冻结款')).toBe(true);
      expect(await evidence(f, w)).toEqual(before);
      repeated ??= execute(f, w);
      start.resume.open();
      const answer = await within(repeated, '打款中单的重复执行应正常应答');
      expect(responseOf(answer)).toMatchObject(notApproved(w));
    } finally {
      start.resume.open();
      resumeLanding.open();
      await holder.release();
      await Promise.allSettled([booked, repeated]);
    }

    expect(await within(booked!, '落账应正常结束')).toEqual({ ok: true });
    const after = await evidence(f, w);
    expect(after.row).toMatchObject({ status: 'PAID_API', out_biz_no: w.outBizNo, net_fen: w.net });
    expect(after.balance).toEqual({ ...before.balance, frozen_fen: 0n });
    expect(after.transfers).toEqual(before.transfers);
    expect((await jobs(f)).filter((row) => row.data.name === 'transfer')).toEqual([]);
    expect(await sql`SELECT 1 AS ready`.execute(f.h.db)).toMatchObject({ rows: [{ ready: 1 }] });
  },
);
