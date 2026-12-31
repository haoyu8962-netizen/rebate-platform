// @vitest-environment jsdom
// F1-18b 上报：每个被丢的区块、条目一次 track.event（sdui_card_error，字段见 specs/events.yaml）。
import { expect, it } from 'vitest';
import {
  banner,
  bannerItem,
  NOW,
  PAGE_VERSION,
  refused,
  START,
  type BridgeOptions,
  type Obj,
} from './fixtures.ts';
import { lacksBanner, open, quiet, seesBanner } from './helpers.ts';

const MAIN = '冬日主会场';
const BAD = '不该出现的图';
/** 条目被丢，但它的图片地址与跳转参数不能进上报。 */
const badItem = bannerItem(BAD, {
  image: 'https://img.example.test/banner/private-picture.jpg',
  action: { route: 'ExternalPage', params: { url: 'https://example.com/private-target' } },
});

function expectNonEmpty(props: Obj, key: string): void {
  expect(props[key], key).toBeTypeOf('string');
  expect(String(props[key]).trim(), key).not.toBe('');
}

it('[AC-F1-18b#26] 被丢的区块与条目各报一次 sdui_card_error，props 按事件契约：带整数 version 时有 version，缺时没有且 schema_version 为 unknown', async () => {
  const { bridge } = await open({
    sections: [
      { id: 'versioned', type: 'future_card', version: 3 },
      { id: 'unversioned', type: 'future_strip' },
      banner('top', [badItem, bannerItem(MAIN)]),
    ],
  });
  await seesBanner(MAIN);
  await quiet();

  const errors = bridge.cardErrors();
  expect(errors.map((props) => props['type']).sort()).toEqual([
    'banner',
    'future_card',
    'future_strip',
  ]);
  const byType = (type: string): Obj => errors.find((props) => props['type'] === type) ?? {};
  expect(byType('future_card')).toMatchObject({ version: 3, schema_version: '3' });
  expect(byType('banner')).toMatchObject({ version: 1, schema_version: '1' });
  expect(byType('future_strip')).toMatchObject({ schema_version: 'unknown' });
  expect(byType('future_strip')).not.toHaveProperty('version');
  for (const props of errors) {
    expect(props['page_version']).toBe(PAGE_VERSION);
    expectNonEmpty(props, 'reason');
    expectNonEmpty(props, 'h5_release');
    expect(props).not.toHaveProperty('bridge_version');
    expect(props).not.toHaveProperty('config_version');
    expect(JSON.stringify(props)).not.toMatch(/private-picture|private-target/);
  }
});

it('[AC-F1-18b#27] 重渲染不重复上报', async () => {
  const { bridge, rerender } = await open({
    sections: [
      { id: 'future', type: 'future_card', version: 1 },
      banner('top', [badItem, bannerItem(MAIN)]),
    ],
  });
  await seesBanner(MAIN);
  await quiet();
  expect(bridge.cardErrors()).toHaveLength(2);
  for (let i = 0; i < 3; i += 1) {
    rerender();
    await quiet();
  }
  await seesBanner(MAIN);
  expect(bridge.cardErrors()).toHaveLength(2);
});

it('[AC-F1-18b#28] 因起止时刻隐藏的区块和条目不上报，同页真正不合格的条目照报一次', async () => {
  const later = { start_at: '2026-12-30T12:00:01+08:00' };
  const over = { end_at: START };
  const { bridge } = await open({
    sections: [
      banner('later', [bannerItem('夜场')], later),
      banner('over', [bannerItem('早场')], over),
      banner('top', [
        bannerItem('加场', later),
        bannerItem('返场', over),
        badItem,
        bannerItem(MAIN),
      ]),
    ],
    at: Date.parse(NOW),
  });
  await seesBanner(MAIN);
  await quiet();
  for (const name of ['夜场', '早场', '加场', '返场', BAD]) lacksBanner(name);
  expect(bridge.cardErrors()).toHaveLength(1);
});

it('[AC-F1-18b#29] 桥没有 track.event、应答失败或直接抛错：不合格的照样丢弃，页面照常显示', async () => {
  const sections = [banner('top', [badItem, bannerItem(MAIN)])];
  const failures: BridgeOptions[] = [
    { without: ['track.event'] },
    { answers: { 'track.event': refused } },
    {
      answers: {
        'track.event': (request) => {
          throw new Error(`fixture failure: ${request.method}`);
        },
      },
    },
  ];
  for (const bridge of failures) {
    await open({ sections, bridge });
    await seesBanner(MAIN);
    await quiet();
    lacksBanner(BAD);
    await seesBanner(MAIN);
  }
});
