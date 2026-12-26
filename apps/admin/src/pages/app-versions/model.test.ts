import { expect, it } from 'vitest';
import {
  EDITABLE_PLATFORMS,
  beijingTime,
  changedCount,
  channelAfter,
  channelsOf,
  codeLabel,
  draftChanged,
  draftOf,
  editPath,
  editTargetOf,
  sameDraft,
  unknownStore,
} from './model.ts';

// 后台体验 F-3：编辑页判断有没有未保存的修改；X-3：端与渠道只出中文名。

it('[AC-ADMUX-F-3-UNIT#3] 草稿比较不看商店行的内部 id，改了任一字段就算有修改', () => {
  const row = {
    latest_version: '3.8.0',
    min_supported_version: '3.0.0',
    recommended_version: '3.8.0',
    update_title: '新版',
    update_notes: '说明',
    store_url: null,
    default_store: 'demo_ready',
    store_listings: [{ store: 'demo_ready', listed_version: '3.8.0' }],
  } as unknown as Parameters<typeof draftOf>[0];
  const a = draftOf(row);
  const b = draftOf(row);
  expect(a.listings[0]!.id).not.toBe(b.listings[0]!.id);
  expect(sameDraft(a, b)).toBe(true);
  expect(sameDraft(a, { ...b, title: '改过的标题' })).toBe(false);
  expect(sameDraft(a, { ...b, listings: [] })).toBe(false);
});

it('[AC-ADMUX-X-3-UNIT#63] 端、渠道有中文名时只出中文，缺键显示编码', () => {
  expect(codeLabel('client_platform', 'ios')).toBe('iOS App');
  expect(codeLabel('install_channel', 'huawei')).toBe('华为渠道 Android 包');
  expect(codeLabel('app_store', 'demo_store')).toBe('demo_store');
});

it('[AC-ADMUX-S2-4-UNIT#1] 还没有记录（新建）时也能判断有未保存的内容：空白不算，填了任一项就算', () => {
  expect(draftChanged(draftOf(undefined), undefined)).toBe(false);
  expect(draftChanged({ ...draftOf(undefined), latest: '3.9.0' }, undefined)).toBe(true);
  expect(
    draftChanged(
      { ...draftOf(undefined), listings: [{ id: 1, store: 'demo_ready', listed: '' }] },
      undefined,
    ),
  ).toBe(true);
});

it('[AC-F1-10ha-UNIT#1] 按端给渠道：iOS 只有 App Store，Android 有通用包与华为渠道，鸿蒙只有 AGC', () => {
  expect(channelsOf('ios')).toEqual(['appstore']);
  expect(channelsOf('android')).toEqual(['official', 'huawei']);
  expect(channelsOf('harmony')).toEqual(['agc']);
  // 每个组合都是编辑子页认得的地址。
  for (const platform of EDITABLE_PLATFORMS)
    for (const channel of channelsOf(platform))
      expect(editTargetOf(editPath({ platform, channel }))).toEqual({ platform, channel });
});

it('[AC-F1-10ha-UNIT#2] 换端时渠道：只有一个渠道直接选好，属于新端的保留，不属于的清掉', () => {
  expect(channelAfter('ios', undefined)).toBe('appstore');
  expect(channelAfter('harmony', 'huawei')).toBe('agc');
  expect(channelAfter('android', undefined)).toBeUndefined();
  expect(channelAfter('android', 'appstore')).toBeUndefined();
  expect(channelAfter('android', 'agc')).toBeUndefined();
  expect(channelAfter('android', 'huawei')).toBe('huawei');
});

it('[AC-F1-10h-UNIT#1] 已修改项数按字段计，整张商店登记算一项', () => {
  const blank = draftOf(undefined);
  expect(changedCount(blank, undefined)).toBe(0);
  expect(
    changedCount(
      {
        ...blank,
        latest: '3.9.0',
        listings: [
          { id: 1, store: 'demo_ready', listed: '' },
          { id: 2, store: 'demo_other', listed: '' },
        ],
      },
      undefined,
    ),
  ).toBe(2);
});

it('[AC-F1-10h-UNIT#2] 只提示字典没有、这一行也没登记过的商店编码', () => {
  const row = {
    default_store: 'demo_default',
    store_listings: [{ store: 'demo_ready', listed_version: '3.8.0' }],
  } as unknown as Parameters<typeof unknownStore>[1];
  expect(unknownStore('demo_ready', row)).toBe(false);
  expect(unknownStore('demo_default', row)).toBe(false);
  expect(unknownStore('demo_redy', row)).toBe(true);
  expect(unknownStore('demo_ready', undefined)).toBe(true);
  expect(unknownStore('  ', row)).toBe(false);
});

it('[AC-F1-10h-UNIT#3] 更新时间按北京时间显示到秒，读不出时原样显示', () => {
  expect(beijingTime('2026-10-22T16:45:09Z')).toBe('2026-10-23 00:45:09');
  expect(beijingTime('not a time')).toBe('not a time');
});
