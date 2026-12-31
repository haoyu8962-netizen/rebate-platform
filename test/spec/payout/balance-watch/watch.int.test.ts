import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import * as watch from '../../../../apps/api/src/modules/payout/application/balance-watch.ts';
import { lockWatermarkChannel } from '../../../../apps/api/src/modules/payout/application/watermark.ts';
import type { BalanceResult } from '../../../../apps/api/src/modules/payout/domain/channel-result.ts';
import { AlipayChannel } from '../../../../apps/api/src/modules/payout/infra/channels/alipay-channel.ts';
import { sqlState } from '../../db/payout/kit.ts';
import { appKeys, fixture } from '../channel/fixtures.ts';
import {
  HOUR,
  NOW,
  TIMEOUT,
  close,
  executed,
  expectUntouched,
  open,
  setup,
  withdrawal,
  type Harness,
} from '../execute/kit.ts';
import { AMOUNT, FEN, PAYER, expectPrivate, response } from './kit.ts';

let h: Harness;
beforeAll(async () => {
  h = await open(createTestDatabase);
}, 120_000);
afterAll(async () => {
  await close(h);
}, TIMEOUT);

const INTERVAL = 900_000;
const SUCCESS = { code: '10000', available_amount: AMOUNT };

function inputs(...apps: string[]) {
  const f = fixture();
  f.clock.set(NOW);
  const channel = new AlipayChannel({ ...f.options, payerUserId: PAYER });
  const appIds = vi.fn(async () => apps);
  const channelEnabled = vi.fn<(appId: string) => Promise<boolean>>(async () => true);
  const options = {
    db: h.payout,
    channel,
    appIds,
    channelEnabled,
    clock: f.clock,
    logger: f.logger,
  };
  return { ...f, watchOptions: options };
}

function readings(appId: string) {
  return h.observer
    .withSchema('app')
    .selectFrom('payout_watermarks')
    .select(['channel', 'available_fen', 'measured_at', 'entered_by'])
    .where('app_id', '=', appId)
    .orderBy('entered_by')
    .execute();
}

function automatic(availableFen: bigint, at = NOW) {
  return {
    channel: 'alipay',
    available_fen: availableFen,
    measured_at: at,
    entered_by: 'system:payout',
  };
}

it('[AC-B2-06n#11] 一次查询按请求前时刻写一行，打款角色能追加水位但不能修改或删除', async () => {
  const app = randomUUID();
  const { watchOptions, send, clock, logger } = inputs(app);
  send.mockImplementationOnce(async () => {
    clock.advanceMs(3200);
    return response(SUCCESS);
  });
  const worker = watch.startBalanceWatch(watchOptions);
  await worker.stop();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await readings(app)).toEqual([automatic(FEN)]);
  expectPrivate(logger);
  expect(watch).toMatchObject({
    BALANCE_WATCH_INTERVAL_MS: INTERVAL,
    BALANCE_WATCH_ENTERED_BY: 'system:payout',
  });

  const table = h.payout.withSchema('app');
  const update = table.updateTable('payout_watermarks').set({ available_fen: 1n });
  expect(await sqlState(update.where('app_id', '=', app).execute())).toBe('42501');
  const remove = table.deleteFrom('payout_watermarks').where('app_id', '=', app);
  expect(await sqlState(remove.execute())).toBe('42501');
  expect(await readings(app)).toEqual([automatic(FEN)]);
});

it('[AC-B2-06n#12] 自动余额让同一笔提现从水位过期被拒变为通过 EXECUTE', async () => {
  const f = await setup(h, { watermarks: false });
  await f.watermark(FEN, new Date(NOW.getTime() - 2 * HOUR - 1));
  const id = await f.seedWithdrawal();
  const service = f.execute();
  expect(await f.run(service, [id])).toEqual({
    kind: 'rejected',
    reason: 'watermark_stale',
    channel: 'alipay',
  });
  await expectUntouched(f, id, 'APPROVED');

  const { watchOptions, send } = inputs(f.appId);
  send.mockResolvedValueOnce(response(SUCCESS));
  await watch.startBalanceWatch(watchOptions).stop();
  expect(executed(await f.run(service, [id])).paying).toEqual([id]);
  expect((await withdrawal(f, id)).status).toBe('PAYING');
});

const invalidAmounts: readonly [string, unknown][] = [
  ['负数', '-0.01'],
  ['三位小数', '1.001'],
  ['科学计数', '1e2'],
  ['空串', ''],
  ['数字', 123],
  ['空值', null],
  ['数组', ['1.00']],
];

type Failure = [string, () => ReturnType<typeof response>];
const failures: Failure[] = [
  [
    '网络失败',
    () => {
      throw new Error(`${PAYER} ${AMOUNT} ${appKeys().privateKey}`);
    },
  ],
  [
    '超时',
    () => {
      throw new DOMException(AMOUNT, 'TimeoutError');
    },
  ],
  ['HTTP 201', () => response(SUCCESS, { status: 201 })],
  ['HTTP 500', () => response(SUCCESS, { status: 500 })],
  ['签名不匹配', () => response(SUCCESS, { invalidSignature: true })],
  ['业务失败', () => response({ ...SUCCESS, code: '40004', msg: PAYER })],
  ['缺金额', () => response({ code: '10000', total_amount: AMOUNT })],
  ...invalidAmounts.map<Failure>(([name, amount]) => [
    name,
    () => response({ code: '10000', available_amount: amount }),
  ]),
];

it.each(failures)('[AC-B2-06n#13] %s 只记日志，不重试、不抛出、不写水位', async (_, fail) => {
  const f = await setup(h, { watermarks: false });
  await f.watermark(12345n, new Date(NOW.getTime() - 3 * HOUR));
  const before = await readings(f.appId);
  const { watchOptions, send, logger } = inputs(f.appId);
  send.mockImplementation(async () => fail());
  const query = vi.spyOn(watchOptions.channel, 'availableBalance');
  await watch.startBalanceWatch(watchOptions).stop();
  expect(send).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledTimes(1);
  const result = await query.mock.results[0]!.value;
  expect(result).toStrictEqual({ kind: 'unavailable', code: expect.any(String) });
  expect(logger.warn).toHaveBeenCalled();
  expectPrivate(logger, result);
  expect(await readings(f.appId)).toEqual(before);
});

it('[AC-B2-06n#14] 企业账号未设置时不查不写，记录警告，人工录入仍然可用', async () => {
  const f = await setup(h, { watermarks: false });
  const { options, send, watchOptions, logger } = inputs(f.appId);
  await watch.startBalanceWatch({ ...watchOptions, channel: new AlipayChannel(options) }).stop();
  expect(send).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalled();
  expect(await readings(f.appId)).toEqual([]);
  await f.watermark(123n, NOW);
  expect(await readings(f.appId)).toEqual([
    { ...automatic(123n), entered_by: 'finance:synthetic' },
  ]);
});

it('[AC-B2-06n#15] 各应用单独查询，按通道比较，较早跳过，相等追加，零余额也写入', async () => {
  const f = await setup(h, { watermarks: false });
  const equal = randomUUID();
  const other = randomUUID();
  const later = new Date(NOW.getTime() + 1000);
  await f.watermark(101n, later);
  await f.watermark(102n, NOW, 'alipay', equal);
  await f.watermark(103n, later, 'bank_card', other);
  const before = await readings(f.appId);
  for (const app of [f.appId, equal, other]) {
    const { watchOptions, send } = inputs(app);
    send.mockResolvedValueOnce(response({ ...SUCCESS, available_amount: '0' }));
    await watch.startBalanceWatch(watchOptions).stop();
    expect(send).toHaveBeenCalledTimes(1);
  }
  expect(await readings(f.appId)).toEqual(before);
  expect(await readings(equal)).toEqual([
    { ...automatic(102n), entered_by: 'finance:synthetic' },
    automatic(0n),
  ]);
  expect(await readings(other)).toEqual([
    { ...automatic(103n, later), channel: 'bank_card', entered_by: 'finance:synthetic' },
    automatic(0n),
  ]);
});

it('[AC-B2-06n#16] 首轮失败后满十五分钟再查，跳过重叠轮次，停机等查询和落库完成', async () => {
  const app = randomUUID();
  const { watchOptions, logger, clock } = inputs(app);
  const pending = Promise.withResolvers<BalanceResult>();
  const availableBalance = vi.fn<() => Promise<BalanceResult>>();
  availableBalance.mockResolvedValueOnce({ kind: 'unavailable', code: 'TIMEOUT' });
  availableBalance.mockRejectedValueOnce(new Error(`${PAYER} ${AMOUNT} ${appKeys().privateKey}`));
  availableBalance.mockReturnValue(pending.promise);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const worker = watch.startBalanceWatch({ ...watchOptions, channel: { availableBalance } });
    await vi.advanceTimersByTimeAsync(0);
    expect(availableBalance).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
    expectPrivate(logger);
    expect(await readings(app)).toEqual([]);
    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(availableBalance).toHaveBeenCalledTimes(1);
    clock.advanceMs(INTERVAL);
    logger.warn.mockClear();
    await vi.advanceTimersByTimeAsync(1);
    expect(availableBalance).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalled();
    expectPrivate(logger);
    expect(await readings(app)).toEqual([]);
    clock.advanceMs(INTERVAL);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(availableBalance).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2 * INTERVAL);
    expect(availableBalance).toHaveBeenCalledTimes(3);
    const stopped = vi.fn();
    const stopping = worker.stop().then(stopped);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(stopped).not.toHaveBeenCalled();
    expect(availableBalance).toHaveBeenCalledTimes(3);
    pending.resolve({ kind: 'ok', availableFen: FEN, measuredAt: clock.now() });
    await stopping;
    expect(await readings(app)).toEqual([automatic(FEN, clock.now())]);
    await vi.advanceTimersByTimeAsync(3 * INTERVAL);
    expect(availableBalance).toHaveBeenCalledTimes(3);
    expect(await readings(app)).toEqual([automatic(FEN, clock.now())]);
    expectPrivate(logger);
  } finally {
    vi.useRealTimers();
  }
});

it('[AC-B2-06n#17] 自动写入等待人工录入提交后再比较，停机也要等', async () => {
  const app = randomUUID();
  const later = new Date(NOW.getTime() + 1000);
  const { watchOptions, send } = inputs(app);
  send.mockResolvedValueOnce(response(SUCCESS));
  const stopped = vi.fn();
  let stopping: Promise<unknown> | undefined;
  try {
    await h.db.transaction().execute(async (trx) => {
      await lockWatermarkChannel(trx, app, 'alipay');
      const holder = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      const id = randomUUID();
      await sql`INSERT INTO app.payout_watermarks
        (id, app_id, channel, available_fen, measured_at, entered_by)
        VALUES (${id}, ${app}, 'alipay', 321, ${later}, 'finance:synthetic')`.execute(trx);
      const worker = watch.startBalanceWatch(watchOptions);
      stopping = worker.stop().then(stopped);
      // 以实际锁等待为准，不能靠延时猜测自动写入已经开始。
      await vi.waitFor(
        async () => {
          const pid = holder.rows[0]!.pid;
          const blocked = await sql`SELECT pid FROM pg_stat_activity
            WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))`.execute(h.observer);
          expect(blocked.rows.length).toBeGreaterThan(0);
        },
        { timeout: 5000 },
      );
      expect(stopped).not.toHaveBeenCalled();
    });
  } finally {
    await stopping;
  }
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await readings(app)).toEqual([
    { ...automatic(321n, later), entered_by: 'finance:synthetic' },
  ]);
});

it('[AC-B2-06n#31] 没有支付宝应用时不读开关、不查余额、不写水位', async () => {
  const rows = () =>
    h.observer
      .withSchema('app')
      .selectFrom('payout_watermarks')
      .select('id')
      .orderBy('id')
      .execute();
  const before = await rows();
  const { watchOptions, send } = inputs();
  send.mockResolvedValueOnce(response(SUCCESS));
  const query = vi.spyOn(watchOptions.channel, 'availableBalance');
  await watch.startBalanceWatch(watchOptions).stop();
  expect(watchOptions.appIds).toHaveBeenCalledTimes(1);
  expect(watchOptions.channelEnabled).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(await rows()).toEqual(before);
});

it('[AC-B2-06n#32] 开关读取失败只记脱敏警告，不查不写，下一轮重新判断后恢复', async () => {
  const app = randomUUID();
  const { watchOptions, send, logger, clock } = inputs(app);
  const { appIds, channelEnabled } = watchOptions;
  const error = new Error(`${PAYER} ${AMOUNT} ${FEN} ${appKeys().privateKey}`);
  channelEnabled.mockRejectedValueOnce(error);
  send.mockResolvedValue(response(SUCCESS));
  const query = vi.spyOn(watchOptions.channel, 'availableBalance');
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const worker = watch.startBalanceWatch(watchOptions);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(channelEnabled.mock.calls).toEqual([[app]]);
      expect(query).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.info).not.toHaveBeenCalled();
      expectPrivate(logger);
      expect(await readings(app)).toEqual([]);
      clock.advanceMs(INTERVAL);
      await vi.advanceTimersByTimeAsync(INTERVAL);
    } finally {
      await worker.stop();
    }
    expect(appIds).toHaveBeenCalledTimes(2);
    expect(channelEnabled.mock.calls).toEqual([[app], [app]]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await readings(app)).toEqual([automatic(FEN, clock.now())]);
    expectPrivate(logger);
  } finally {
    vi.useRealTimers();
  }
});
