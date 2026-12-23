import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { filings } from '../pdd-pid-filings/kit.ts';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { added, expectRefused } from '../shares/kit.ts';
import { setup, snapshot, source } from './accounts.ts';
import { registered, routes, run, sentPid, success } from './requests.ts';
import { activateAAfterB } from './self-buy.ts';

const env = environment({ createTestDatabase, acquireTestRedis });
const states = ['absent', 'released'] as const;

it.each(states)(
  '[AC-B1-06zt#32] 对照 淘宝 %s 时搜索卡和 convert 返回 30101 后保留的链接均登记 B 的自购位',
  async (status) => {
    const f = await setup(env, 'taobao', status);
    await activateAAfterB(f);
    const { link } = await source(f);
    snapshot(link, f.uid, f.b.pid);
    const before = await f.links();
    await run(f, 'convert', link, async (send) => {
      await expectRefused(await send(), 422, 30101);
      const rows = added(before, await f.links());
      expect(rows).toHaveLength(1);
      snapshot(rows[0]!, f.uid, f.b.pid);
    });
  },
  60_000,
);

it.each(states.flatMap((status) => routes.map((route) => ({ status, route }))))(
  '[AC-B1-06zt#32] 对照 拼多多 $status 时搜索卡登记 B 的自购位，$route 备案和转链也用 B 的位',
  async ({ status, route }) => {
    const f = await setup(env, 'pdd', status);
    await activateAAfterB(f);
    const { link } = await source(f);
    snapshot(link, f.uid, f.b.pid);
    const before = await f.links();
    await run(f, route, link, async (send) => {
      const response = await send();
      if (route === 'convert') {
        await registered(f, route, response, before, [f.b.pid]);
      } else {
        const data = await success(route, response);
        expect(sentPid(f, data)).toBe(f.b.pid);
        snapshot(await stored(f.db, link.link_id), f.uid, f.b.pid);
      }
      const tenant = { db: f.db, appId: f.appId, accountId: f.b.union_account_id };
      expect(await filings(tenant)).toMatchObject([
        { user_id: f.uid, union_account_id: tenant.accountId, pid: f.b.pid },
      ]);
    });
  },
  60_000,
);

it('[AC-B1-06zt#33] 对照 拼多多 B 的绑定已释放，搜索卡登记最早启用的 A 自购位', async () => {
  const f = await setup(env, 'pdd', 'released');
  snapshot((await source(f)).link, f.uid, f.a.pid);
}, 60_000);
