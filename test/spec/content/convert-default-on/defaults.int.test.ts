import { expect, it } from 'vitest';
import { killSwitchDescriptor } from '../../../../apps/api/src/modules/content/domain/kill-switch.ts';
import { switchSpecOf } from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';
import { fixture, useHarness } from '../../admin/auth/kit.ts';
import { listAll, seedSwitch, setup } from '../kill-switches/kit.ts';
import { REQUIRED, appId, seedConfig, success } from '../config/kit.ts';

const h = useHarness();
const active = ['taobao', 'jd', 'pdd'];
const others = ['meituan', 'vip', 'douyin', 'eleme', 'kuaishou', 'suning'];

it('[AC-B1-06zz#1] 登记与后台列表只给淘京拼转链默认开，实际设置与默认值分开显示', async () => {
  const f = await setup(h);
  // 名单外的平台有存储行才会出现在列表，特意存与默认值相反的值。
  for (const platform of others) {
    await seedSwitch(h, f.appId, `convert.enabled.${platform}`, true, 2);
  }
  await seedSwitch(h, f.appId, 'convert.enabled.jd', false, 3);
  const rows = new Map((await listAll(f, f.token)).map((row) => [row.key, row]));
  for (const platform of [...active, ...others]) {
    const key = `convert.enabled.${platform}`;
    const enabled = active.includes(platform);
    expect(killSwitchDescriptor(key)?.default, key).toBe(enabled);
    expect(rows.get(key), key).toMatchObject({ default: enabled });
    for (const prefix of ['shop.entry.enabled', 'campaign.open.enabled']) {
      expect(killSwitchDescriptor(`${prefix}.${platform}`)?.default).toBe(false);
    }
  }
  expect(switchSpecOf('convert.enabled.taobao')).toMatchObject({
    defaultValue: false,
    defaultOverrides: { taobao: true, jd: true, pdd: true },
  });
  expect(rows.get('convert.enabled.jd')).toMatchObject({ value: false, version: 3 });
  for (const platform of ['taobao', 'pdd']) {
    expect(rows.get(`convert.enabled.${platform}`)).toMatchObject({ value: null, version: 0 });
  }
  for (const platform of others) {
    expect(rows.get(`convert.enabled.${platform}`)).toMatchObject({ value: true, version: 2 });
  }
}, 60_000);

it('[AC-B1-06zz#2] /v1/config 缺省只开淘京拼购买，不借用其他应用的关闭配置或开启搜索', async () => {
  const { app } = await fixture(h, { entry: 'api' });
  const closed = appId();
  const unset = appId();
  await seedConfig(h.db, closed, {
    ...REQUIRED,
    'convert.enabled.taobao': false,
    'convert.off_reason.taobao': 'maintenance',
    'convert.enabled.jd': null,
    'convert.enabled.pdd': 'off',
  });
  await seedConfig(h.db, unset, REQUIRED);
  const first = (await success(app, closed)).features.platform_status;
  expect(first).toMatchObject({ taobao: 'maintenance', jd: 'not_launched', pdd: 'not_launched' });
  const { features } = await success(app, unset);
  expect(features.platform_status).toEqual({
    taobao: 'on',
    jd: 'on',
    pdd: 'on',
    meituan: 'not_launched',
    vip: 'not_launched',
    douyin: 'not_launched',
    eleme: 'not_launched',
    kuaishou: 'not_launched',
    suning: 'not_launched',
  });
  expect(features.search_status).toMatchObject({ taobao: 'off', jd: 'off', pdd: 'off' });
  expect((await success(app, closed)).features.platform_status).toEqual(first);
}, 60_000);
