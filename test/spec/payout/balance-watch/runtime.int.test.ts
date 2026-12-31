import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { PostgresQueryCompiler } from 'kysely';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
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

function readings(appId: string, observer = h.observer) {
  return observer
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

it('[AC-B2-06n#19] live 运行体只能开一次余额任务，只给有支付宝单的唯一应用写一行', async () => {
  const f = await setup(h);
  const runtime: ReturnType<typeof payoutRuntime> & {
    startBalanceWatch?: () => ReturnType<typeof startBalanceWatch>;
  } = payoutRuntime(f);
  expect(typeof runtime.startBalanceWatch).toBe('function');
  expect(() => runtime.startBalanceWatch?.()).toThrow();

  const bank = await setup(h);
  await f.seedWithdrawal();
  await f.seedWithdrawal({ status: 'APPROVED' });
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
      const options = {
        db,
        clock,
        logger,
        appIds,
        channelEnabled: async () => true,
        channel: { availableBalance },
      };
      const worker = startBalanceWatch({ ...options });
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalled(), { timeout: 5000 });
      expect(logger.info).not.toHaveBeenCalled();
      expectPrivate(logger);
      expect(appIds).toHaveBeenCalledTimes(1);
      expect(availableBalance).toHaveBeenCalledTimes(failure === 'insert' ? 1 : 0);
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
      availableBalance.mockClear();
      inserts.mockClear();
      clock.advanceMs(INTERVAL);
      await vi.advanceTimersByTimeAsync(INTERVAL);
      await worker.stop();
      expect(appIds).toHaveBeenCalledTimes(3);
      expect(availableBalance).toHaveBeenCalledTimes(failure === 'insert' ? 1 : 0);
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
  const options = {
    db: h.payout,
    clock,
    logger,
    channelEnabled: async () => true,
    channel: { availableBalance },
  };
  for (const appId of [app, other]) {
    clock.set(measuredAt);
    await startBalanceWatch({ ...options, appIds: async () => [appId] }).stop();
  }
  expect(availableBalance).toHaveBeenCalledTimes(2);
  expect(await readings(app)).toEqual(before);
  expect(await readings(other)).toEqual([automatic(measuredAt)]);
});

const ALIPAY_ENABLED = 'payout.channel_enabled.alipay';

// 运行体从整张提现表找应用，各场景独立建库，避免别的用例留下的单改变应用数。
async function liveWatch() {
  const isolated = await open(createTestDatabase);
  onTestFinished(() => close(isolated));
  const f = await setup(isolated);
  const reply = response({ code: '10000', available_amount: AMOUNT });
  const send = vi.fn<typeof fetch>(async () => new Response(reply.body));
  vi.stubGlobal('fetch', send);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const start = () => {
    const runtime: ReturnType<typeof payoutRuntime> & {
      startBalanceWatch?: () => ReturnType<typeof startBalanceWatch>;
    } = payoutRuntime(f);
    expect(typeof runtime.startBalanceWatch).toBe('function');
    const { credentials } = fixture().options;
    const { channels } = runtime.start({ mode: 'live', credentials, payerUserId: PAYER });
    const query = vi.spyOn(channels.alipay!, 'availableBalance');
    return { query, worker: runtime.startBalanceWatch!() };
  };
  const rows = (appId: string) => readings(appId, isolated.observer);
  return { f, send, start, rows };
}

it('[AC-B2-06n#28] 两个应用都有支付宝单时不查询、不分摊或重复写入余额，记录脱敏警告', async () => {
  const { f, send, start, rows } = await liveWatch();
  const second = await setup(f.h);
  await f.seedWithdrawal();
  await second.seedWithdrawal({ channel: 'alipay', status: 'APPROVED' });

  const { query, worker } = start();
  await worker.stop();
  expect(query).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(await rows(f.appId)).toEqual([]);
  expect(await rows(second.appId)).toEqual([]);
  expect(f.logger.warn).toHaveBeenCalled();
  expectPrivate(f.logger);
});

it('[AC-B2-06n#29] 支付宝关闭时不查不写且能停机，重新开启后下一轮才查询并写入', async () => {
  const { f, send, start, rows } = await liveWatch();
  await f.seedWithdrawal();
  await f.set(ALIPAY_ENABLED, false);
  const disabled = start();
  await disabled.worker.stop();
  expect(disabled.query).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(await rows(f.appId)).toEqual([]);

  const config = vi.spyOn(f.options.config, 'configValue');
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const { query, worker } = start();
    try {
      // 等首轮从库里读到关闭，再修改开关，避免与异步查询抢跑。
      await vi.waitFor(
        () => {
          expect(config).toHaveBeenCalledWith(f.appId, ALIPAY_ENABLED, expect.anything());
          expect(config.mock.settledResults).toContainEqual({
            type: 'fulfilled',
            value: expect.objectContaining({ value: false }),
          });
        },
        { timeout: 5000 },
      );
      expect(query).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(await rows(f.appId)).toEqual([]);
      await f.set(ALIPAY_ENABLED, true);
      f.clock.advanceMs(INTERVAL);
      await vi.advanceTimersByTimeAsync(INTERVAL);
    } finally {
      await worker.stop();
    }
    expect(query).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await rows(f.appId)).toEqual([automatic(f.clock.now())]);
    expectPrivate(f.logger);
  } finally {
    vi.useRealTimers();
  }
});

it('[AC-B2-06n#30] 唯一有支付宝单的应用没有通道开关配置时默认开启，查询并写一行', async () => {
  const { f, send, start, rows } = await liveWatch();
  // setup 会写入默认开关，另建只含用户和提现单的应用。
  const appId = randomUUID();
  const userId = await f.newUser(undefined, appId);
  await f.seedWithdrawal({ appId, userId });
  expect(await f.options.config.configValue(appId, ALIPAY_ENABLED, f.h.observer)).toBeNull();
  const config = vi.spyOn(f.options.config, 'configValue');
  const { query, worker } = start();
  await worker.stop();
  expect(config).toHaveBeenCalledWith(appId, ALIPAY_ENABLED, expect.anything());
  expect(query).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await rows(appId)).toEqual([automatic(f.clock.now())]);
  expect(await rows(f.appId)).toEqual([]);
});
