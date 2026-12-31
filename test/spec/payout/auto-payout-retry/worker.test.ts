import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/clock/index.ts';
import { startAutoPayoutRetryWorker } from '../../../../apps/api/src/modules/payout/application/auto-payout-retry.ts';

const INTERVAL = 300_000;
const empty = { scanned: 0, paying: 0, waiting: 0, manual: 0, failed: 0 };

function fixture() {
  vi.useFakeTimers();
  const clock = new FixedClock('2026-12-30T03:00:00Z');
  const run = vi.fn<(now: Date) => Promise<typeof empty>>().mockResolvedValue(empty);
  const logger = { warn: vi.fn(), info: vi.fn() };
  return {
    clock,
    run,
    logger,
    start: () => startAutoPayoutRetryWorker({ autoRetry: { run }, clock, logger }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it('[AC-B2-11i#1] 启动立即扫描，失败记录警告，五分钟后重新读取时钟继续扫描', async () => {
  const f = fixture();
  f.run.mockRejectedValueOnce(new Error('synthetic'));
  const worker = f.start();
  expect(f.run).toHaveBeenCalledExactlyOnceWith(f.clock.now());
  await vi.advanceTimersByTimeAsync(INTERVAL - 1);
  expect(f.logger.warn).toHaveBeenCalledTimes(1);
  expect(f.run).toHaveBeenCalledTimes(1);
  f.clock.advanceMs(INTERVAL);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.run).toHaveBeenNthCalledWith(2, f.clock.now());
  await worker.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('[AC-B2-11i#2] 运行中跨过两轮不重叠，完成后按期恢复，停机等在途任务并取消后续轮次', async () => {
  const f = fixture();
  const first = Promise.withResolvers<typeof empty>();
  const last = Promise.withResolvers<typeof empty>();
  f.run.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  const worker = f.start();
  await vi.advanceTimersByTimeAsync(2 * INTERVAL + 1);
  expect(f.run).toHaveBeenCalledTimes(1);
  first.resolve(empty);
  await vi.advanceTimersByTimeAsync(INTERVAL - 1);
  expect(f.run).toHaveBeenCalledTimes(2);
  const stopped = vi.fn();
  const stopping = worker.stop().then(stopped);
  await vi.advanceTimersByTimeAsync(INTERVAL);
  expect(stopped).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  last.resolve(empty);
  await stopping;
  expect(stopped).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(INTERVAL);
  expect(f.run).toHaveBeenCalledTimes(2);
});
