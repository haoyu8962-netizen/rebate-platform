import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { seedResult } from '../landing/kit.ts';
import { NOW, attempts, jobs } from '../process/kit.ts';
import {
  age,
  evidence,
  expectRecovered,
  holdRow,
  jobOf,
  suite,
  transferJobs,
  waitOn,
  within,
} from './kit.ts';

const setup = suite(createTestDatabase);

it.each([
  [20, 'users'],
  [21, 'withdrawals'],
] as const)(
  '[AC-B2-06k#%i] 复核等待 %s 行锁期间出现转账尝试时，保留打款中原单和冻结',
  async (_number, table) => {
    const f = await setup();
    const w = await f.seedWithdrawal();
    const before = await evidence(f, w);
    const review = f.reviewJob();
    const holder = await holdRow(f, w, table);
    const reviewing = review(jobOf(f, w, 'review'));
    const done = Promise.allSettled([reviewing]);
    let recorded: Awaited<ReturnType<typeof attempts>>;
    try {
      expect(await waitOn(f, holder.pid)).toBe(true);
      await within(seedResult(f, w, { result: 'pending' }), '转账尝试应在复核取得锁前提交');
      await within(f.set('payout.enabled', false), '打款开关应在复核取得锁前关闭');
      recorded = await within(attempts(f, w.id), '应能读取已提交的转账尝试');
    } finally {
      await holder.release();
      await within(done, '释放行锁后复核应结束');
    }

    await reviewing;
    const after = await evidence(f, w);
    expect(after.row.status).toBe('PAYING');
    expect(after).toEqual({ ...before, transfers: recorded });
    expect(await attempts(f, w.id)).toEqual(recorded);
    expect((await jobs(f)).filter((row) => row.data.name === 'release')).toEqual([]);
  },
);

it('[AC-B2-06k#22] 扫描等待提现单行锁期间出现转账尝试时，只补投仍无转账尝试的其他单', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal();
  const unsent = await f.seedWithdrawal({ userId: await f.newUser() });
  await age(f, w);
  await age(f, unsent);
  const before = await evidence(f, w);
  const recovery = f.recovery();
  const holder = await holdRow(f, w, 'withdrawals');
  const scanning = recovery.scan(f.h.payout, NOW);
  const done = Promise.allSettled([scanning]);
  let waiting: boolean;
  let recorded: Awaited<ReturnType<typeof attempts>>;
  try {
    waiting = await waitOn(f, holder.pid);
    await within(seedResult(f, w, { result: 'pending' }), '转账尝试应在扫描取得锁前提交');
    recorded = await within(attempts(f, w.id), '应能读取已提交的转账尝试');
  } finally {
    await holder.release();
    await within(done, '释放行锁后扫描应结束');
  }

  await scanning;
  await expectRecovered(f, unsent);
  expect(waiting).toBe(true);
  expect(await transferJobs(f, w)).toEqual([]);
  expect(await evidence(f, w)).toEqual({ ...before, transfers: recorded });
  expect(await attempts(f, w.id)).toEqual(recorded);
  const warnings = JSON.stringify(f.logger.warn.mock.calls, (_key, value: unknown) =>
    typeof value === 'bigint' ? String(value) : value,
  );
  expect(warnings).not.toContain(w.id);
  expect(warnings).not.toContain(w.outBizNo);
  expect(warnings).toMatch(new RegExp(`${unsent.id}|${unsent.outBizNo}`));
});
