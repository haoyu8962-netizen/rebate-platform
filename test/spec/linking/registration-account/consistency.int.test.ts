import { randomUUID } from 'node:crypto';
import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { filings } from '../pdd-pid-filings/kit.ts';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { added, expectRefused } from '../shares/kit.ts';
import { setup, snapshot, source } from './accounts.ts';
import {
  boundPlatforms,
  changedPrice,
  platforms,
  registered,
  routes,
  run,
  sentPid,
  success,
} from './requests.ts';
import { rebindDuringRead, rotation } from './rotation.ts';

const env = environment({ createTestDatabase, acquireTestRedis });

it.each(platforms)(
  '[AC-B1-06zt#7] %s 本人旧卡换位后变价，续期链接登记本次转链的新位',
  async (platform) => {
    const f = await setup(env, platform, 'active', true);
    const link = await changedPrice(f, (await source(f)).link);
    snapshot(link, f.uid, f.a.pid);
    const next = await f.replace();
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(data.price_changed).toBe(true);
      expect(data.new_link_id).toEqual(expect.any(String));
      expect(data.new_link_id).not.toBe(link.link_id);
      const pid = sentPid(f, data);
      expect(pid).toBe(next);
      expect(await stored(f.db, link.link_id)).toEqual(link);
      snapshot(await stored(f.db, data.new_link_id!), f.uid, pid);
    });
  },
  60_000,
);

it.each(platforms)(
  '[AC-B1-06zt#8] %s 三秒内两次打开已变价的本人卡，中间换位，每次续期都与转链一致',
  async (platform) => {
    const f = await setup(env, platform, 'active', true);
    const link = await changedPrice(f, (await source(f)).link);
    snapshot(link, f.uid, f.a.pid);
    await run(f, 'open', link, async (send) => {
      const start = f.clock.now().getTime();
      const issued: { id: string; pid: string }[] = [];
      for (const turn of [1, 2]) {
        const current = turn === 1 ? f.a.pid : await f.replace();
        const before = await f.links();
        const key = randomUUID();
        let response = await send({ key });
        expect(f.clock.now().getTime() - start).toBeLessThan(3000);
        if (turn === 2 && response.statusCode !== 200) {
          await expectRefused(response, 503, 50303);
          expect(await f.links()).toEqual(before);
          expect((await f.logs('open')).at(-1)).toMatchObject({ result_code: 50303, pid: f.a.pid });
          f.clock.advanceMs(3001);
          response = await send({ key });
        }
        const data = await success('open', response);
        expect(data.price_changed).toBe(true);
        expect(data.new_link_id).toEqual(expect.any(String));
        expect(data.new_link_id).not.toBe(link.link_id);
        const rows = added(before, await f.links());
        expect(rows.map((row) => row.link_id)).toContain(data.new_link_id);
        const pid = sentPid(f, data);
        expect(pid).toBe(current);
        snapshot(await stored(f.db, data.new_link_id!), f.uid, pid);
        issued.push({ id: data.new_link_id!, pid });
      }
      for (const { id, pid } of issued) snapshot(await stored(f.db, id), f.uid, pid);
      expect(await stored(f.db, link.link_id)).toEqual(link);
    });
  },
  60_000,
);

it.each(boundPlatforms.flatMap((platform) => routes.map((route) => ({ platform, route }))))(
  '[AC-B1-06zt#9] $platform $route 途中换位，登记与转链一致或回滚并允许同键重试',
  async ({ platform, route }) => {
    await rotation(env, platform, route);
  },
  60_000,
);

it.each(boundPlatforms.flatMap((platform) => routes.map((route) => ({ platform, route }))))(
  '[AC-B1-06zt#29] $platform $route 途中从 B 换绑到 A，登记与转链一致或回滚，后续使用 A',
  async ({ platform, route }) => {
    const f = await setup(env, platform);
    const { link } = await source(f, route === 'open');
    const before = await f.links();
    const tenant = { db: f.db, appId: f.appId, accountId: f.a.union_account_id };
    const priorFilings = await filings(tenant);
    const key = randomUUID();
    await run(f, route, link, async (send) => {
      const first = await rebindDuringRead(f, send, key);
      if (first.statusCode === 200) {
        const pid = await registered(f, route, first, before, [f.a.pid, f.b.pid]);
        expect(await f.logs(route)).toMatchObject([{ result_code: 0, pid }]);
      } else {
        await expectRefused(first, 503, 50303);
        expect(await f.links()).toEqual(before);
        expect(await filings(tenant)).toEqual(priorFilings);
        const keys = await f.db
          .selectFrom('idempotency_keys')
          .select('key')
          .where('app_id', '=', f.appId)
          .where('key', '=', key)
          .execute();
        expect(keys).toEqual([]);
        expect(await f.logs(route)).toMatchObject([{ result_code: 50303 }]);
        await registered(f, route, await send({ key }), before, [f.a.pid]);
      }

      const previous = await f.links();
      const fresh = await send({ key: randomUUID(), installed: 'true' });
      await registered(f, route, fresh, previous, [f.a.pid]);
      if (platform === 'pdd') {
        expect(await filings(tenant)).toContainEqual(
          expect.objectContaining({
            user_id: f.uid,
            union_account_id: f.a.union_account_id,
            pid: f.a.pid,
          }),
        );
      }
      expect(await stored(f.db, link.link_id)).toEqual(link);
    });
  },
  60_000,
);

it.each(boundPlatforms)(
  '[AC-B1-06zt#30] %s 打开他人已变价的链接，本人新登记和续期两条链接都使用实际转链的 B 位',
  async (platform) => {
    const f = await setup(env, platform);
    const original = await source(f, true);
    const link = await changedPrice(f, original.link);
    snapshot(link, original.owner.uid, f.a.pid);
    const before = await f.links();
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(data.price_changed).toBe(true);
      const pid = sentPid(f, data);
      expect(pid).toBe(f.b.pid);
      expect(await stored(f.db, link.link_id)).toEqual(link);
      const rows = added(before, await f.links());
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.link_id === data.new_link_id)).toMatchObject({
        quoted_final_price_fen: original.link.quoted_final_price_fen,
      });
      expect(rows.find((row) => row.link_id !== data.new_link_id)).toMatchObject({
        quoted_final_price_fen: link.quoted_final_price_fen,
      });
      for (const row of rows) snapshot(row, f.uid, pid);
    });
  },
  60_000,
);
