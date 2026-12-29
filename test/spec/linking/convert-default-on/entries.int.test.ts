import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createActivityOpen } from '../../../../apps/api/src/modules/linking/application/activity-open.ts';
import { loadLinkOpenApps } from '../../../../apps/api/src/modules/linking/infra/apps-json.ts';
import { PLATFORMS, type Platform } from '../convert-off-reason/kit.ts';
import { settled } from '../open-jdpdd/kit.ts';
import { databaseFixture, memoryCache } from '../open-requote/kit.ts';
import {
  SHOP,
  TRACE,
  compose,
  noAuthState,
  refusal,
  setup,
  shopJump,
  shopLink,
  untouched,
} from '../shop-open/kit.ts';
import { failedRead } from './switch-reader.ts';

const database = databaseFixture(createTestDatabase);

it('[AC-B1-06zz#6] 淘宝进店转链开关缺行时未绑定仍发授权，已绑定能进店，进店开关仍须单独开启', async () => {
  const key = 'convert.enabled.taobao';
  for (const value of [false, null, 'true']) {
    const f = await setup(database());
    await f.bind('unbound');
    f.config.set(key, value);
    const result = await compose(f)();
    await refusal(result, f, 50301, 503);
    await noAuthState(result, f);
    untouched(f);
  }

  const f = await setup(database());
  await f.bind('active');
  f.config.delete(key);
  f.config.delete('shop.entry.enabled.taobao');
  const disabled = await compose(f)();
  await refusal(disabled, f, 30146);
  expect(disabled.envelope.data).toMatchObject({ reason: 'shop_entry_disabled' });
  f.config.set('shop.entry.enabled.taobao', true);
  const { config, error } = failedRead(f.options.config, 'taobao');
  const failed = await settled(compose(f, { config }));
  if ('rejected' in failed) expect(failed.rejected).toBe(error);
  else {
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(failed.envelope.data ?? {}).not.toHaveProperty('jump');
  }
  untouched(f);

  const unbound = await setup(database());
  await unbound.bind('unbound');
  unbound.config.delete(key);
  const auth = await compose(unbound)();
  await refusal(auth, unbound, 30101);
  expect(auth.envelope.data).toMatchObject({
    auth_url: expect.any(String),
    state: expect.any(String),
  });
  expect(await unbound.sessions()).toHaveLength(1);
  untouched(unbound);

  f.config.set('convert.off_reason.taobao', 'maintenance');
  shopJump(await compose(f)(), shopLink(SHOP.shopRef, 'rel-A'));
  expect(f.convertShop).toHaveBeenCalledTimes(1);
}, 60_000);

// 活动用例复用进店的用户、绑定与推广位，只补会场和演示转链。
async function venue(platform: Platform) {
  const f = await setup(database(), platform);
  if (platform !== 'jd') await f.bind('active');
  const campaignId = randomUUID();
  const targets = {
    taobao: '90071992547409937',
    jd: 'https://pro.m.jd.com/synthetic',
    pdd: 'tmc:3456',
  };
  const urls = {
    taobao: 'https://s.click.taobao.com/synthetic',
    jd: 'https://union-click.jd.com/synthetic',
    pdd: 'https://mobile.yangkeduo.com/synthetic',
  };
  const convertActivity = vi.fn(async () => ({ url: urls[platform] }));
  const adapter = {
    ...f.adapter,
    convertActivity,
    queryPddAuthority: async () => ({ authorized: true }),
  };
  const open = (config = f.options.config) =>
    createActivityOpen({
      ...f.options,
      config,
      registry: { get: () => adapter },
      cache: memoryCache(),
      environment: { appEnv: 'test', apps: loadLinkOpenApps(), verifiedPaths: {} },
      attrCodes: { attrCode: async () => 'shop0001' },
      campaignOf: async () => ({
        campaignId,
        platform,
        targetRef: targets[platform],
        startAt: null,
        endAt: null,
      }),
    }).open({
      campaignId,
      idempotencyKey: randomUUID(),
      traceId: TRACE,
      client: 'ios',
      body: { installed: 'unknown' },
    });
  return { f, open, convertActivity };
}

it.each(PLATFORMS)(
  '[AC-B1-06zz#7] %s 会场入口单独默认关，入口开启后转链只在缺行时取默认开，读取失败不给跳转',
  async (platform) => {
    const { f, open, convertActivity } = await venue(platform);
    const key = `convert.enabled.${platform}`;
    f.config.delete(key);
    expect(await open()).toMatchObject({
      envelope: { code: 30149, data: { reason: 'open_disabled' } },
    });
    f.config.set(`campaign.open.enabled.${platform}`, true);
    f.config.set(`convert.off_reason.${platform}`, 'maintenance');
    for (const value of [false, null, 'true']) {
      f.config.set(key, value);
      expect(await open()).toMatchObject({
        status: 503,
        envelope: { code: 50301, data: { platform, reason: 'maintenance' } },
      });
    }
    f.config.delete(key);
    const failed = await open(failedRead(f.options.config, platform).config);
    expect(failed).toMatchObject({ status: 503, envelope: { code: 50303 } });
    expect(failed.envelope.data ?? {}).not.toHaveProperty('jump');
    expect(convertActivity).not.toHaveBeenCalled();
    expect((await f.footprint()).links).toEqual([]);
    expect(await open()).toMatchObject({
      status: 200,
      envelope: { code: 0, data: { jump: { primary: expect.any(Object) } } },
    });
    expect(convertActivity).toHaveBeenCalledTimes(1);
  },
  60_000,
);

it('[AC-B1-06zz#11] 淘宝进店在生产环境未登记跳转路径时拒绝授权和跳转，转链开关关闭时优先返回关闭原因', async () => {
  const key = 'convert.enabled.taobao';
  for (const client of ['ios', 'h5'] as const) {
    for (const enabled of [true, undefined]) {
      const f = await setup(database());
      await f.bind('active');
      if (enabled === undefined) f.config.delete(key);
      else f.config.set(key, enabled);
      f.config.set('convert.off_reason.taobao', 'maintenance');

      const prod = compose(f, { appEnv: 'prod' });
      const expectBlocked = async (cause: 'path' | 'switch') => {
        const result = await prod(f.request({ client }));
        await refusal(result, f, 50301, 503);
        const data = result.envelope.data;
        if (cause === 'switch') {
          expect(data).toEqual({ platform: 'taobao', reason: 'maintenance' });
        } else {
          expect(data ?? {}).not.toHaveProperty('platform');
          expect(data ?? {}).not.toHaveProperty('reason');
        }
        await noAuthState(result, f);
        untouched(f);
      };
      await expectBlocked('path');

      // 同一用户、店铺和端在测试环境可以进店。换幂等键确认跳转可复用，再回生产环境。
      const open = compose(f);
      const first = await open(f.request({ client }));
      expect(first).toMatchObject({
        status: 200,
        envelope: {
          code: 0,
          data: { jump: { primary: { value: shopLink(SHOP.shopRef, 'rel-A') } } },
        },
      });
      expect(await open(f.request({ client }))).toEqual(first);
      expect(f.convertShop).toHaveBeenCalledTimes(1);
      f.shopOf.mockClear();
      f.convertShop.mockClear();
      await expectBlocked('path');

      await f.setBinding('unbound');
      await expectBlocked('path');
      f.config.set(key, false);
      await expectBlocked('switch');
    }
  }
}, 60_000);
