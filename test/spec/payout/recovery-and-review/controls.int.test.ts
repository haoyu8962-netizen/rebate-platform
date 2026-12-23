import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { HOUR, NOW, jobs, scripted, settle, successStep } from '../process/kit.ts';
import { execute, manualNotApproved, manualPaid, responseOf } from './admin-kit.ts';
import {
  age,
  evidence,
  holdRow,
  jobOf,
  putJob,
  suite,
  transferJobs,
  waitOn,
  within,
} from './kit.ts';

const setup = suite(createTestDatabase);

it('[AC-B2-06k#16] 对照：差一毫秒、已转人工、已有转账尝试或本次有在途任务时不补投', async () => {
  const f = await setup();
  const early = await f.seedWithdrawal();
  await age(f, early, 2 * HOUR - 1);
  const manual = await f.seedWithdrawal();
  await age(f, manual);
  await f.markNeedsManual(manual);
  const approved = await f.seedWithdrawal({ status: 'APPROVED' });
  const excluded = [early, manual, approved];
  for (const result of ['pending', 'success', 'fail', 'unknown'] as const) {
    for (const elapsed of [HOUR, 3 * HOUR]) {
      const w = await f.seedWithdrawal({ executeSeq: 3 });
      await age(f, w);
      await f.seedAttempt(w.id, 'transfer', result, new Date(NOW.getTime() - elapsed));
      excluded.push(w);
    }
  }
  for (const name of ['transfer', 'review', 'release'] as const) {
    for (const state of ['created', 'retry', 'active'] as const) {
      const w = await f.seedWithdrawal();
      await age(f, w);
      await putJob(f, w, name, state);
      excluded.push(w);
    }
  }
  const before = await Promise.all(excluded.map((w) => evidence(f, w)));
  const queue = await Promise.all(excluded.map((w) => transferJobs(f, w)));

  await within(f.recovery().scan(f.h.payout, NOW), '在途检查应完成');

  expect(await Promise.all(excluded.map((w) => transferJobs(f, w)))).toEqual(queue);
  expect(await Promise.all(excluded.map((w) => evidence(f, w)))).toEqual(before);
});

it('[AC-B2-06k#17] 对照：两个请求首次执行同一张已审核单，只有一个进入打款中', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal({ status: 'APPROVED', executeSeq: 0 });
  const before = await evidence(f, w);
  const holder = await holdRow(f, w, 'withdrawals');
  const first = execute(f, w);
  first.catch(() => undefined);
  let second: ReturnType<typeof execute> | undefined;
  try {
    expect(await waitOn(f, holder.pid)).toBe(true);
    second = execute(f, w);
    second.catch(() => undefined);
    expect(await waitOn(f, holder.pid, 2)).toBe(true);
  } finally {
    await holder.release();
    await Promise.allSettled([first, second]);
  }
  const results = await within(Promise.all([first, second!]), '两次执行均应应答');
  expect(results.map(responseOf)).toMatchObject([
    { status: 200, body: { code: 0, data: { paying: [w.id], left: [] } } },
    {
      status: 200,
      body: {
        code: 0,
        data: { paying: [], left: [{ withdrawal_id: w.id, reason: 'not_approved' }] },
      },
    },
  ]);
  const after = await evidence(f, w);
  expect(after.row).toMatchObject({ status: 'PAYING', execute_seq: 1, net_fen: w.net });
  expect(after.balance).toEqual(before.balance);
  expect(after.transfers).toEqual([]);
  expect(await transferJobs(f, { ...w, executeSeq: 1 })).toHaveLength(1);
});

it('[AC-B2-06k#18] 对照：没有转账尝试时复核可放行，复核先退回时随后放款结束且不转账', async () => {
  const f = await setup();
  const passed = await f.seedWithdrawal();
  const passedBefore = await evidence(f, passed);
  await within(f.reviewJob()(jobOf(f, passed, 'review')), '复核放行应完成');
  expect((await jobs(f)).filter((row) => row.data.name === 'release')).toMatchObject([
    { data: { payload: { withdrawal_id: passed.id } } },
  ]);
  expect(await evidence(f, passed)).toEqual(passedBefore);

  const isolated = await setup();
  const w = await isolated.seedWithdrawal();
  const before = await evidence(isolated, w);
  const channel = scripted({ [w.outBizNo]: [successStep('B206K-REVIEW-FIRST')] });
  isolated.risk.set(w.userId, { state: 'banned', frozen_until: null });
  const holder = await holdRow(isolated, w, 'withdrawals');
  const reviewing = settle(isolated.reviewJob()(jobOf(isolated, w, 'review')));
  let releasing: ReturnType<typeof settle> | undefined;
  try {
    expect(await waitOn(isolated, holder.pid)).toBe(true);
    releasing = settle(isolated.job(channel.channel)(jobOf(isolated, w, 'release')));
    expect(await waitOn(isolated, holder.pid, 2)).toBe(true);
  } finally {
    await holder.release();
    await Promise.allSettled([reviewing, releasing]);
  }

  const outcome = await within(Promise.all([reviewing, releasing!]), '复核与放款任务均应结束');
  expect(outcome).toEqual([{ ok: true }, { ok: true }]);
  const after = await evidence(isolated, w);
  expect(after.row).toMatchObject({
    status: 'APPROVED',
    hold_reason: 'member_blocked',
    out_biz_no: w.outBizNo,
    net_fen: w.net,
  });
  expect(after.balance).toEqual(before.balance);
  expect(after.transfers).toEqual([]);
  expect(channel.transfers()).toEqual([]);
});

it('[AC-B2-06k#19] 对照：复核先到时，并发登记已付仍按打款中应答', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal();
  const before = await evidence(f, w);
  const holder = await holdRow(f, w, 'users');
  const reviewing = settle(f.reviewJob()(jobOf(f, w, 'review')));
  try {
    expect(await waitOn(f, holder.pid)).toBe(true);
    const answer = await within(manualPaid(f, w), '登记已付应正常应答');
    expect(responseOf(answer)).toMatchObject(manualNotApproved(w));
  } finally {
    await holder.release();
    await reviewing;
  }
  expect(await reviewing).toEqual({ ok: true });
  expect(await evidence(f, w)).toEqual(before);
  expect((await jobs(f)).filter((row) => row.data.name === 'release')).toHaveLength(1);
});
