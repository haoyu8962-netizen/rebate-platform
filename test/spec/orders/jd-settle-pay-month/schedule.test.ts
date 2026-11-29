// B2-19a · 日跑的投递（BR-FUND-02 细则第 1 点）：生产 worker 端口带 jdArchivedOrders 时，start() 之后一天内按启用的京东
// 联盟账号投递任务；停止后不留定时器。不带这个端口时不起（冻结的 [AC-B1-08t#24] 核对定时器数）。
// 不钉具体钟点与首次投递的时刻：一天内每个账号至少一次、至多两次（每分钟投一次、或只在满 24 小时后才投都不对）。
import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import { productionPorts, storedDb, withCredentials, workerOf } from '../jd-sync/kit.ts';
import { ACCOUNT, NOW } from '../rescan/kit.ts';

const REMAP_JOB = 'jd_settle_remap';
const DAY_MS = 86_400_000;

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

// 错实现：写了处理器没起定时器；每轮同步都投；给拼多多账号也投；停止后还投。
it('[AC-B2-19a#32] start() 后一天内给京东账号投递 1～2 次 jd_settle_remap（payload 只有 app_id、union_account_id），别的平台不投；stop() 后不再投、不留定时器', async () => {
  const ports = await productionPorts();
  vi.useFakeTimers();
  const { db } = storedDb();
  const w = workerOf(ports, db);
  withCredentials(w.runtime);
  expect(w.sent(REMAP_JOB)).toEqual([]);
  const running = w.runtime.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    const payloads = w.sent(REMAP_JOB);
    expect(payloads.length).toBeGreaterThanOrEqual(1);
    expect(payloads.length).toBeLessThanOrEqual(2);
    for (const payload of payloads) {
      expect(payload).toEqual({ app_id: 'jd-sync-spec', union_account_id: ACCOUNT });
    }
  } finally {
    await running.stop();
  }
  expect(vi.getTimerCount()).toBe(0);
  const sent = w.sent(REMAP_JOB).length;
  await vi.advanceTimersByTimeAsync(2 * DAY_MS);
  expect(w.sent(REMAP_JOB)).toHaveLength(sent);
}, 120_000);
