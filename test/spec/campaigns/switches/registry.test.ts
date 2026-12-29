import { expect, it } from 'vitest';
import {
  switchListKeys,
  switchSpecOf,
} from '../../../../apps/api/src/modules/content/domain/switch-registry.ts';

it('[AC-B1-38#201] 空配置仅列京东、淘宝、拼多多的采集和会场开关及一个提醒开关，七项默认关闭', () => {
  const keys = switchListKeys([]).filter((key) => key.startsWith('campaign.'));
  expect(keys.sort()).toEqual([
    'campaign.collect.enabled.jd',
    'campaign.collect.enabled.pdd',
    'campaign.collect.enabled.taobao',
    'campaign.open.enabled.jd',
    'campaign.open.enabled.pdd',
    'campaign.open.enabled.taobao',
    'campaign.remind.enabled',
  ]);
  for (const key of keys) {
    const spec = switchSpecOf(key);
    expect(spec?.defaultValue).toBe(false);
    expect(spec?.defaultOverrides[key.split('.').at(-1)!] ?? spec?.defaultValue).toBe(false);
  }
});
