import { expect, it } from 'vitest';
import { fixture, useHarness } from '../../admin/auth/kit.ts';
import {
  REQUIRED,
  appId,
  seedConfig,
  success as config,
  type Values,
} from '../../content/config/kit.ts';
import { PLATFORMS } from '../convert-off-reason/kit.ts';
import { compose, failure, setup, success } from '../open-taobao/kit.ts';

const h = useHarness();

// 每行同时用于 /v1/config 和 open。只有 undefined 表示不写该键。
const cases = [
  [false, 'maintenance', 'maintenance'],
  [false, undefined, 'not_launched'],
  [null, 'maintenance', 'maintenance'],
  [1, undefined, 'not_launched'],
  ['true', 'maintenance', 'maintenance'],
  ['off', undefined, 'not_launched'],
  [{ enabled: true }, 'maintenance', 'maintenance'],
  [true, 'maintenance', 'on'],
  ['on', 'maintenance', 'on'],
  [undefined, 'maintenance', 'on'],
  [undefined, undefined, 'on'],
] as const;

it.each(PLATFORMS)(
  '[AC-B1-06zz#3] %s 同一配置下打开与 /v1/config 一致，只有缺行才默认开，维护原因不能单独暂停',
  async (platform) => {
    const { app } = await fixture(h, { entry: 'api' });
    const key = `convert.enabled.${platform}`;
    for (const [value, reason, expected] of cases) {
      const values: Values = { ...REQUIRED };
      if (value !== undefined) values[key] = value;
      if (reason !== undefined) values[`convert.off_reason.${platform}`] = reason;
      const id = appId();
      await seedConfig(h.db, id, values);
      const f = await setup(h.db, 'detail', platform);
      if (platform === 'taobao') await f.bind('active');
      f.f.config.delete(key);
      // open 夹具的应用编号超过 HTTP 头的 32 字符上限，两端读同一组配置行。
      const open = compose(f, {
        config: {
          configValue: (tenant, name) =>
            f.options.config.configValue(tenant === f.appId ? id : tenant, name),
        },
      });
      const result = await open(f.request({ client: platform === 'taobao' ? 'ios' : 'h5' }));
      const status = (await config(app, id)).features.platform_status[platform];
      expect(status, JSON.stringify({ value, reason })).toBe(expected);
      if (expected === 'on') {
        expect(success(result).jump.primary).toMatchObject({ type: expect.any(String) });
      } else {
        await failure(result, f, 50301, 503);
        expect(result.envelope.data).toEqual({ platform, reason: status });
        expect(f.convert).not.toHaveBeenCalled();
        expect(f.f.fetch).not.toHaveBeenCalled();
      }
    }
  },
  120_000,
);

it.each(PLATFORMS)(
  '[AC-B1-06zz#10] %s 缺行默认开仍受生产跳转路径限制，未验证时返回 50301',
  async (platform) => {
    const f = await setup(h.db, 'detail', platform);
    if (platform === 'taobao') await f.bind('active');
    f.f.config.delete(`convert.enabled.${platform}`);
    const client = platform === 'taobao' ? 'ios' : 'h5';
    // 只模拟路径准入条件，仍使用测试库与演示适配器。
    const restricted = compose(f, {
      appEnv: 'prod',
      environment: { ...f.options.environment, appEnv: 'prod', verifiedPaths: {} },
    });
    await failure(await restricted(f.request({ client })), f, 50301, 503);
    expect(f.convert).not.toHaveBeenCalled();
    const result = await compose(f)(f.request({ client }));
    expect(success(result).jump.primary).toHaveProperty('type');
  },
  60_000,
);
