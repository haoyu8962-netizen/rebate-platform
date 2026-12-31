// @vitest-environment jsdom
// F1-18b 区块与 banner 条目的过滤：不合格的丢弃并各上报一次，合格的照常显示。
import { fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { banner, bannerItem, card, grid, TEXT, type Obj } from './fixtures.ts';
import {
  bannerControl,
  hasBanner,
  lacks,
  lacksBanner,
  open,
  quiet,
  retryButtons,
  sees,
  seesBanner,
  seesCard,
} from './helpers.ts';

const GOOD = '冬日主会场';
const BAD = '不该出现的图';

it('[AC-F1-18b#11] 未登记类型、icon_grid、union_material 列表、缺 data_source 的 banner、99 版 banner 各丢弃并各报一次，正常的 banner 与商品列表照常显示', async () => {
  const { http, bridge } = await open({
    sections: [
      { id: 'future', type: 'future_card', version: 1 },
      {
        id: 'icons',
        type: 'icon_grid',
        version: 1,
        props: { columns: 4, rows: 1 },
        data_source: { kind: 'static', items: [bannerItem('图标入口')] },
      },
      grid('union', '联盟专场', {
        data_source: {
          kind: 'union_material',
          channels: [{ platform: 'taobao', channel_id: 'fixture_channel' }],
        },
      }),
      { id: 'no_source', type: 'banner', version: 1, props: {} },
      banner('newer', [bannerItem(BAD)], { version: 99 }),
      banner('top', [bannerItem(GOOD)]),
      grid('goods', '今日好物'),
    ],
    items: { union: [card('电饭煲')], goods: [card('保温杯')] },
  });
  await seesBanner(GOOD);
  await seesCard('保温杯');
  await sees('今日好物');
  await quiet();

  lacksBanner(BAD);
  lacksBanner('图标入口');
  lacks('联盟专场', '电饭煲', TEXT.ended);
  expect(retryButtons()).toHaveLength(0);
  expect(http.itemRequests('union')).toEqual([]);
  expect(http.itemRequests('goods')).toHaveLength(1);
  expect(
    bridge
      .cardErrors()
      .map((props) => `${String(props['type'])}@${String(props['version'])}`)
      .sort(),
  ).toEqual(['banner@1', 'banner@99', 'future_card@1', 'icon_grid@1', 'product_grid@1']);
});

/** 同一区块里一张不合格、一张合格：只看到合格的那张，并上报一次。 */
async function expectDropped(bad: Obj, good: Obj = {}): Promise<void> {
  const { bridge } = await open({
    sections: [banner('top', [bannerItem(BAD, bad), bannerItem(GOOD, good)])],
  });
  await seesBanner(GOOD);
  await quiet();
  lacksBanner(BAD);
  expect(hasBanner(GOOD)).toBe(true);
  expect(bridge.cardErrors()).toHaveLength(1);
}

it('[AC-F1-18b#12] banner 条目跳 ExternalPage：不显示；同区块跳 https WebPage 的照常显示', async () => {
  await expectDropped(
    { action: { route: 'ExternalPage', params: { url: 'https://example.com/promo' } } },
    { action: { route: 'WebPage', params: { url: 'https://h5.example.com/promo' } } },
  );
});

it('[AC-F1-18b#13] banner 条目跳路由表里没有的路由：不显示；同区块跳已登记路由的照常显示', async () => {
  await expectDropped(
    { action: { route: 'FutureCampaign', params: {} } },
    { action: { route: 'Search', params: { q: '保温杯' } } },
  );
});

it('[AC-F1-18b#14] banner 条目跳入口不含 in_app 的 InviteLink：不显示；同区块跳 Notice 的照常显示', async () => {
  await expectDropped(
    { action: { route: 'InviteLink', params: { code: 'ABC123' } } },
    { action: { route: 'Notice', params: { article_id: 'notice_1' } } },
  );
});

it('[AC-F1-18b#15] banner 条目的 WebPage 是 http 地址：不显示；同一地址换成 https 照常显示', async () => {
  await expectDropped(
    { action: { route: 'WebPage', params: { url: 'http://h5.example.com/promo' } } },
    { action: { route: 'WebPage', params: { url: 'https://h5.example.com/promo' } } },
  );
});

it('[AC-F1-18b#62] banner 条目跳 WebPage 却没有 url（params 为空，或不带 params）：不显示；同区块 url 是 https 的照常显示', async () => {
  const good = { action: { route: 'WebPage', params: { url: 'https://h5.example.com/promo' } } };
  await expectDropped({ action: { route: 'WebPage', params: {} } }, good);
  await expectDropped({ action: { route: 'WebPage' } }, good);
});

it('[AC-F1-18b#16]banner 条目跳 since 在本端为 null 的 HotRankList：不显示；同区块 since 为 1.0.0 的照常显示', async () => {
  await expectDropped(
    { action: { route: 'HotRankList', params: { platform: 'taobao' } } },
    { action: { route: 'Search', params: { platform: 'taobao' } } },
  );
});

it('[AC-F1-18b#17] banner 条目没有图片：不显示；同区块有图片的照常显示', async () => {
  const { image, ...withoutImage } = bannerItem(BAD);
  expect(image).toBeTypeOf('string');
  const { bridge } = await open({ sections: [banner('top', [withoutImage, bannerItem(GOOD)])] });
  await seesBanner(GOOD);
  await quiet();
  lacksBanner(BAD);
  expect(bridge.cardErrors()).toHaveLength(1);
});

it('[AC-F1-18b#18] 路由 since 为 1.0.0：App 版本 0.9.0 时看不到这张 banner、显示「活动已结束」；等于 1.0.0 时显示', async () => {
  const sections = [
    banner('top', [bannerItem(GOOD, { action: { route: 'Search', params: { q: '保温杯' } } })]),
  ];
  const older = await open({ sections, bridge: { appVersion: '0.9.0' } });
  await sees(TEXT.ended);
  await quiet();
  lacksBanner(GOOD);
  // 条目被丢；整块因此空了，是否另算一次区块上报规格没写，这里只要求至少报了这个条目。
  expect(older.bridge.cardErrors().length).toBeGreaterThanOrEqual(1);

  const equal = await open({ sections, bridge: { appVersion: '1.0.0' } });
  await seesBanner(GOOD);
  await quiet();
  lacks(TEXT.ended);
  expect(equal.bridge.cardErrors()).toEqual([]);
});

it('[AC-F1-18b#63] 点 banner：nav.open 依次收到各条目自己的 action，route 与 params 原样；没点之前不调用', async () => {
  const targets = [
    { name: '保暖专场', action: { route: 'Search', params: { q: '保温杯' } } },
    {
      name: '冬日会场',
      action: { route: 'WebPage', params: { url: 'https://h5.example.com/promo?from=custom' } },
    },
    { name: '新手指南', action: { route: 'Help', params: { article_id: 'rebate_guide' } } },
  ];
  const { bridge } = await open({
    sections: targets.map(({ name, action }, index) =>
      banner(`entry_${index}`, [bannerItem(name, { action })]),
    ),
  });
  for (const { name } of targets) await seesBanner(name);
  await quiet();
  expect(bridge.calls('nav.open')).toEqual([]);

  for (const { name } of targets) {
    fireEvent.click(bannerControl(name));
    await quiet();
  }
  expect(bridge.calls('nav.open')).toStrictEqual(targets.map(({ action }) => action));
});
