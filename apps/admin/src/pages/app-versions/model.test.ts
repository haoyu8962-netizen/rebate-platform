import { expect, it } from 'vitest';
import { codeLabel, draftChanged, draftOf, sameDraft } from './model.ts';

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
