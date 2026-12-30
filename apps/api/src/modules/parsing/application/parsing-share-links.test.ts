// B1-07e: a pasted phone share text goes through the real pattern table (specs/link-patterns.yaml)
// to the platform's resolveLink; the Taobao short link stays 30132 while the third-party parse
// switch is off. Synthetic links and DTOs only, nothing touches the network.
import { expect, it, vi } from 'vitest';
import type { CatalogCardEntry, PlatformRecord } from '../../catalog/index.ts';
import { FixedClock } from '../../platform/index.ts';
import {
  type CallCtx,
  createUnionRegistry,
  type ItemRef,
  type RegisteredPlatform,
  type ResolvedLink,
  UnionError,
  type UnionItemDetail,
} from '../../union/index.ts';
import { createParsing } from './parsing.ts';

const NOW = '2026-12-28T01:00:00.000Z';
const CTX: CallCtx = {
  appId: 'synthetic-app',
  requestId: 'synthetic-request',
  purpose: 'online',
};

type ResolveLink = (raw: string, context: CallCtx) => Promise<ResolvedLink>;

function setup(resolve: ResolveLink) {
  const resolveLink = vi.fn(resolve);
  const getItem = vi.fn(async (ref: ItemRef): Promise<UnionItemDetail> => ({
    ...ref,
    title: '合成商品',
    price_fen: 12000n,
    coupon_fen: 2000n,
    final_price_fen: 10000n,
    commission_rate_bp: 1000n,
    quoted_at: NOW,
  }));
  const assemble = vi.fn<CatalogCardEntry['assemble']>(async () => {
    throw new Error('not expected: no card is assembled in this test');
  });
  const platforms = ['taobao', 'jd', 'pdd'].map((code): PlatformRecord => ({
    code,
    key_prefix: code === 'taobao' ? 'tb' : code,
    key_stability: 'unverified',
    search_support: 'full',
    convert_support: 'full',
    order_sync_support: 'full',
    stage: 'demo',
  }));
  const getGovernedAdapter = vi.fn((platform: RegisteredPlatform) => {
    void platform;
    return { resolveLink, getItem };
  });
  const parsing = createParsing({
    config: { configValue: async () => null },
    catalog: { listPlatforms: async () => platforms, resolveProductKey: async (key) => key },
    cards: { assemble },
    clock: new FixedClock(NOW),
    getGovernedAdapter,
  });
  return { parsing, resolveLink, getGovernedAdapter };
}

it.each<[string, RegisteredPlatform]>([
  ['https://item.m.jd.com/product/1.html?utm_source=synthetic', 'jd'],
  ['https://jingfen.jd.com/detail/Synthetic_01.html', 'jd'],
  ['https://u.jd.com/Synth01', 'jd'],
  ['https://3.cn/Synth-01', 'jd'],
  ['https://mobile.yangkeduo.com/goods.html?goods_id=1', 'pdd'],
  ['https://p.pinduoduo.com/Synth01', 'pdd'],
])('[AC-B1-07e#5] 分享文案里的 %s 原样交 %s 的联盟识别', async (link, platform) => {
  const { parsing, resolveLink, getGovernedAdapter } = setup(async () => {
    throw new UnionError('link_unrecognized', 'synthetic', platform);
  });
  const results = await parsing.parseInput(`【合成分享】${link} 「合成商品」点击链接打开`, CTX);
  expect(getGovernedAdapter).toHaveBeenCalledWith(platform);
  expect(resolveLink).toHaveBeenCalledTimes(1);
  expect(resolveLink.mock.calls[0]?.[0]).toBe(link);
  expect(results).toEqual([
    { kind: 'error', hit: { platform, kind: 'url', raw: link }, error_code: 30132 },
  ]);
});

it.each(['https://e.tb.cn/h.Synthetic01?tk=Synthetic02', 'https://m.tb.cn/h.Synthetic01'])(
  '[AC-B1-07e#6] 现有装配没有接第三方解析开关：淘宝分享短链 %s 返回 30132 且不发任何上游请求',
  async (link) => {
    const upstream = {
      transport: vi.fn(async () => {
        throw new Error('not expected: no upstream call');
      }),
      credentials: vi.fn(async () => ({ appKey: 'synthetic', appSecret: 'synthetic' })),
    };
    const registry = createUnionRegistry({
      endpoints: (['taobao', 'jd', 'pdd'] as const).map((platform) => ({
        platform,
        mode: platform === 'taobao' ? ('live' as const) : ('replay' as const),
        baseUrl: 'https://union-gateway.invalid',
        quotaKey: `synthetic:${platform}`,
      })),
      environment: 'staging',
      seed: 'synthetic',
      clock: new FixedClock(NOW),
      // The Dataoke client is wired, so only the switch keeps the short link from being sent to it.
      taobaoLive: {
        ...upstream,
        orderSource: { ...upstream, random: () => 0, baseUrl: 'https://dataoke-gateway.invalid' },
      },
    });
    const { parsing, resolveLink } = setup((raw, context) =>
      registry.get('taobao').resolveLink(raw, context),
    );
    const results = await parsing.parseInput(`【淘宝】${link} 「合成商品」`, CTX);
    expect(resolveLink).toHaveBeenCalledTimes(1);
    expect(results).toEqual([
      { kind: 'error', hit: { platform: 'taobao', kind: 'url', raw: link }, error_code: 30132 },
    ]);
    expect(upstream.credentials).not.toHaveBeenCalled();
    expect(upstream.transport).not.toHaveBeenCalled();
  },
);
