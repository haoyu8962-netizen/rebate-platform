import { expect, it } from 'vitest';
import { appValues } from '../recon-mismatch/kit.ts';
import { OVERDUE, expectJobs, expectReadOnly } from './kit.ts';
import { FIRST, NEXT, workerFixture } from './worker.ts';

it('[AC-B2-09zr#3] worker 抓取时才用本入口的库和时钟读两个指标，满 5 分钟才更新，全程只读', async () => {
  const f = await workerFixture();
  try {
    const registry = await f.start();
    const ports = [f.overdue, f.resent];
    for (const port of ports) expect(port).not.toHaveBeenCalled();

    const first = await registry.render();
    expect(appValues(first, OVERDUE)).toEqual(FIRST.over24h);
    expectJobs(first, FIRST);
    for (const port of ports) expect(port).toHaveBeenCalledTimes(1);
    f.overdue.mockResolvedValue({ over24h: NEXT.over24h });
    f.resent.mockResolvedValue({ jobs: NEXT.jobs });
    for (const elapsed of [0, 299_999]) {
      f.clock.advanceMs(elapsed);
      const cached = await registry.render();
      expect(appValues(cached, OVERDUE)).toEqual(FIRST.over24h);
      expectJobs(cached, FIRST);
      for (const port of ports) expect(port).toHaveBeenCalledTimes(1);
    }

    f.clock.advanceMs(1);
    const next = await registry.render();
    expect(appValues(next, OVERDUE)).toEqual(NEXT.over24h);
    expectJobs(next, NEXT);
    for (const port of ports) {
      expect(port).toHaveBeenCalledTimes(2);
      for (const [db, clock] of port.mock.calls) {
        expect(db).toBe(f.db);
        expect(clock).toBe(f.clock);
      }
    }
    expectReadOnly(f.queries);
  } finally {
    await f.stop();
  }
}, 30_000);
