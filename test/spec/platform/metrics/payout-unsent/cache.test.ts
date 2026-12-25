import { expect, it } from 'vitest';
import { appValues } from '../recon-mismatch/kit.ts';
import { OVERDUE, expectJobs } from './kit.ts';
import { FIRST, NEXT, workerFixture } from './worker.ts';

it.each(['overdue', 'resent'] as const)(
  '[AC-B2-09zr#11] worker 的 %s 读取失败使整次抓取失败，立即重读，不回退到过期值',
  async (name) => {
    const f = await workerFixture();
    try {
      const registry = await f.start();
      const port = f[name];
      const failure = new Error(`${name} unavailable`);
      port.mockRejectedValueOnce(failure);
      expect(await registry.render().catch((e: unknown) => e)).toBe(failure);
      const first = await registry.render();
      expect(appValues(first, OVERDUE)).toEqual(FIRST.over24h);
      expectJobs(first, FIRST);
      expect(port).toHaveBeenCalledTimes(2);

      f.clock.advanceMs(300_000);
      f.overdue.mockResolvedValue({ over24h: NEXT.over24h });
      f.resent.mockResolvedValue({ jobs: NEXT.jobs });
      port.mockRejectedValueOnce(failure);
      expect(await registry.render().catch((e: unknown) => e)).toBe(failure);
      const next = await registry.render();
      expect(appValues(next, OVERDUE)).toEqual(NEXT.over24h);
      expectJobs(next, NEXT);
      expect(port).toHaveBeenCalledTimes(4);
    } finally {
      await f.stop();
    }
  },
  30_000,
);
