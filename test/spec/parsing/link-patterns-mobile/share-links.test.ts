import { expect, it, vi } from 'vitest';
import { createParsing } from '../../../../apps/api/src/modules/parsing/index.ts';
import { getLinkPatterns } from '../../../../apps/api/src/modules/platform/index.ts';
import { setup as setupDataoke } from '../../union/dataoke-core/kit.ts';
import { setup as setupTaobao } from '../../union/taobao-core/kit.ts';
import { thirdPartyParseSettings } from '../../union/taobao-parse-content/settings.ts';
import { CTX, fixture } from '../core/kit.ts';

// R9 · BR-ATTR-29、BR-PROD-03、BR-PROD-10。联盟只认合成原串，保留查询参数和编码。
it.each([
  ['jd', 'https://item.m.jd.com/product/900000000003.html?from=Test%2B3&src=share'],
  ['jd', 'https://jingfen.jd.com/detail/Test7X.html?src=share'],
  ['jd', 'https://u.jd.com/TestJ7?from=Test%2F7'],
  ['jd', 'https://3.cn/TestJ8'],
  ['pdd', 'https://mobile.yangkeduo.com/goods.html?goods_id=900000000004&src=share'],
  ['pdd', 'https://p.pinduoduo.com/TestP9?from=Test%2B9'],
] as const)('[AC-B1-07e#16] 粘贴文案仅交 %s 识别一次，原样传入 %s', async (platform, raw) => {
  const f = fixture();
  f.refs.set(
    raw,
    platform === 'jd'
      ? { platform: 'jd', itemId: 'Synthetic_TestJ' }
      : { platform: 'pdd', goods_id: '900000000004', goods_sign: 'SyntheticTestP' },
  );
  const parsing = createParsing({ ...f.options, linkPatterns: getLinkPatterns() });
  const results = await parsing.parseInput(`分享好物【${raw}】复制链接查看商品`, CTX);

  expect(f.resolveLink.mock.calls.map(([url]) => url)).toEqual([raw]);
  expect(f.getGovernedAdapter.mock.calls).toEqual([[platform]]);
  expect(results).toMatchObject([{ kind: 'card', hit: { platform, kind: 'url', raw } }]);
});

// R10 · BR-PROD-03。复用淘宝开关判定，淘宝和第三方的请求均由测试替身接收。
it.each(['https://m.tb.cn/h.Synthetic7?tk=Test9', 'https://e.tb.cn/h.Synthetic8'])(
  '[AC-B1-07e#17] 第三方解析关闭时粘贴 %s 返回 30132，不出卡、不调用第三方',
  async (raw) => {
    const f = fixture();
    const dataoke = setupDataoke();
    const request = vi.spyOn(dataoke.client, 'request');
    const taobao = setupTaobao({
      orderSource: dataoke.client,
      ...thirdPartyParseSettings(new Map([[CTX.appId, false]])),
    });
    f.resolveLink.mockImplementation((url, ctx) => taobao.adapter.resolveLink(url, ctx));
    const parsing = createParsing({ ...f.options, linkPatterns: getLinkPatterns() });
    const results = await parsing.parseInput(`分享好物【${raw}】复制链接查看商品`, CTX);

    expect(results).toEqual([
      { kind: 'error', error_code: 30132, hit: { platform: 'taobao', kind: 'url', raw } },
    ]);
    expect(request).not.toHaveBeenCalled();
    expect(dataoke.transport).not.toHaveBeenCalled();
    expect(f.assemble).not.toHaveBeenCalled();
  },
);
