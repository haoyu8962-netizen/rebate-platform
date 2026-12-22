import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { createWithdrawalCommands } from '../../../../apps/api/src/modules/payout/application/withdrawal-commands.ts';
import { createPayoutAttemptsStore } from '../../../../apps/api/src/modules/payout/infra/payout-attempts-store.ts';
import { createTransferJob } from '../../../../apps/api/src/modules/payout/jobs/transfer-job.ts';
import { landJobOf, seedResult, seedSuccess, seedTransferFail } from '../landing/kit.ts';
import {
  NOW,
  PAYER_SIDE_STEP,
  configOf,
  gate,
  jobs,
  reachedBefore,
  scripted,
  settle,
  successStep,
} from '../process/kit.ts';
import { queryScripted, querySuccess } from '../query/kit.ts';
import { evidence, holdRow, jobOf, suite, waitOn, within } from './kit.ts';

const setup = suite(createTestDatabase);

it.each([
  ['pending', 'payout.enabled', false],
  ['unknown', 'payout.channel_enabled.alipay', false],
  ['success', 'payout.queue_paused', true],
  ['fail', 'member', true],
] as const)(
  '[AC-B2-06k#9] 已有 %s 转账尝试时，%s 变化不改复核结果，仍按查询或落账结束',
  async (result, setting, value) => {
    const f = await setup();
    const w = await f.seedWithdrawal();
    let attemptId: string;
    if (result === 'success') attemptId = await seedSuccess(f, w);
    else if (result === 'fail') attemptId = await seedTransferFail(f, w);
    else attemptId = await seedResult(f, w, { result });
    if (setting === 'member') f.risk.set(w.userId, { state: 'banned', frozen_until: null });
    else await f.set(setting, value);
    const before = await evidence(f, w);
    const channel = queryScripted({ [w.outBizNo]: [querySuccess('B206K-QUERY')] });

    await within(f.reviewJob()(jobOf(f, w, 'review')), '复核应完成');
    expect(await evidence(f, w)).toEqual(before);
    expect((await jobs(f)).filter((row) => row.data.name === 'release')).toEqual([]);
    expect(channel.queries()).toEqual([]);

    if (result === 'success' || result === 'fail') {
      await within(f.landingJob()(landJobOf(w, attemptId)), '已知结果应正常落账');
      expect(channel.queries()).toEqual([]);
    } else {
      const query = f.queryJob(channel.channel)(f.queryJobOf(w, 1));
      await within(query, '未知结果应正常查询并落账');
      expect(channel.queries()).toEqual([w.outBizNo]);
    }

    const after = await evidence(f, w);
    expect(channel.transfers()).toBe(0);
    expect(after.row).toMatchObject({
      status: result === 'fail' ? 'FAILED' : 'PAID_API',
      out_biz_no: w.outBizNo,
      amount_fen: w.amount,
      net_fen: w.net,
    });
    expect(after.transfers).toEqual(before.transfers);
    expect(after.balance).toEqual({
      available_fen:
        result === 'fail' ? before.balance.available_fen + w.amount : before.balance.available_fen,
      frozen_fen: 0n,
    });
  },
);

it('[AC-B2-06k#10] 已有转账尝试且开关均正常，重复复核也不再次放行', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal();
  await seedResult(f, w, { result: 'pending' });
  const before = await evidence(f, w);
  const channel = queryScripted({ [w.outBizNo]: [querySuccess('B206K-NO-RELEASE')] });
  await within(f.reviewJob()(jobOf(f, w, 'review')), '复核应完成');

  expect((await jobs(f)).filter((row) => row.data.name === 'release')).toEqual([]);
  expect(await evidence(f, w)).toEqual(before);
  await within(f.queryJob(channel.channel)(f.queryJobOf(w, 1)), '查询及落账应完成');
  expect(channel.queries()).toEqual([w.outBizNo]);
  expect(channel.transfers()).toBe(0);
  const after = await evidence(f, w);
  expect(after.row.status).toBe('PAID_API');
  expect(after.balance).toEqual({ ...before.balance, frozen_fen: 0n });
  expect(after.transfers).toEqual(before.transfers);
});

it('[AC-B2-06k#11] 放款先记下尝试，后到的复核保留原单和冻结，通道结果照常落账', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal();
  const sent = gate();
  const answer = gate();
  const channel = scripted(
    { [w.outBizNo]: [successStep('B206K-RELEASE-FIRST')] },
    {
      async after() {
        sent.open();
        await answer.wait();
      },
    },
  );
  const review = f.reviewJob();
  const release = f.job(channel.channel);
  const before = await evidence(f, w);
  const run = settle(release(jobOf(f, w, 'release')));
  try {
    expect(await within(reachedBefore(sent, run), '通道应收到请求')).toBe(true);
    const inFlight = await evidence(f, w);
    expect(inFlight.transfers).toMatchObject([{ result: 'pending' }]);
    await f.set('payout.enabled', false);
    await within(review(jobOf(f, w, 'review')), '重复复核应完成');
    expect(await evidence(f, w)).toEqual(inFlight);
    expect((await jobs(f)).filter((row) => row.data.name === 'release')).toEqual([]);
  } finally {
    answer.open();
    await run;
  }

  expect(await run).toEqual({ ok: true });
  const after = await evidence(f, w);
  expect(channel.transfers()).toMatchObject([{ outBizNo: w.outBizNo, netFen: w.net }]);
  expect(after.row).toMatchObject({ status: 'PAID_API', channel_order_id: 'B206K-RELEASE-FIRST' });
  expect(after.balance).toEqual({ ...before.balance, frozen_fen: 0n });
  expect(after.transfers).toMatchObject([{ result: 'success' }]);
});

it('[AC-B2-06k#12] 付款方侧失败处理期间的重复复核保留原退回原因，驳回仍须先查询', async () => {
  const f = await setup();
  const w = await f.seedWithdrawal();
  const sent = gate();
  const answer = gate();
  const channel = scripted(
    { [w.outBizNo]: [PAYER_SIDE_STEP] },
    {
      async after() {
        sent.open();
        await answer.wait();
      },
    },
  );
  const release = createTransferJob({
    ...f.options,
    db: f.h.payout,
    attemptsDb: f.h.payout,
    channels: { alipay: channel.channel, bank_card: channel.channel },
  });
  const review = f.reviewJob();
  const before = await evidence(f, w);
  const paying = settle(release(jobOf(f, w, 'release')));
  let reviewing: ReturnType<typeof settle> | undefined;
  try {
    expect(await within(reachedBefore(sent, paying), '通道应收到请求')).toBe(true);
    expect(channel.transfers()).toHaveLength(1);
    const holder = await holdRow(f, w, 'withdrawals');
    try {
      await f.set('payout.enabled', false);
      reviewing = settle(review(jobOf(f, w, 'review')));
      expect(await waitOn(f, holder.pid)).toBe(true);
      answer.open();
      expect(await waitOn(f, holder.pid, 2)).toBe(true);
      const recorded = await evidence(f, w);
      expect(recorded.row).toEqual(before.row);
      expect(recorded.balance).toEqual(before.balance);
      expect(recorded.transfers).toMatchObject([
        { result: 'fail', resp_sub_code: 'TEST_PAYER_SIDE' },
      ]);
    } finally {
      await holder.release();
    }
    const outcome = await within(Promise.all([paying, reviewing]), '付款方异常及复核均应完成');
    expect(outcome).toEqual([{ ok: true }, { ok: true }]);
  } finally {
    answer.open();
    await Promise.allSettled([paying, reviewing]);
  }

  await within(f.landPending(), '暂停队列任务应完成');
  const held = await evidence(f, w);
  expect(held.row).toMatchObject({
    status: 'APPROVED',
    hold_reason: 'payer_side_after_transfer',
    out_biz_no: w.outBizNo,
    net_fen: w.net,
  });
  expect(held.balance).toEqual(before.balance);
  expect(held.transfers).toMatchObject([{ result: 'fail' }]);
  expect(channel.transfers()).toHaveLength(1);
  expect((await jobs(f)).filter((row) => row.data.name === 'release')).toEqual([]);
  expect(await configOf(f, 'payout.queue_paused')).toBe(true);

  const commands = createWithdrawalCommands({
    ...f.options,
    attempts: createPayoutAttemptsStore(),
  });
  const reject = () =>
    f.h.db.transaction().execute((trx) =>
      commands.reject(trx, {
        appId: w.appId,
        withdrawalId: w.id,
        expectedStatus: 'APPROVED',
        expectedRowVersion: held.row.row_version,
        reviewerId: f.adminId,
        reasonCode: 'OTHER',
        note: '合成测试凭证',
      }),
    );
  expect(await within(reject(), '尚无查询时驳回答复应完成')).toEqual({
    kind: 'refused',
    reason: 'query_required',
  });
  expect(await evidence(f, w)).toEqual(held);
  await seedResult(f, w, { kind: 'query', result: 'unknown', at: NOW });
  expect(await within(reject(), '查询未明时驳回答复应完成')).toEqual({
    kind: 'refused',
    reason: 'query_required',
  });
  expect(await evidence(f, w)).toEqual(held);

  await seedResult(f, w, {
    kind: 'query',
    result: 'fail',
    at: new Date(NOW.getTime() + 1),
    respCode: '40004',
    respSubCode: 'TEST_CONFIRMED_FAIL',
  });
  expect(await within(reject(), '查询明确失败后可驳回')).toEqual({
    kind: 'changed',
    status: 'REJECTED',
  });
  const rejected = await evidence(f, w);
  expect(rejected.row.status).toBe('REJECTED');
  expect(rejected.balance).toEqual({
    available_fen: before.balance.available_fen + w.amount,
    frozen_fen: 0n,
  });
  expect(rejected.transfers).toEqual(held.transfers);
});
