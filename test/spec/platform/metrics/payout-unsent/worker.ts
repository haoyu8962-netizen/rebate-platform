import { afterEach, expect, vi } from 'vitest';
import * as payout from '../../../../../apps/api/src/modules/payout/index.ts';
import * as platform from '../../../../../apps/api/src/modules/platform/index.ts';
import type { MetricsServerOptions } from '../../../../../apps/api/src/modules/platform/metrics/index.ts';
import { FUND_TABLES, mentions, numericRow, recordingDb } from '../../fund-metrics/kit.ts';
import { NOW, ROOT } from '../kit.ts';

export const FIRST = {
  over24h: { entry_app: 2 },
  jobs: { 'job-1': { appId: 'entry_app', createdAtSeconds: 1_800_000_000.125 } },
};
export const NEXT = {
  over24h: { entry_app: 3 },
  jobs: { 'job-2': { appId: 'entry_app', createdAtSeconds: 1_800_000_300 } },
};

const originalExitCode = process.exitCode;
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.exitCode = originalExitCode;
});

export async function workerFixture() {
  // Keep the real worker assembly and registry. Replace bootstrap, the database and the listener.
  const boot = (await import(new URL('apps/api/src/bootstrap.ts', ROOT).href)) as {
    createWorkerContext(...args: unknown[]): Promise<unknown>;
  };
  const { runEntry } = (await import(new URL('apps/api/src/entry.ts', ROOT).href)) as {
    runEntry(entry: 'worker'): Promise<void>;
  };
  const config = platform.loadConfig({ APP_ENV: 'test' });
  vi.spyOn(platform, 'loadConfig').mockReturnValue({
    ...config,
    metrics: { host: '127.0.0.1', port: 9464 },
  });
  const connections = platform.loadConnectionConfig('worker', {
    DATABASE_URL: 'postgres://couli_app@127.0.0.1:1/unused',
    REDIS_URL: 'redis://127.0.0.1:1',
  });
  vi.spyOn(platform, 'loadConnectionConfig').mockReturnValue(connections);
  vi.spyOn(platform, 'loadMaintConnectionConfig').mockReturnValue(null);
  const logger = platform.createRootLogger(
    { level: 'trace', entry: 'worker', appEnv: 'test' },
    { write: () => undefined },
  );
  vi.spyOn(platform, 'createRootLogger').mockReturnValue(logger);
  const clock = new platform.FixedClock(NOW);
  vi.spyOn(platform, 'clockFromConfig').mockReturnValue(clock);
  const queries: string[] = [];
  const db = recordingDb(queries, (query) => {
    if (mentions(query, 'order_sync_pending')) {
      return [numericRow('0', { reason: 'UNMAPPED_STATUS' })];
    }
    if (mentions(query, 'withdrawals') && /\breviewed_at\b/.test(query)) return [];
    return FUND_TABLES.some((table) => mentions(query, table)) ? [numericRow('0')] : [];
  });
  vi.spyOn(platform, 'createDbHandles').mockReturnValue({
    db,
    dbRead: null,
    close: async () => undefined,
  });
  const queue = { start: async () => undefined, stop: async () => undefined };
  vi.spyOn(boot, 'createWorkerContext').mockResolvedValue({
    get: (token: unknown) => (token === platform.JOB_QUEUE ? queue : null),
    close: async () => undefined,
  });
  vi.spyOn(platform, 'startWorkerServices').mockImplementation(async (parts) => {
    await parts.queue.start();
    return { stop: async () => parts.queue.stop() };
  });

  const overdue = vi
    .spyOn(payout, 'readPayoutUnsentOver24h')
    .mockResolvedValue({ over24h: FIRST.over24h });
  const resent = vi
    .spyOn(payout, 'readPayoutTransferResent')
    .mockResolvedValue({ jobs: FIRST.jobs });
  const startServer = vi
    .spyOn(platform, 'startMetricsServer')
    .mockImplementation(async ({ port }) => ({
      port,
      close: async () => undefined,
    }));

  const handlers = new Map<string, (...args: unknown[]) => void>();
  const originalOn = process.on.bind(process);
  vi.spyOn(process, 'on').mockImplementation((event, listener) => {
    if (event === 'SIGTERM' || event === 'SIGINT') {
      handlers.set(event, listener);
      return process;
    }
    return originalOn(event, listener);
  });
  // Advance the injected clock separately from timers so wall-clock caching fails the test.
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
    ],
  });
  return {
    overdue,
    resent,
    queries,
    clock,
    db,
    async start(): Promise<MetricsServerOptions['registry']> {
      await runEntry('worker');
      expect(process.exitCode, 'worker startup').toBe(originalExitCode);
      expect(startServer).toHaveBeenCalledTimes(1);
      queries.length = 0;
      return startServer.mock.calls[0]![0].registry;
    },
    async stop() {
      handlers.get('SIGTERM')?.('SIGTERM');
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}
