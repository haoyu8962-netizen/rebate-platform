// B2-19a · 日跑的投递（BR-FUND-02 细则第 1 点）：生产 worker 端口带 jdArchivedOrders 时，start() 之后每天按启用的京东
// 联盟账号投递任务；停止后不留定时器。不带这个端口时不起（冻结的 [AC-B1-08t#24] 核对定时器数）。
// 不钉具体钟点与首次投递的时刻：每天每个账号至少一次、至多两次。首日在满 24 小时之前就要投过（发版每天至少重启一次，
// 只在满 24 小时后才投就永远不投），之后每天都要再投（只投一次不再起定时器不对），每分钟投一次也不对。
// 假定时器与注入的 FixedClock 同步推进：按注入时钟算下一个钟点、按日期去重的实现都不会假红。
import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import { productionPorts, storedDb, withCredentials, workerOf } from '../jd-sync/kit.ts';
import { ACCOUNT, NOW } from '../rescan/kit.ts';

const REMAP_JOB = 'jd_settle_remap';
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('[AC-B2-19a#31] 生产 orderSyncPorts 注入 jdArchivedOrders：造端口不查库', async () => {
  const ports = await productionPorts();
  expect(typeof ports.jdArchivedOrders).toBe('function');
  const { db, queries } = storedDb();
  const archived = ports.jdArchivedOrders!(db, new FixedClock(NOW));
  expect(typeof archived.read).toBe('function');
  expect(queries).toEqual([]);
});

// 错实现：写了处理器没起定时器；每轮同步都投；给拼多多账号也投；停止后还投；一次性 setTimeout 投完不再 arm（第 2 天起
// 没有）；setInterval(24h)（首日满 24 小时前一次也没有）。
it('[AC-B2-19a#32] start() 后每天给京东账号投递 1～2 次 jd_settle_remap（payload 只有 app_id、union_account_id），首日满 24 小时之前就投过，第 2、3 天照投，别的平台不投；stop() 后不再投、不留定时器', async () => {
  const ports = await productionPorts();
  vi.useFakeTimers();
  const { db } = storedDb();
  const w = workerOf(ports, db);
  withCredentials(w.runtime);
  // 不从整点起，免得「当日这个钟点」恰是启动时刻。
  w.clock.advanceMs(7 * MINUTE_MS);
  /** 按分钟推进：每步先拨注入时钟，定时器触发时读到的时刻不早于它到点的时刻。 */
  const pass = async (minutes: number): Promise<void> => {
    for (let i = 0; i < minutes; i += 1) {
      w.clock.advanceMs(MINUTE_MS);
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
    }
  };
  expect(w.sent(REMAP_JOB)).toEqual([]);
  const running = w.runtime.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const daily: number[] = [];
    let seen = 0;
    // 第 1 天只推进到满 24 小时之前一分钟；第 2、3 天各再推进 24 小时。
    for (const minutes of [DAY_MINUTES - 1, DAY_MINUTES, DAY_MINUTES]) {
      await pass(minutes);
      const total = w.sent(REMAP_JOB).length;
      daily.push(total - seen);
      seen = total;
    }
    for (const [index, sent] of daily.entries()) {
      expect(sent, `day ${String(index + 1)}`).toBeGreaterThanOrEqual(1);
      expect(sent, `day ${String(index + 1)}`).toBeLessThanOrEqual(2);
    }
    for (const payload of w.sent(REMAP_JOB)) {
      expect(payload).toEqual({ app_id: 'jd-sync-spec', union_account_id: ACCOUNT });
    }
  } finally {
    await running.stop();
  }
  expect(vi.getTimerCount()).toBe(0);
  const sent = w.sent(REMAP_JOB).length;
  await vi.advanceTimersByTimeAsync(2 * DAY_MINUTES * MINUTE_MS);
  expect(w.sent(REMAP_JOB)).toHaveLength(sent);
}, 300_000);
