// @vitest-environment jsdom
// F1-18b 推广标识（BR-TEXT-17）：ad_label 原样显示，为 null 时没有角标。
import { expect, it } from 'vitest';
import { banner, bannerItem, card, grid } from './fixtures.ts';
import { expectCard, lacks, open, pageText, quiet, seesBanner, seesCard } from './helpers.ts';

const MAIN = '冬日主会场';

it('[AC-F1-18b#24] banner 的 ad_label 原样显示：「推广」显示推广，「广告」显示广告而没有推广，null 时没有推广', async () => {
  const withLabel = (label: string | null) =>
    open({ sections: [banner('top', [bannerItem(MAIN)], { ad_label: label })] });

  await withLabel('推广');
  await seesBanner(MAIN);
  expect(pageText()).toContain('推广');

  await withLabel('广告');
  await seesBanner(MAIN);
  expect(pageText()).toContain('广告');
  lacks('推广');

  await withLabel(null);
  await seesBanner(MAIN);
  await quiet();
  lacks('推广', '广告');
});

it('[AC-F1-18b#25] 商品卡的 ad_label 原样显示在自己卡内：推广、广告各归各卡，null 的那张卡没有推广', async () => {
  await open({
    sections: [grid('goods', '今日好物')],
    items: {
      goods: [
        card('保温杯', { ad_label: '推广' }),
        card('帆布鞋', { ad_label: '广告' }),
        card('台灯', { ad_label: null }),
      ],
    },
  });
  expectCard(await seesCard('保温杯'), { has: ['推广'], lacks: ['广告'] });
  expectCard(await seesCard('帆布鞋'), { has: ['广告'], lacks: ['推广'] });
  expectCard(await seesCard('台灯'), { lacks: ['推广', '广告'] });
});
