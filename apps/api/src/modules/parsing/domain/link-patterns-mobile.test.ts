// B1-07e: links shared from the platforms' phone apps, against the real table
// (specs/link-patterns.yaml). Every path tail and id is synthetic.
import { expect, it } from 'vitest';
import { classifyParsingUrl } from './link-patterns.ts';
import { getLinkPatterns } from '../../platform/index.ts';

it.each([
  ['https://e.tb.cn/h.Synthetic01?tk=Synthetic02', 'taobao', 'promo'],
  ['https://m.tb.cn/h.Synthetic01', 'taobao', 'promo'],
  ['https://detail.m.tmall.com/item.htm?id=1', 'taobao', 'product'],
  ['https://h5.m.taobao.com/awp/core/detail.htm?id=1', 'taobao', 'product'],
  ['https://item.m.jd.com/product/1.html?utm_source=synthetic', 'jd', 'product'],
  ['https://jingfen.jd.com/detail/Synthetic_01.html', 'jd', 'product'],
  ['https://u.jd.com/Synth01', 'jd', 'promo'],
  ['https://3.cn/Synth-01', 'jd', 'promo'],
  ['https://mobile.yangkeduo.com/goods.html?goods_id=1', 'pdd', 'product'],
  ['https://p.pinduoduo.com/Synth01', 'pdd', 'promo'],
] as const)('[AC-B1-07e#1] 手机分享链接 %s 命中 %s 的 %s', (url, platform, category) => {
  expect(classifyParsingUrl(url, getLinkPatterns())).toEqual({ platform, category });
});

it.each([
  ['https://h5.m.taobao.com/app/detail/desc.html', 'taobao'],
  ['https://item.m.jd.com/', 'jd'],
  ['https://jingfen.jd.com/item?u_act_p=synthetic', 'jd'],
  ['https://mobile.yangkeduo.com/', 'pdd'],
  ['https://mobile.yangkeduo.com/duo_coupon_landing.html', 'pdd'],
  // One step away from a product page: a longer path, a similar file name, a sibling host.
  ['https://detail.m.tmall.com/item_other.htm?id=1', 'taobao'],
  ['https://h5.m.taobao.com/awp/core/detail_other.htm?id=1', 'taobao'],
  ['https://h5.m.taobao.com/item.htm?id=1', 'taobao'],
  ['https://other.m.taobao.com/awp/core/detail.htm?id=1', 'taobao'],
  ['https://other.m.tmall.com/item.htm?id=1', 'taobao'],
  ['https://item.m.jd.com/product/x/1.html', 'jd'],
  ['https://other.m.jd.com/product/1.html', 'jd'],
  ['https://jingfen.jd.com/detail/x/Synthetic_01.html', 'jd'],
  ['https://mobile.yangkeduo.com/goods_other.html?goods_id=1', 'pdd'],
  ['https://other.yangkeduo.com/goods.html?goods_id=1', 'pdd'],
] as const)('[AC-B1-07e#2] 不是商品页的 %s 仍只算 %s 的联盟域名', (url, platform) => {
  expect(classifyParsingUrl(url, getLinkPatterns())).toEqual({ platform, category: 'union_host' });
});

it.each([
  ['短链域名的非分享路径', 'https://m.tb.cn/other'],
  ['同以 h 开头的非分享路径', 'https://e.tb.cn/help'],
  ['淘宝短链的同级域名', 'https://other.tb.cn/h.Synthetic01'],
  ['仿冒的淘宝短链域名', 'https://m.tb.cn.evil.invalid/h.Synthetic01'],
  ['前缀相连的淘宝短链域名', 'https://evilm.tb.cn/h.Synthetic01'],
  ['仿冒的京东短链域名', 'https://3.cn.evil.invalid/Synth01'],
  ['前缀相连的京东短链域名', 'https://13.cn/Synth01'],
  ['仿冒的拼多多短链域名', 'https://p.pinduoduo.com.evil.invalid/Synth01'],
  ['带用户信息的短链', 'https://user@u.jd.com/Synth01'],
  ['http 短链', 'http://3.cn/Synth01'],
])('[AC-B1-07e#3] %s 不命中任何规则', (_name, url) => {
  expect(classifyParsingUrl(url, getLinkPatterns())).toBeNull();
});

it('[AC-B1-07e#4] 第二批规则发布时表版本递增为 2', () => {
  expect(getLinkPatterns().version).toBe('2');
});
