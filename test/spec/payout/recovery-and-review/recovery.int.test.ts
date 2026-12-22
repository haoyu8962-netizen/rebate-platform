import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTransferJob } from '../../../../apps/api/src/modules/payout/jobs/transfer-job.ts';
import {
  HOUR,
  NOW,
  onPayoutRole,
  scripted,
  settle,
  successStep,
  withAutoLand,
  withReview,
  type Seeded,
} from '../process/kit.ts';
import type { QueryFixture } from '../query/kit.ts';
import { execute, responseOf } from './admin-kit.ts';
import {
  age,
  evidence,
  expectRecovered,
  finishJob,
  freshApp,
  putJob,
  suite,
  transferJobs,
  within,
} from './kit.ts';

const setup = suite(createTestDatabase);
let f: QueryFixture;
beforeEach(async () => {
  f = await setup();
});

afterEach(async () => {
  await sql`UPDATE app.withdrawals SET executed_at = ${NOW}
    WHERE status = 'PAYING' AND executed_at < ${NOW}`.execute(f.h.db);
});

function scan(recovery = f.recovery()) {
  return within(recovery.scan(f.h.payout, NOW), '一轮恢复扫描应完成');
}

function alertsFor(w: Seeded) {
  return f.logger.warn.mock.calls.filter((call) => {
    const text = alertText(call);
    return text.includes(w.id) || text.includes(w.outBizNo);
  });
}

function alertText(value: unknown) {
  return JSON.stringify(value, (_key, field: unknown) =>
    typeof field === 'bigint' ? String(field) : field,
  );
}

function expectUnchecked(alerts: readonly unknown[]) {
  expect(alerts).toHaveLength(1);
  expect(alertText(alerts)).toMatch(
    /账单.{0,4}未核|bill[_ -]?un(checked|verified)|bill[_ -]?(checked|verified)":false/i,
  );
}

async function sendRecovered(w: Seeded, adapter: ReturnType<typeof scripted>) {
  const row = await expectRecovered(f, w);
  const worker = {
    ...f,
    appId: w.appId,
    pauseQueue: { pause: f.pause },
    sends: () => f.send.mock.calls,
  };
  const transfer = createTransferJob({
    ...f.options,
    db: f.h.payout,
    channels: { alipay: adapter.channel, bank_card: adapter.channel },
  });
  const drive = withAutoLand(worker, withReview(worker, onPayoutRole(transfer)));
  const job = { id: row.id, queue: row.queue, ...row.data, attempt: 1 };
  await within(drive(job), '打款任务应完成');
  await finishJob(f, row, 'completed');
}

it('[AC-B2-06k#1] 满两小时补投原执行序号，复核通过后只转一笔并结清冻结', async () => {
  const approved = await f.seedWithdrawal({
    status: 'APPROVED',
    executeSeq: 2,
    net: 1200n,
    fee: 30n,
  });
  const w = { ...approved, executeSeq: 3 };
  const started = await within(execute(f, approved), '执行打款应正常应答');
  expect(responseOf(started)).toMatchObject({
    status: 200,
    body: { code: 0, data: { paying: [w.id], left: [] } },
  });
  await finishJob(f, await expectRecovered(f, w), 'failed');
  await age(f, w);
  const before = await evidence(f, w);
  const adapter = scripted({ [w.outBizNo]: [successStep('B206K-RECOVERED')] });

  await scan();
  await expectRecovered(f, w);
  expect(await evidence(f, w)).toEqual(before);
  expect(adapter.transfers()).toEqual([]);
  expectUnchecked(alertsFor(w));
  await sendRecovered(w, adapter);

  const after = await evidence(f, w);
  expect(adapter.transfers()).toMatchObject([{ outBizNo: w.outBizNo, netFen: w.net }]);
  expect(after.row).toMatchObject({
    status: 'PAID_API',
    channel_order_id: 'B206K-RECOVERED',
    out_biz_no: w.outBizNo,
    amount_fen: w.amount,
    net_fen: w.net,
    execute_seq: w.executeSeq,
  });
  expect(after.balance).toEqual({ ...before.balance, frozen_fen: 0n });
  expect(after.transfers).toMatchObject([{ result: 'success' }]);
});

it.each(['review', 'release'] as const)(
  '[AC-B2-06k#2] %s 任务结束后补投，复核发现通道关闭时退回已审核并保留冻结',
  async (exhausted) => {
    const w = await f.seedWithdrawal();
    await age(f, w);
    await putJob(f, w, exhausted, 'failed');
    await f.set('payout.channel_enabled.alipay', false);
    const before = await evidence(f, w);
    const adapter = scripted({});

    await scan();
    await sendRecovered(w, adapter);

    const after = await evidence(f, w);
    expect(after).toEqual({
      ...before,
      row: {
        ...before.row,
        status: 'APPROVED',
        hold_reason: 'channel_disabled',
        hold_at: NOW,
        executor_id: null,
        executed_at: null,
        row_version: before.row.row_version + 1,
        updated_at: NOW,
      },
    });
    expect(adapter.transfers()).toEqual([]);
  },
);

it.each([
  ['payout.enabled', false, true],
  ['payout.queue_paused', true, false],
  ['payout.enabled', { invalid: true }, true],
  ['payout.queue_paused', { invalid: true }, false],
] as const)(
  '[AC-B2-06k#3] %s 为 %j 时保留原单，恢复配置后下一轮补投',
  async (key, closed, sound) => {
    const w = await f.seedWithdrawal();
    await age(f, w);
    const before = await evidence(f, w);
    await f.set(key, closed);

    await scan();
    expect(await transferJobs(f, w)).toEqual([]);
    expect(await evidence(f, w)).toEqual(before);
    await f.set(key, sound);
    f.logger.warn.mockClear();
    await scan();
    await expectRecovered(f, w);
    expect(await evidence(f, w)).toEqual(before);
    expectUnchecked(alertsFor(w));
  },
);

it('[AC-B2-06k#4] 缺少开关配置行时采用登记默认值，旧任务与查询记录均不占本轮', async () => {
  const appId = freshApp();
  const userId = await f.newUser(1_000_000n, appId);
  const w = await f.seedWithdrawal({ appId, userId, executeSeq: 2 });
  await age(f, w);
  await putJob(f, w, 'transfer', 'active', 1);
  await f.seedAttempt(w.id, 'query', 'unknown', new Date(NOW.getTime() - HOUR), appId);
  const before = await evidence(f, w);

  await scan();
  await expectRecovered(f, w);
  expect(await evidence(f, w)).toEqual(before);
  expectUnchecked(alertsFor(w));

  const adapter = scripted({ [w.outBizNo]: [successStep('B206K-QUERY-ONLY')] });
  await sendRecovered(w, adapter);
  expect((await evidence(f, w)).row).toMatchObject({
    status: 'PAID_API',
    channel_order_id: 'B206K-QUERY-ONLY',
  });
  expect(adapter.transfers()).toMatchObject([{ outBizNo: w.outBizNo, netFen: w.net }]);
});

it('[AC-B2-06k#5] 账单里的成功与失败商户单均只告警，无账单记录的单仍可补投', async () => {
  const found = [];
  for (const status of ['SUCCESS', 'FAIL']) {
    const w = await f.seedWithdrawal({ userId: await f.newUser() });
    await age(f, w, 12 * HOUR);
    await sql`INSERT INTO app.recon_channel
      (id, app_id, date, bill_date, out_biz_no, our_status, channel_status,
       our_amount_fen, channel_amount_fen, result)
      VALUES (${randomUUID()}, ${w.appId}, '2026-10-19', '2026-10-18',
        ${w.outBizNo}, 'PAYING', ${status}, ${w.net}, ${w.net}, 'diff')`.execute(f.h.db);
    found.push({ w, before: await evidence(f, w) });
  }
  const absent = await f.seedWithdrawal();
  await age(f, absent);
  const absentBefore = await evidence(f, absent);

  await scan();
  for (const { w, before } of found) {
    expect(await transferJobs(f, w)).toEqual([]);
    expect(await evidence(f, w)).toEqual(before);
  }
  await expectRecovered(f, absent);
  expect(await evidence(f, absent)).toEqual(absentBefore);
  for (const { w } of found) expect(alertsFor(w)).toHaveLength(1);
  expectUnchecked(alertsFor(absent));
});

it('[AC-B2-06k#6] 每轮都可补投并告警，满二十四小时每轮有一条独立的汇总告警', async () => {
  const old = await f.seedWithdrawal();
  const queued = await f.seedWithdrawal({ userId: await f.newUser() });
  const almost = await f.seedWithdrawal({ userId: await f.newUser() });
  const attempted = await f.seedWithdrawal({ userId: await f.newUser() });
  await age(f, old, 24 * HOUR);
  await age(f, queued, 24 * HOUR);
  await age(f, almost, 24 * HOUR - 1);
  await age(f, attempted, 24 * HOUR);
  await f.seedAttempt(attempted.id, 'transfer', 'unknown', NOW);
  await putJob(f, queued, 'review', 'created');
  await putJob(f, almost, 'release', 'active');
  const before = await evidence(f, old);
  const queuedBefore = await evidence(f, queued);
  const almostBefore = await evidence(f, almost);
  const attemptedBefore = await evidence(f, attempted);

  const expectRound = async (supplemented: boolean) => {
    const summary = f.logger.warn.mock.calls.filter((call) => {
      const detail = alertText(call);
      return (
        (detail.includes(old.id) || detail.includes(old.outBizNo)) &&
        (detail.includes(queued.id) || detail.includes(queued.outBizNo))
      );
    });
    expectUnchecked(summary);
    expect(Object.values(summary[0]![0] as Record<string, unknown>)).toContain(2);
    expect(alertsFor(queued)).toEqual(summary);
    expect(alertsFor(almost)).toEqual([]);
    const individual = alertsFor(old).filter((call) => !summary.includes(call));
    if (supplemented) expectUnchecked(individual);
    else expect(individual).toEqual([]);
    expect(alertsFor(attempted)).toEqual([]);
    expect(await transferJobs(f, attempted)).toEqual([]);
    expect(await evidence(f, attempted)).toEqual(attemptedBefore);
  };

  for (let round = 0; round < 4; round += 1) {
    f.logger.warn.mockClear();
    await scan();
    const row = await expectRecovered(f, old);
    await expectRound(true);
    await finishJob(f, row, 'failed');
  }

  f.logger.warn.mockClear();
  await f.set('payout.enabled', false);
  await scan();
  expect(await transferJobs(f, old)).toEqual([]);
  expect(await transferJobs(f, queued)).toEqual([]);
  await expectRound(false);
  expect(await evidence(f, old)).toEqual(before);
  expect(await evidence(f, queued)).toEqual(queuedBefore);
  expect(await evidence(f, almost)).toEqual(almostBefore);
});

it('[AC-B2-06k#7] 一张单读取配置失败或入队失败时，其余单照常补投', async () => {
  const unreadableApp = freshApp();
  const unreadable = await f.seedWithdrawal({
    appId: unreadableApp,
    userId: await f.newUser(1_000_000n, unreadableApp),
  });
  const sameApp = [await f.seedWithdrawal(), await f.seedWithdrawal({ userId: await f.newUser() })];
  const withdrawals = [unreadable, ...sameApp];
  for (const w of withdrawals) await age(f, w);
  const before = await Promise.all(withdrawals.map((w) => evidence(f, w)));
  const fault = new Error('synthetic queue refusal');
  let failed: Seeded | undefined;
  const recovery = f.recovery({
    config: {
      async configValue(app, key, handle) {
        if (app === unreadableApp && key === 'payout.enabled') {
          throw new Error('synthetic config read');
        }
        return f.options.config.configValue(app, key, handle);
      },
    },
    queue: {
      async send(queue, name, payload, opts) {
        if (name === 'transfer' && failed === undefined) {
          failed = sameApp.find((w) => w.id === payload['withdrawal_id']);
          if (failed !== undefined) throw fault;
        }
        return f.send(queue, name, payload, opts);
      },
    },
  });

  const scanning = settle(recovery.scan(f.h.payout, NOW));
  const outcome = await within(scanning, '单笔异常后扫描应完成');
  expect(failed).toBeDefined();
  const usable = sameApp.find((w) => w.id !== failed!.id)!;
  await expectRecovered(f, usable);
  expect(outcome.ok).toBe(false);
  expect(await transferJobs(f, unreadable)).toEqual([]);
  expect(await transferJobs(f, failed!)).toEqual([]);
  const after = await Promise.all(withdrawals.map((w) => evidence(f, w)));
  expect(after).toEqual(before);

  await scan();
  await expectRecovered(f, unreadable);
  await expectRecovered(f, failed!);
  expect(await Promise.all(withdrawals.map((w) => evidence(f, w)))).toEqual(before);
});

it('[AC-B2-06k#8] 同轮并发及接续扫描只留一份任务，消费后只转一次', async () => {
  const w = await f.seedWithdrawal();
  await age(f, w);
  const before = await evidence(f, w);
  const adapter = scripted({ [w.outBizNo]: [successStep('B206K-ONCE')] });

  await within(
    Promise.all([f.recovery().scan(f.h.payout, NOW), f.recovery().scan(f.h.payout, NOW)]),
    '两轮并发扫描均应完成',
  );
  await scan();
  expect(await evidence(f, w)).toEqual(before);
  await sendRecovered(w, adapter);
  await scan();

  const after = await evidence(f, w);
  expect(await transferJobs(f, w)).toEqual([]);
  expect(adapter.transfers()).toMatchObject([{ outBizNo: w.outBizNo, netFen: w.net }]);
  expect(after.row).toMatchObject({ status: 'PAID_API', out_biz_no: w.outBizNo, net_fen: w.net });
  expect(after.balance).toEqual({ ...before.balance, frozen_fen: 0n });
  expect(after.transfers).toMatchObject([{ result: 'success' }]);
});
