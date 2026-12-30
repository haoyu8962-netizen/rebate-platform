import { expect, it } from 'vitest';
import { classifyParsingUrl } from '../../../../apps/api/src/modules/parsing/index.ts';
import { getLinkPatterns } from '../../../../apps/api/src/modules/platform/index.ts';

// R1 · BR-ATTR-29。两个短链域都要匹配 /h. 前缀，查询串不参与判定。
it.each(['m.tb.cn', 'e.tb.cn'])('[AC-B1-07e#11] %s 的淘宝分享短链属于推广链接', (host) => {
  const patterns = getLinkPatterns();
  const raw = `https://${host}/h.Synthetic7`;
  const promo = { platform: 'taobao', category: 'promo' };
  expect([
    classifyParsingUrl(raw, patterns),
    classifyParsingUrl(`${raw}?tk=Test9&source=share`, patterns),
  ]).toEqual([promo, promo]);
  // 短链域是否另列为联盟网页域名不影响这里对推广路径的限制。
  expect([null, { platform: 'taobao', category: 'union_host' }]).toContainEqual(
    classifyParsingUrl(`https://${host}/other?next=/h.Synthetic7`, patterns),
  );
});

// R2、R3、R5、R6 · BR-ATTR-29、BR-PROD-10。每个商品页都与同主机的非商品页对照。
it.each([
  ['detail.m.tmall.com', '/item.htm?id=900000000001', '/shop.htm', 'taobao'],
  ['h5.m.taobao.com', '/awp/core/detail.htm?id=900000000002', '/awp/core/shop.htm', 'taobao'],
  ['item.m.jd.com', '/product/900000000003.html', '/shop/900000000003.html', 'jd'],
  ['jingfen.jd.com', '/detail/Test7X.html', '/store/Test7X.html', 'jd'],
  ['mobile.yangkeduo.com', '/goods.html?goods_id=900000000004', '/mall.html', 'pdd'],
] as const)('[AC-B1-07e#12] %s 仅商品路径命中商品页', (host, product, other, platform) => {
  const patterns = getLinkPatterns();
  expect({
    product: classifyParsingUrl(`https://${host}${product}`, patterns),
    other: classifyParsingUrl(`https://${host}${other}?next=${product}`, patterns),
  }).toEqual({
    product: { platform, category: 'product' },
    other: { platform, category: 'union_host' },
  });
});

// R4、R5 · BR-ATTR-29。
it.each([
  ['https://u.jd.com/TestJ7', 'jd'],
  ['https://3.cn/TestJ8', 'jd'],
  ['https://p.pinduoduo.com/TestP9', 'pdd'],
] as const)('[AC-B1-07e#13] %s 属于 %s 的推广链接', (raw, platform) => {
  expect(classifyParsingUrl(raw, getLinkPatterns())).toEqual({ platform, category: 'promo' });
});

// R7 · BR-ATTR-29。3.cn 本身就是注册域，前面直接拼字符不会成为其子域。
it.each([
  'https://3.cn.evil.invalid/TestJ8',
  'https://evil3.cn/TestJ8',
  'http://3.cn/TestJ8',
  'https://user@3.cn/TestJ8',
  'https://3.cn@evil.invalid/TestJ8',
])('[AC-B1-07e#14] 拒绝 %s 且识别对应的京东短链', (rejected) => {
  const patterns = getLinkPatterns();
  expect({
    rejected: classifyParsingUrl(rejected, patterns),
    accepted: classifyParsingUrl('https://3.cn/TestJ8', patterns),
  }).toEqual({ rejected: null, accepted: { platform: 'jd', category: 'promo' } });
});

// R8 · BR-ATTR-29。
it('[AC-B1-07e#15] 手机分享链接入表后不再沿用第一版', () => {
  expect(getLinkPatterns().version).not.toBe('1');
});
