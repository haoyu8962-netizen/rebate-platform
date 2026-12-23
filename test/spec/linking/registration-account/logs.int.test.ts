import { acquireTestRedis, createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import { stored } from '../register/kit.ts';
import { environment } from '../share-filing-and-connections/app.ts';
import { register, setup, snapshot, source } from './accounts.ts';
import { boundPlatforms, platforms, run, sentPid, success } from './requests.ts';

const env = environment({ createTestDatabase, acquireTestRedis });

it.each(platforms)(
  '[AC-B1-06zt#11] %s 本人旧卡换位后打开，原卡不改，open 日志记新位',
  async (platform) => {
    const f = await setup(env, platform, 'active', true);
    const { link } = await source(f);
    snapshot(link, f.uid, f.a.pid);
    const next = await f.replace();
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send());
      expect(data.new_link_id).toBeNull();
      expect(sentPid(f, data)).toBe(next);
      expect(await stored(f.db, link.link_id)).toEqual(link);
      expect(await f.logs('open')).toMatchObject([
        { link_id: link.link_id, result_code: 0, pid: next, pid_scene: 'self_buy' },
      ]);
    });
  },
  60_000,
);

it.each(boundPlatforms)(
  '[AC-B1-06zt#12] %s convert 成功日志记实际发出的 B 位',
  async (platform) => {
    const f = await setup(env, platform);
    const { link } = await source(f);
    await run(f, 'convert', link, async (send) => {
      const data = await success('convert', await send());
      expect(sentPid(f, data)).toBe(f.b.pid);
      expect(await f.logs('convert')).toMatchObject([
        { link_id: data.link_id, pid: f.b.pid, pid_scene: 'self_buy', result_code: 0 },
      ]);
    });
  },
  60_000,
);

it('[AC-B1-06zt#13] 本人淘宝 Agent 卡无返利购买，日志记实际自购位和 self_buy', async () => {
  const f = await setup(env, 'taobao', 'active', true);
  const agent = await f.addSlot(f.a.union_account_id, 'agent');
  expect(agent.pid).not.toBe(f.a.pid);
  const link = await register(f, 'agent');
  snapshot(link, f.uid, agent.pid, 'agent');
  const before = await f.links();
  await run(f, 'open', link, async (send) => {
    const data = await success('open', await send({ noRebate: true }));
    expect(sentPid(f, data)).toBe(f.a.pid);
    expect(await f.links()).toEqual(before);
    expect(await f.logs('open')).toMatchObject([
      { result_code: 0, no_rebate: true, pid: f.a.pid, pid_scene: 'self_buy' },
    ]);
  });
}, 60_000);

it.each(boundPlatforms)(
  '[AC-B1-06zt#14] %s 无返利打开他人的链接，日志记打开者账号的实际自购位',
  async (platform) => {
    const f = await setup(env, platform);
    const { owner, link } = await source(f, true);
    snapshot(link, owner.uid, f.a.pid);
    const before = await f.links();
    await run(f, 'open', link, async (send) => {
      const data = await success('open', await send({ noRebate: true }));
      expect(sentPid(f, data)).toBe(f.b.pid);
      expect(await f.links()).toEqual(before);
      expect(await f.logs('open')).toMatchObject([
        { result_code: 0, no_rebate: true, pid: f.b.pid, pid_scene: 'self_buy' },
      ]);
    });
  },
  60_000,
);

it('[AC-B1-06zt#15] 无返利转链失败改跳普通商品页，日志推广位留空、场景 self_buy', async () => {
  const f = await setup(env, 'pdd', 'active', true);
  const { link } = await source(f);
  snapshot(link, f.uid, f.a.pid);
  expect(link.product_key).toMatch(/^pdd:\d+$/);
  env.h.failConvert(new UnionError('upstream_rejected', 'synthetic failure', 'pdd'));
  await run(f, 'open', link, async (send) => {
    const data = await success('open', await send({ noRebate: true }));
    expect(env.h.converts()).toMatchObject([{ result: null }]);
    expect(data.jump.primary).toMatchObject({
      type: 'h5',
      value: `https://mobile.yangkeduo.com/goods.html?goods_id=${link.product_key!.slice(4)}`,
    });
    expect(await f.logs('open')).toMatchObject([
      { result_code: 0, no_rebate: true, pid: null, pid_scene: 'self_buy' },
    ]);
  });
}, 60_000);
