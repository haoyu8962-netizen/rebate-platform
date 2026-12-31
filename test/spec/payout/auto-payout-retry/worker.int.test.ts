import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import * as service from '../../../../apps/api/src/modules/payout/application/auto-payout-retry.ts';
import { PayoutModule } from '../../../../apps/api/src/modules/payout/index.ts';
import { assemble } from '../entry/assembly-kit.ts';
import { MINUTE, NOW, close, open, setup, withdrawal } from '../execute/kit.ts';
import {
  capturedWorkerOptions,
  eventBus,
  fakeQueue,
  rootLogger,
  workerContext,
  type NestContext,
} from '../review-overdue/kit.ts';
import { block } from '../risk-rule-toggle/kit.ts';

it('[AC-B2-11i#30] 仅 worker 重试，命中真实黑名单转人工，关闭后停扫', async () => {
  const h = await open(createTestDatabase);
  const rounds: Date[] = [];
  const startWorker = service.startAutoPayoutRetryWorker;
  const start = vi.spyOn(service, 'startAutoPayoutRetryWorker').mockImplementation((options) =>
    startWorker({
      ...options,
      autoRetry: {
        run(now) {
          rounds.push(now);
          return options.autoRetry.run(now);
        },
      },
    }),
  );
  let context: NestContext | undefined;
  try {
    const f = await setup(h);
    await f.set('withdraw.auto_payout.enabled', true);
    const ready = await f.seedWithdrawal({
      reviewMode: 'auto',
      createdAt: new Date(NOW.getTime() - 2 * MINUTE),
    });
    const next = await f.seedWithdrawal({
      reviewMode: 'auto',
      userId: await f.newUser(),
      createdAt: new Date(NOW.getTime() - MINUTE),
    });
    const listed = await f.seedWithdrawal({ reviewMode: 'auto', userId: await f.newUser() });
    const record = {
      result: 'auto',
      failed_conditions: [],
      warn_values: {},
      rule_version: 1,
      decided_at: NOW.toISOString(),
      execute_blocked: 'watermark_stale',
    };
    await sql`UPDATE app.withdrawals SET auto_decision = ${JSON.stringify(record)}::jsonb
      WHERE app_id = ${f.appId} AND id IN (${ready}, ${next}, ${listed})`.execute(h.db);
    await block(h.db, f.appId, 'alipay', (await withdrawal(f, listed)).payee_hmac);

    const { clock } = f;
    const { logger } = rootLogger();
    const options = await capturedWorkerOptions(clock, logger);
    const queue = fakeQueue();
    // 首单入队时拨钟，次单的执行时间应随之变化，整轮的启动时间保持不变。
    const send = queue.send.bind(queue);
    queue.send = (name, job, payload, opts) => {
      if (name === 'payout' && payload.withdrawal_id === ready) clock.advanceMs(MINUTE);
      return send(name, job, payload, opts);
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    context = await workerContext(PayoutModule.forWorker(options), {
      clock,
      logger,
      db: h.db,
      queue,
      eventBus: eventBus(clock).bus,
    });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(start).toHaveBeenCalledTimes(1);
    await vi.waitFor(
      async () => {
        expect((await withdrawal(f, ready, h.observer)).status).toBe('PAYING');
        expect(await withdrawal(f, next, h.observer)).toMatchObject({
          status: 'PAYING',
          executed_at: new Date(NOW.getTime() + MINUTE),
        });
        expect(await withdrawal(f, listed, h.observer)).toMatchObject({
          status: 'APPROVED',
          batch_id: null,
          auto_decision: { ...record, execute_blocked: 'blacklist_hit' },
        });
      },
      { timeout: 10_000 },
    );
    expect(queue.sent.filter((job) => job.queue === 'payout')).toMatchObject([
      {
        name: 'transfer',
        payload: { app_id: f.appId, withdrawal_id: ready, execute_seq: 1 },
        inTransaction: true,
      },
      {
        name: 'transfer',
        payload: { app_id: f.appId, withdrawal_id: next, execute_seq: 1 },
        inTransaction: true,
      },
    ]);

    expect(rounds).toEqual([NOW]);
    await context.close();
    context = undefined;
    clock.advanceMs(10 * MINUTE);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(rounds).toEqual([NOW]);
    expect(start).toHaveBeenCalledTimes(1);

    for (const entry of ['api', 'stream', 'admin', 'payout'] as const) {
      const app = await assemble(entry);
      try {
        await vi.advanceTimersByTimeAsync(5 * MINUTE);
        expect(start, entry).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    }
  } finally {
    await context?.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await close(h);
  }
});
