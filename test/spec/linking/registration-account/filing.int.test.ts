import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { DemoUnionAdapter } from '../../../../apps/api/src/modules/union/index.ts';
import { filings } from '../pdd-pid-filings/kit.ts';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { within } from '../share-filing-and-connections/deadline.ts';
import { added, expectRefused } from '../shares/kit.ts';
import { setup, snapshot, source } from './accounts.ts';
import { routes, run, sentPid, success } from './requests.ts';

const env = environment({ createTestDatabase, acquireTestRedis });

it.each(routes.flatMap((route) => [true, false].map((authorized) => ({ route, authorized }))))(
  '[AC-B1-06zt#10] 拼多多 $route 查询 A 时并发绑定 B，回滚后重新查询 B，备案结果 $authorized',
  async ({ route, authorized }) => {
    const f = await setup(env, 'pdd', 'absent');
    const { link } = await source(f);
    snapshot(link, f.uid, f.a.pid);
    const before = await f.links();
    const tenant = { db: f.db, appId: f.appId, accountId: f.b.union_account_id };
    const active = [{ status: 'active', union_account_id: tenant.accountId }];
    expect(await filings(tenant)).toEqual([]);
    const query = vi.mocked(DemoUnionAdapter.prototype.queryPddAuthority);
    const original = query.getMockImplementation()!;
    const asked: string[] = [];
    let committed = false;
    query.mockImplementation(async (identity) => {
      asked.push(identity.claims.promotionSlot);
      if (asked.length === 1) {
        await within(f.bind('active'));
        committed = true;
        return { authorized: true };
      }
      return { authorized };
    });
    try {
      await run(f, route, link, async (send) => {
        const first = await send();
        expect(asked).toEqual([f.a.pid]);
        expect(committed).toBe(true);
        expect(await f.bindings()).toEqual(active);
        await expectRefused(first, 503, 50303);
        expect(env.h.converts()).toEqual([]);
        expect(await f.links()).toEqual(before);
        expect(await filings(tenant)).toEqual([]);
        expect(await f.logs(route)).toMatchObject([{ result_code: 50303, pid: f.a.pid }]);

        const second = await send();
        expect(asked).toEqual([f.a.pid, f.b.pid]);
        expect(await f.bindings()).toEqual(active);
        expect(await stored(f.db, link.link_id)).toEqual(link);
        const rows = added(before, await f.links());
        if (!authorized) {
          await expectRefused(second, 422, 30111);
          expect(env.h.converts()).toEqual([]);
          expect(await filings(tenant)).toEqual([]);
        } else {
          const data = await success(route, second);
          expect(sentPid(f, data)).toBe(f.b.pid);
          expect(await filings(tenant)).toMatchObject([
            { user_id: f.uid, pid: f.b.pid, union_account_id: tenant.accountId },
          ]);
          if (route === 'convert') expect(rows.map((row) => row.link_id)).toEqual([data.link_id]);
        }
        if (route === 'convert') {
          expect(rows).toHaveLength(1);
          snapshot(rows[0]!, f.uid, f.b.pid);
        } else {
          expect(rows).toEqual([]);
        }
      });
    } finally {
      query.mockImplementation(original);
    }
  },
  60_000,
);
