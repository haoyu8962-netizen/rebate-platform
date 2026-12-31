import { expect, it, vi } from 'vitest';
import { kmsFixture } from '../alipay-cert-kms/entry-kit.ts';
import {
  expectServedThenStopped,
  fixture,
  type Fixture,
  type RuntimeAnswer,
} from '../entry/entry-kit.ts';
import { drain, nextRun, withMetrics } from '../query-recovery-wiring/entry-recovery-kit.ts';
import { gate } from '../query-recovery-wiring/support.ts';
import { PAYER } from './kit.ts';

function withBalanceWatch(
  f: Fixture,
  finish: Promise<void> = Promise.resolve(),
  startRecovery?: () => { stop(): Promise<void> },
) {
  const stopping = gate();
  const stop = vi.fn(async () => {
    stopping.open();
    await finish;
    f.order.push('balance-stopped');
  });
  const startBalanceWatch = vi.fn(() => {
    f.order.push('balance-start');
    return { stop };
  });
  const runtime = { start: f.start, startRecovery, startBalanceWatch };
  f.state.runtime = runtime as unknown as RuntimeAnswer;
  return { startBalanceWatch, stop, stopping };
}

it('[AC-B2-06n#20] 生产 live 等队列启动完才查余额，停机等水位写完才关队列和数据库', async () => {
  const f = await kmsFixture({ env: { ALIPAY_PAYER_USER_ID: PAYER } });
  const finish = gate();
  const startRecovery = vi.fn(() => ({ stop: async () => undefined }));
  const watch = withBalanceWatch(f, finish.wait(), startRecovery);
  f.queue.start.mockImplementationOnce(async () => {
    await Promise.resolve();
    f.order.push('queue-ready');
  });
  await f.run();
  expect(f.start.mock.calls[0]?.[0].mode).toBe('live');
  expect(f.order).toEqual(['payout-start', 'queue-ready', 'balance-start']);
  expect(startRecovery).toHaveBeenCalledTimes(1);
  expect(watch.startBalanceWatch.mock.calls).toEqual([[]]);
  expect(f.msgs()).toContain('started');
  f.signal('SIGTERM');
  try {
    await drain();
    expect(watch.stop).toHaveBeenCalledTimes(1);
    expect(f.queue.stop).not.toHaveBeenCalled();
    expect(f.counts.closed).toBe(0);
    expect(f.closeHandles).not.toHaveBeenCalled();
  } finally {
    finish.open();
    await f.settleShutdown();
  }
  expect(f.order.slice(-2)).toEqual(['balance-stopped', 'queue-stop']);
  expect(f.counts.closed).toBe(1);
  expect(f.msgs()).toContain('stopped');
});

it('[AC-B2-06n#21] 指标端口启动失败也等余额任务停完再关队列和数据库', async () => {
  const f = await kmsFixture({ env: { ALIPAY_PAYER_USER_ID: PAYER } });
  const finish = gate();
  const watch = withBalanceWatch(f, finish.wait());
  await withMetrics(f, async () => {
    f.order.push('metrics-failed');
    throw new Error('synthetic listen failure');
  });
  const running = f.run();
  try {
    // 缺少余额任务时入口会直接结束，不能一直等 stop 信号。
    await Promise.race([running, watch.stopping.wait()]);
    await drain();
    expect(f.order).toEqual(['payout-start', 'queue-start', 'balance-start', 'metrics-failed']);
    expect(watch.stop).toHaveBeenCalledTimes(1);
    expect(f.queue.stop).not.toHaveBeenCalled();
    expect(f.counts.closed).toBe(0);
    expect(f.closeHandles).not.toHaveBeenCalled();
  } finally {
    finish.open();
    await running;
  }
  expect(f.order.slice(-2)).toEqual(['balance-stopped', 'queue-stop']);
  expect(f.counts.closed).toBe(1);
  expect(f.closeHandles).toHaveBeenCalledTimes(1);
  expect(f.msgs()).toContain('startup_failed');
  expect(process.exitCode).toBe(1);
});

it('[AC-B2-06n#22] dry_run 仅非生产查余额，旧运行体没有余额方法也能正常起停', async () => {
  const prod = await kmsFixture({ env: { PAYOUT_MODE: 'dry_run', ALIPAY_PAYER_USER_ID: PAYER } });
  const disabled = withBalanceWatch(prod);
  await prod.run();
  expect(prod.start.mock.calls[0]?.[0].mode).toBe('dry_run');
  await expectServedThenStopped(prod);
  expect(disabled.startBalanceWatch).not.toHaveBeenCalled();
  expect(disabled.stop).not.toHaveBeenCalled();
  nextRun();

  const legacy = await fixture();
  await legacy.run();
  await expectServedThenStopped(legacy);
  nextRun();

  const test = await fixture({ appEnv: 'test', env: { PAYOUT_MODE: 'dry_run' } });
  const enabled = withBalanceWatch(test);
  await test.run();
  expect(test.start.mock.calls[0]?.[0].mode).toBe('dry_run');
  await expectServedThenStopped(test);
  expect(enabled.startBalanceWatch).toHaveBeenCalledTimes(1);
  expect(enabled.stop).toHaveBeenCalledTimes(1);
});
