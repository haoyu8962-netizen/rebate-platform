import { expect, it, vi } from 'vitest';
import type {
  PayoutTransferResent,
  PayoutUnsentOver24h,
} from '../../../../../apps/api/src/modules/payout/index.ts';
import { createMetricsRegistry } from '../../../../../apps/api/src/modules/platform/metrics/index.ts';
import { families } from '../kit.ts';
import { appValues, expectAbsent } from '../recon-mismatch/kit.ts';
import { OVERDUE, RESENT, expectJobs } from './kit.ts';

const OTHERS = ['api', 'stream', 'admin', 'payout'] as const;

it('[AC-B2-09zr#1] 仅 worker 按 app_id 导出满 24 小时的张数，空快照清除样本', async () => {
  const first = { over24h: { alpha: 2, beta: 5 } };
  const collectUnsentOver24h = vi
    .fn<() => Promise<PayoutUnsentOver24h>>()
    .mockResolvedValueOnce(first)
    .mockResolvedValue({ over24h: {} });
  for (const entry of OTHERS) {
    const registry = createMetricsRegistry({ entry, collectUnsentOver24h });
    expectAbsent(await registry.render(), [OVERDUE]);
  }
  const worker = createMetricsRegistry({ entry: 'worker', collectUnsentOver24h });
  expect(collectUnsentOver24h).not.toHaveBeenCalled();
  const text = await worker.render();
  expect(families(text).get(OVERDUE)).toBe('gauge');
  expect(appValues(text, OVERDUE)).toEqual(first.over24h);
  expect(appValues(await worker.render(), OVERDUE)).toEqual({});
  expect(collectUnsentOver24h).toHaveBeenCalledTimes(2);
});

it('[AC-B2-09zr#2] 仅 worker 按 app_id 和 job_id 逐次导出补投秒数，同一应用不合并，空快照不留样本', async () => {
  const first = {
    jobs: {
      'job-a': { appId: 'alpha', createdAtSeconds: 1_800_000_000.125 },
      'job-b': { appId: 'alpha', createdAtSeconds: 1_800_000_000.125 },
      'job-c': { appId: 'beta', createdAtSeconds: 1_800_000_012 },
    },
  };
  const collectTransferResent = vi
    .fn<() => Promise<PayoutTransferResent>>()
    .mockResolvedValueOnce(first)
    .mockResolvedValue({ jobs: {} });
  for (const entry of OTHERS) {
    const registry = createMetricsRegistry({ entry, collectTransferResent });
    expectAbsent(await registry.render(), [RESENT]);
  }
  const worker = createMetricsRegistry({ entry: 'worker', collectTransferResent });
  expect(collectTransferResent).not.toHaveBeenCalled();
  const text = await worker.render();
  expect(families(text).get(RESENT)).toBe('gauge');
  expectJobs(text, first);
  expectJobs(await worker.render(), { jobs: {} });
  expect(collectTransferResent).toHaveBeenCalledTimes(2);
});
