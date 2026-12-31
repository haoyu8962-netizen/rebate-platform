// @vitest-environment jsdom
// F1-18b 平台未开放：app.getConfig 的 features.platform_status 为 not_launched 的平台不显示返利金额。
import type { BridgeResponse } from '@couli/bridge-sdk';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  card,
  configResult,
  grid,
  ok,
  refused,
  TEXT,
  type BridgeOptions,
  type ProductCard,
} from './fixtures.ts';
import { expectCard, explainButton, lacks, open, plain, quiet, sees, seesCard } from './helpers.ts';

const CLOSED = '电饭煲';
const OPEN = '保温杯';
const REBATE = '¥8.36';

type Platform = 'taobao' | 'jd' | 'pdd';

function closedCard(platform: ProductCard['platform']): ProductCard {
  return card(CLOSED, { platform, rebate_min_fen: 836, rebate_max_fen: 836 });
}

/** 打开某张卡的「价格说明」，返回弹出说明里的文字。 */
async function explanation(title: string): Promise<string> {
  fireEvent.click(explainButton(title, [CLOSED, OPEN]));
  return plain((await screen.findByRole('dialog')).textContent);
}

async function expectNotLaunched(platform: Platform, comingSoon: string): Promise<void> {
  const scenario = {
    sections: [grid('goods', '今日好物')],
    items: { goods: [closedCard(platform), card(OPEN, openPlatform(platform))] },
    bridge: { platformStatus: { taobao: 'on', jd: 'on', pdd: 'on', [platform]: 'not_launched' } },
  };
  await open(scenario);
  await sees(comingSoon);
  expectCard(await seesCard(CLOSED), {
    has: ['¥77.9', '¥89.9', comingSoon],
    lacks: [TEXT.estimate, REBATE, '8.36'],
  });
  expectCard(await seesCard(OPEN), {
    has: ['¥77.9', TEXT.estimate, '¥2.69'],
    lacks: ['即将开放'],
  });
  lacks('8.36');

  const closed = await explanation(CLOSED);
  expect(closed).toContain(plain(TEXT.priceBasis));
  expect(closed).not.toContain(plain(TEXT.rebateEstimate));

  // 重新打开页面再看另一张，不依赖说明怎么关闭。
  await open(scenario);
  await sees(comingSoon);
  await seesCard(OPEN);
  const opened = await explanation(OPEN);
  expect(opened).toContain(plain(TEXT.priceBasis));
  expect(opened).toContain(plain(TEXT.rebateEstimate));
}

/** 同页对照用的已开放平台：默认淘宝，淘宝自己未开放时用京东。 */
function openPlatform(closed: Platform): Partial<ProductCard> {
  return { platform: closed === 'taobao' ? 'jd' : 'taobao' };
}

it('[AC-F1-18b#51] 京东未开放：京东卡价格照常、写「京东返利即将开放」、没有预估返和返利金额，价格说明里没有预估返利说明；同页淘宝卡照常', async () => {
  await expectNotLaunched('jd', '京东返利即将开放');
});

it('[AC-F1-18b#52] 淘宝未开放：淘宝卡价格照常、写「淘宝返利即将开放」、没有预估返和返利金额，价格说明里没有预估返利说明；同页京东卡照常', async () => {
  await expectNotLaunched('taobao', '淘宝返利即将开放');
});

it('[AC-F1-18b#53] 拼多多未开放：拼多多卡价格照常、写「拼多多返利即将开放」、没有预估返和返利金额，价格说明里没有预估返利说明；同页淘宝卡照常', async () => {
  await expectNotLaunched('pdd', '拼多多返利即将开放');
});

it('[AC-F1-18b#54] 维护中、没有这个平台的键、app.getConfig 失败、桥没有这个方法：返利照常显示；not_launched 时不显示', async () => {
  const show = (bridge: BridgeOptions) =>
    open({
      sections: [grid('goods', '今日好物')],
      items: { goods: [closedCard('jd')] },
      bridge,
    });
  const shown: BridgeOptions[] = [
    { platformStatus: { taobao: 'on', jd: 'maintenance', pdd: 'on' } },
    { platformStatus: { taobao: 'on' } },
    { answers: { 'app.getConfig': refused } },
    { without: ['app.getConfig'] },
  ];
  for (const bridge of shown) {
    await show(bridge);
    await sees(REBATE);
    expectCard(await seesCard(CLOSED), {
      has: ['¥77.9', TEXT.estimate, REBATE],
      lacks: ['即将开放'],
    });
  }

  await show({ platformStatus: { jd: 'not_launched' } });
  await sees('京东返利即将开放');
  expectCard(await seesCard(CLOSED), { lacks: [TEXT.estimate, REBATE] });
});

it('[AC-F1-18b#55] 配置还没返回时页面上没有返利金额；返回 not_launched 之后也没有，返回已开放之后才出现', async () => {
  const pending = async (status: string) => {
    const waiting: (() => void)[] = [];
    let released = false;
    await open({
      sections: [grid('goods', '今日好物')],
      items: { goods: [closedCard('jd')] },
      bridge: {
        answers: {
          'app.getConfig': (request) => {
            const answer = ok(request, configResult({ jd: status }));
            if (released) return answer;
            return new Promise<BridgeResponse>((resolve) => {
              waiting.push(() => resolve(answer));
            });
          },
        },
      },
    });
    await waitFor(() => expect(waiting.length, '页面读了 app.getConfig').toBeGreaterThan(0));
    await quiet();
    lacks('8.36');
    released = true;
    for (const release of waiting) release();
  };

  await pending('not_launched');
  await sees('京东返利即将开放');
  await quiet();
  lacks('8.36');
  expectCard(await seesCard(CLOSED), { has: ['¥77.9'], lacks: [TEXT.estimate] });

  await pending('on');
  await sees(REBATE);
  expectCard(await seesCard(CLOSED), { has: [TEXT.estimate, REBATE] });
});
