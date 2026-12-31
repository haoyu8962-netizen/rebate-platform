import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { PostgresQueryCompiler } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { startBalanceWatch } from '../../../../apps/api/src/modules/payout/application/balance-watch.ts';
import { appKeys, fixture } from '../channel/fixtures.ts';
import { TIMEOUT, close, open, setup, type Harness } from '../query/kit.ts';
import { payoutRuntime } from '../query-recovery-wiring/runtime-int-kit.ts';
import { AMOUNT, FEN, PAYER, expectPrivate, response } from './kit.ts';

let h: Harness;
beforeAll(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterAll(async () => {
  await close(h);
}, TIMEOUT);

function readings(appId: string) {
  return h.observer
    .withSchema('app')
    .selectFrom('payout_watermarks')
    .select(['channel', 'available_fen', 'measured_at', 'entered_by'])
    .where('app_id', '=', appId)
    .orderBy('created_at')
    .execute();
}

function automatic(measuredAt: Date) {
  return {
    channel: 'alipay',
    available_fen: FEN,
    measured_at: measuredAt,
    entered_by: 'system:payout',
  };
}

it('[AC-B2-06n#19] live 运行体启动后只能开一次余额任务，仅有支付宝单的应用各写一行', async () => {
  const f = await setup(h);
  const runtime: ReturnType<typeof payoutRuntime> & {
    startBalanceWatch?: () => ReturnType<typeof startBalanceWatch>;
  } = payoutRuntime(f);
  expect(typeof runtime.startBalanceWatch).toBe('function');
  expect(() => runtime.startBalanceWatch?.()).toThrow();

  const second = await setup(h);
  const bank = await setup(h);
  await f.seedWithdrawal();
  await f.seedWithdrawal({ status: 'APPROVED' });
  await second.seedWithdrawal({ channel: 'alipay', status: 'APPROVED' });
  await bank.seedWithdrawal({ channel: 'bank_card' });

  const { options } = fixture();
  const reply = response({ code: '10000', available_amount: AMOUNT });
  const measuredAt = f.clock.now();
  const send = vi.fn<typeof fetch>(async () => {
    f.clock.advanceMs(3500);
    return new Response(reply.body);
  });
  vi.stubGlobal('fetch', send);
  try {
    const started = runtime.start({
      mode: 'live',
      credentials: options.credentials,
      payerUserId: PAYER,
    });
    const channel = started.channels.alipay;
    expect(typeof channel?.availableBalance).toBe('function');
    const query = vi.spyOn(channel!, 'availableBalance');
    const worker = runtime.startBalanceWatch!();
    try {
      expect(() => runtime.startBalanceWatch?.()).toThrow();
    } finally {
      await worker.stop();
    }
    expect(query).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    const form = new URLSearchParams(String(send.mock.calls[0]![1]?.body));
    expect(form.get('method')).toBe('alipay.fund.account.query');
    expect(JSON.parse(form.get('biz_content')!)).toMatchObject({ alipay_user_id: PAYER });
    expect(await readings(f.appId)).toEqual([automatic(measuredAt)]);
    expect(await readings(second.appId)).toEqual([automatic(measuredAt)]);
    expect(await readings(bank.appId)).toEqual([]);
    expectPrivate(f.logger);
  } finally {
    vi.unstubAllGlobals();
  }
});

const INTERVAL = 900_000;

it.each(['appIds', 'insert'])(
  '[AC-B2-06n#24] %s 失败只记脱敏警告，十五分钟后正常查写，失败中停机也不抛错',
  async (failure) => {
    const app = randomUUID();
    const { clock, logger } = fixture();
    const error = new Error(`${PAYER} ${AMOUNT} ${FEN} ${appKeys().privateKey}`);
    const availableBalance = vi.fn(async () => ({
      kind: 'ok' as const,
      availableFen: FEN,
      measuredAt: clock.now(),
    }));
    let failing = true;
    const appIds = vi.fn(async () => {
      if (failing && failure === 'appIds') throw error;
      return [app];
    });
    // 仅拦截写水位的语句，锁和读取仍走真实数据库。
    const compiler = new PostgresQueryCompiler();
    const inserts = vi.fn();
    const db = h.payout.withPlugin({
      transformQuery({ node, queryId }) {
        const { sql } = compiler.compileQuery(node, queryId);
        if (/\binsert\s+into\s+(?:"?app"?\s*\.\s*)?"?payout_watermarks\b/i.test(sql)) {
          inserts();
          if (failing && failure === 'insert') throw error;
        }
        return node;
      },
      async transformResult({ result }) {
        return result;
      },
    });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const worker = startBalanceWatch({
        db,
        clock,
        logger,
        appIds,
        channel: { availableBalance },
      });
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled(), { timeout: 5000 });
      expect(logger.info).not.toHaveBeenCalled();
      expectPrivate(logger);
      expect(appIds).toHaveBeenCalledTimes(1);
      expect(inserts).toHaveBeenCalledTimes(failure === 'insert' ? 1 : 0);
      expect(await readings(app)).toEqual([]);

      failing = false;
      availableBalance.mockClear();
      clock.advanceMs(INTERVAL);
      await vi.advanceTimersByTimeAsync(INTERVAL);
      const expected = [automatic(clock.now())];
      await vi.waitFor(async () => expect(await readings(app)).toEqual(expected), {
        timeout: 5000,
      });
      expect(availableBalance).toHaveBeenCalledTimes(1);
      expect(appIds).toHaveBeenCalledTimes(2);
      expectPrivate(logger);

      failing = true;
      logger.warn.mockClear();
      inserts.mockClear();
      clock.advanceMs(INTERVAL);
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await worker.stop();
      expect(appIds).toHaveBeenCalledTimes(3);
      expect(inserts).toHaveBeenCalledTimes(failure === 'insert' ? 1 : 0);
      expect(logger.warn).toHaveBeenCalled();
      expectPrivate(logger);
      expect(await readings(app)).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('[AC-B2-06n#26] 后录入的人工读数取数更早，仍按最大取数时间跳过旧结果', async () => {
  const app = randomUUID();
  const other = randomUUID();
  const { clock, logger } = fixture();
  const measuredAt = clock.now();
  const at = (offset: number) => new Date(measuredAt.getTime() + offset);
  const manual = { app_id: app, channel: 'alipay', entered_by: 'finance:synthetic' };
  await h.db
    .withSchema('app')
    .insertInto('payout_watermarks')
    .values([
      {
        ...manual,
        id: randomUUID(),
        available_fen: 101n,
        measured_at: at(1000),
        created_at: at(2000),
      },
      {
        ...manual,
        id: randomUUID(),
        available_fen: 102n,
        measured_at: at(-1000),
        created_at: at(3000),
      },
    ])
    .execute();
  const before = await readings(app);
  const availableBalance = vi.fn(async () => {
    clock.advanceMs(4000);
    return { kind: 'ok' as const, availableFen: FEN, measuredAt };
  });
  const worker = startBalanceWatch({
    db: h.payout,
    clock,
    logger,
    appIds: async () => [app, other],
    channel: { availableBalance },
  });
  await worker.stop();
  expect(availableBalance).toHaveBeenCalledTimes(1);
  expect(await readings(app)).toEqual(before);
  expect(await readings(other)).toEqual([automatic(measuredAt)]);
});
