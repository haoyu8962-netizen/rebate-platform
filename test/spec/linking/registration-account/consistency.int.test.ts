import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { expectRefused } from '../shares/kit.ts';
import { setup, snapshot, source } from './accounts.ts';
import {
  boundPlatforms,
  changedPrice,
  platforms,
  routes,
  run,
  sentPid,
  success,
} from './requests.ts';
import { rotation } from './rotation.ts';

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
        const response = await send();
        expect(f.clock.now().getTime() - start).toBeLessThan(3000);
        if (response.statusCode !== 200) {
          await expectRefused(response, 503, 50303);
          expect(await f.links()).toEqual(before);
          expect((await f.logs('open')).at(-1)).toMatchObject({ result_code: 50303, pid: f.a.pid });
          continue;
        }
        const data = await success('open', response);
        expect(data.price_changed).toBe(true);
        expect(data.new_link_id).toEqual(expect.any(String));
        expect(data.new_link_id).not.toBe(link.link_id);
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
