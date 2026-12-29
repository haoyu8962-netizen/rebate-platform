import { createTestDatabase } from '@couli/db/testing';
import { expect, it } from 'vitest';
import { seedConfig } from '../../content/config/kit.ts';
import { databaseFixture, failure, fixture, service, success } from '../convert/kit.ts';
import { PLATFORMS, storeSwitch } from '../convert-off-reason/kit.ts';
import { compose, failure as refused, setup, success as opened } from '../open-taobao/kit.ts';
import { failedRead } from './switch-reader.ts';

const database = databaseFixture(createTestDatabase);

it.each(PLATFORMS)(
  '[AC-B1-06zz#4] %s convert 明确关闭或非法值不转链，true、on 或没有配置时生成可跳转结果',
  async (platform) => {
    const key = `convert.enabled.${platform}`;
    for (const value of [false, null, 1, 'true', 'off', {}, true, 'on', undefined]) {
      const f = await fixture(database(), platform);
      f.f.config.delete(key);
      if (value !== undefined) await seedConfig(f.db, f.appId, { [key]: value });
      await storeSwitch(f.db, f.appId, platform, undefined, 'maintenance');
      const result = await service(f).convert(f.request());
      if (value === true || value === 'on' || value === undefined) {
        const data = await success(result, f);
        expect(data.jump.primary).toMatchObject({ type: expect.any(String) });
      } else {
        await failure(result, f, 50301, 503);
        expect(result.envelope.data).toEqual({ platform, reason: 'maintenance' });
      }
    }
  },
  120_000,
);

it.each(PLATFORMS)(
  '[AC-B1-06zz#5] %s open 和 convert 读取开关失败均无跳转，正常读到缺行时可打开',
  async (platform) => {
    const key = `convert.enabled.${platform}`;
    const client = platform === 'taobao' ? 'ios' : 'h5';
    const c = await fixture(database(), platform);
    c.f.config.delete(key);
    const { config } = failedRead(c.options.config, platform);
    const convert = service({ ...c, options: { ...c.options, config } });
    await failure(await convert.convert(c.request()), c, 50303, 503);

    const f = await setup(database(), 'detail', platform);
    f.f.config.delete(key);
    if (platform === 'taobao') await f.bind('active');
    const open = compose(f, { config: failedRead(f.options.config, platform).config });
    await refused(await open(f.request({ client })), f, 50303, 503);
    expect(f.convert).not.toHaveBeenCalled();
    expect(f.f.fetch).not.toHaveBeenCalled();
    const result = await compose(f)(f.request({ client }));
    expect(opened(result).jump.primary).toHaveProperty('type');
  },
  60_000,
);
