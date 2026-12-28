import { expect, it } from 'vitest';
import {
  UnionError,
  type UnionAdapter,
  type UnionIdentity,
  type CallCtx,
} from '../../../../apps/api/src/modules/union/domain/types.ts';
import * as jd from '../../union/jd-convert/kit.ts';
import { formFields as jdForm } from '../../union/jd-core/kit.ts';
import * as tb from '../../union/taobao-shop-convert/kit.ts';
import { formFields } from '../../union/taobao-core/kit.ts';
import * as pdd from '../../union/pdd-convert/kit.ts';

const venue = 'https://pro.m.jd.com/synthetic';
const material = '90071992547409937';
const custom = { app: 'n', uid: 'abcd1234', sc: 'self_buy' };
const who = new pdd.TestIdentity(custom);
const slot = '?pid=' + who.claims.promotionSlot;
const signedIdentity = slot + '&custom_parameters=' + encodeURIComponent(JSON.stringify(custom));
const mobile = 'https://mobile.yangkeduo.com/synthetic' + signedIdentity;
const scheme = pdd.schema + signedIdentity;
function convert(adapter: UnionAdapter, targetRef: string, identity: UnionIdentity, ctx: CallCtx) {
  expect(adapter.convertActivity).toBeTypeOf('function');
  return adapter.convertActivity!({ targetRef }, identity, ctx);
}
function official(data: { click_url?: string; short_click_url?: string }) {
  const h = tb.setup();
  h.taobaoTransport.mockResolvedValue(tb.response({ tbk_activity_info_get_response: { data } }));
  return h;
}
it('[AC-B1-38#8] 京东会场用本人子联盟编号和推广位，不发送优惠券', async () => {
  const h = jd.wire();
  expect(await convert(h.adapter, venue, jd.identity, jd.ctx)).toMatchObject({ url: jd.clickUrl });
  expect(jdForm(tb.sent(h.transport)).method).toBe(jd.method);
  const body = jd.firstBody(h);
  expect(body).toMatchObject({
    materialId: venue,
    siteId: jd.siteId,
    sceneId: 1,
    subUnionId: jd.subUnionId,
  });
  expect(String(body.positionId)).toBe(jd.slot);
  expect(body).not.toHaveProperty('couponUrl');
});
it('[AC-B1-38#9] 淘宝官方接口携带物料、本人渠道和推广位末段，长链缺失才用短链', async () => {
  const short = 'https://s.click.taobao.com/synthetic-short';
  for (const data of [
    { click_url: tb.SHOP_LINK, short_click_url: short },
    { short_click_url: short },
  ]) {
    const h = official(data);
    expect(await convert(h.adapter, material, tb.identity, tb.ctx)).toMatchObject({
      url: data.click_url ?? short,
    });
    expect(formFields(tb.sent(h.taobaoTransport))).toMatchObject({
      method: 'taobao.tbk.activity.info.get',
      activity_material_id: material,
      adzone_id: '3003',
      relation_id: tb.RELATION_ID,
    });
    expect(h.dataokeTransport).not.toHaveBeenCalled();
  }
});
function decoded(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}
it('[AC-B1-38#10] 拼多多神券请求携带本人推广位与归因，返回移动链接和联盟协议地址', async () => {
  const h = pdd.setup(pdd.authorityReply({ mobile_url: mobile, schema_url: scheme }));
  expect(await convert(h.adapter, 'tmc:123456', who, pdd.ctx)).toMatchObject({
    url: mobile,
    schemaUrl: scheme,
  });
  const body = h.requests[0]!;
  expect(body).toMatchObject({
    type: pdd.authorityUrlMethod,
    channel_type: 34,
    generate_schema_url: true,
    generate_we_app: false,
  });
  expect(decoded(body.p_id_list)).toEqual([who.claims.promotionSlot]);
  expect(decoded(body.custom_parameters)).toEqual(custom);
  expect(Buffer.byteLength(String(body.custom_parameters))).toBeLessThanOrEqual(64);
  expect(String((decoded(body.tmcc_param) as { tmc_config_id: unknown }).tmc_config_id)).toBe(
    '123456',
  );
});
it('[AC-B1-38#11] 三平台缺本人归因时均拒绝且不向联盟发请求', async () => {
  const j = jd.wire();
  const t = official({ click_url: tb.SHOP_LINK });
  const p = pdd.setup(pdd.authorityReply({ mobile_url: mobile }));
  await expect(convert(j.adapter, venue, jd.noRebate, jd.ctx)).rejects.toBeInstanceOf(UnionError);
  await expect(
    convert(t.adapter, material, new tb.TestIdentity({ relationId: null }), tb.ctx),
  ).rejects.toBeInstanceOf(UnionError);
  await expect(
    convert(p.adapter, 'tmc:123', new pdd.TestIdentity({ app: 'n', sc: 'self_buy' }), pdd.ctx),
  ).rejects.toBeInstanceOf(UnionError);
  for (const transport of [j.transport, t.taobaoTransport, t.dataokeTransport, p.transport])
    expect(transport).not.toHaveBeenCalled();
});
it('[AC-B1-38#12] 拼多多非数字会场标识在请求前拒绝，归因超限也不得发送', async () => {
  const h = pdd.setup({});
  await expect(convert(h.adapter, 'tmc:123x', who, pdd.ctx)).rejects.toMatchObject({
    code: 'item_unavailable',
  });
  await expect(
    convert(
      h.adapter,
      'tmc:123',
      new pdd.TestIdentity({ ...custom, uid: 'a'.repeat(65) }),
      pdd.ctx,
    ),
  ).rejects.toBeInstanceOf(UnionError);
  expect(h.transport).not.toHaveBeenCalled();
});
it('[AC-B1-38#13] 京东区分会场不可用和联盟配置错误', async () => {
  for (const code of ['2001105', '2001106', '2001107', '2001702']) {
    const h = jd.wire(jd.reply(jd.failure(code)));
    await expect(convert(h.adapter, venue, jd.identity, jd.ctx)).rejects.toMatchObject({
      code: code === '2001702' ? 'upstream_misconfigured' : 'item_unavailable',
    });
  }
});
it('[AC-B1-38#14] 淘宝拒绝物料映射为会场不可用', async () => {
  const h = tb.setup();
  h.taobaoTransport.mockResolvedValue(
    tb.response({ error_response: { code: 15, sub_code: 'isv.invalid-parameter-materialId' } }),
  );
  await expect(convert(h.adapter, material, tb.identity, tb.ctx)).rejects.toMatchObject({
    code: 'item_unavailable',
  });
});
it('[AC-B1-38#15] 三平台均拒绝伪装成白名单的外部主机及明文链接', async () => {
  for (const bad of [
    'https://s.click.taobao.com.invalid/synthetic',
    'http://union-click.jd.com/synthetic',
  ]) {
    const j = jd.wire(jd.reply(jd.success({ clickURL: bad })));
    const t = official({ click_url: bad });
    const p = pdd.setup(pdd.authorityReply({ mobile_url: bad }));
    for (const call of [
      () => convert(j.adapter, venue, jd.identity, jd.ctx),
      () => convert(t.adapter, material, tb.identity, tb.ctx),
      () => convert(p.adapter, 'tmc:123', who, pdd.ctx),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'invalid_dto' });
  }
});
it('[AC-B1-38#16] 三平台转链遇网关故障均只请求一次', async () => {
  const j = jd.wire(tb.response({}, 503));
  const t = tb.setup();
  t.taobaoTransport.mockResolvedValue(tb.response({}, 503));
  const p = pdd.setup({}, 503);
  await expect(convert(j.adapter, venue, jd.identity, jd.ctx)).rejects.toBeInstanceOf(UnionError);
  await expect(convert(t.adapter, material, tb.identity, tb.ctx)).rejects.toBeInstanceOf(
    UnionError,
  );
  await expect(convert(p.adapter, 'tmc:123', who, pdd.ctx)).rejects.toBeInstanceOf(UnionError);
  for (const transport of [j.transport, t.taobaoTransport, p.transport])
    expect(transport).toHaveBeenCalledTimes(1);
});

it('[AC-B1-38#350] 拼多多主链接只有普通网页或没有本人推广位时不得进入会场', async () => {
  for (const url of [
    'https://mobile.yangkeduo.com/index.html',
    'https://mobile.yangkeduo.com/venue?pid=',
    mobile + '&pid=other',
  ]) {
    const h = pdd.setup(pdd.authorityReply({ mobile_url: url, schema_url: scheme }));
    await expect(convert(h.adapter, 'tmc:123', who, pdd.ctx)).rejects.toMatchObject({
      code: 'invalid_dto',
    });
  }
});

it('[AC-B1-38#351] 拼多多协议地址归因冲突或不可核对时只保留已核对的本人移动链接', async () => {
  for (const url of [
    pdd.schema,
    pdd.schema + '?pid=other',
    scheme + '&pid=other',
    'otherapp://venue?pid=' + who.claims.promotionSlot,
  ]) {
    const h = pdd.setup(pdd.authorityReply({ mobile_url: mobile, schema_url: url }));
    const link = await convert(h.adapter, 'tmc:123', who, pdd.ctx);
    expect(link.url).toBe(mobile);
    expect(link.schemaUrl).toBeUndefined();
  }
});

it('[AC-B1-38#352] 拼多多明文链接只含共用推广位，或归因指向他人时均不能跳转', async () => {
  const stranger =
    slot +
    '&custom_parameters=' +
    encodeURIComponent(JSON.stringify({ ...custom, uid: 'other123' }));
  for (const query of [slot, stranger]) {
    const bad = pdd.setup(
      pdd.authorityReply({ mobile_url: 'https://mobile.yangkeduo.com/venue' + query }),
    );
    await expect(convert(bad.adapter, 'tmc:123', who, pdd.ctx)).rejects.toMatchObject({
      code: 'invalid_dto',
    });
    const safe = pdd.setup(
      pdd.authorityReply({ mobile_url: mobile, schema_url: pdd.schema + query }),
    );
    expect(await convert(safe.adapter, 'tmc:123', who, pdd.ctx)).toEqual({ url: mobile });
  }
});

it('[AC-B1-38#353] 京东不能将会场输入地址原样回给用户，即使该地址属于推广域名', async () => {
  const original = 'https://u.jd.com/venue';
  const h = jd.wire(jd.reply(jd.success({ clickURL: original })));
  await expect(convert(h.adapter, original, jd.identity, jd.ctx)).rejects.toMatchObject({
    code: 'invalid_dto',
  });
});

it('[AC-B1-38#355] 京东普通会场页不能冒充转链结果，给原地址加参数也不行', async () => {
  for (const clickURL of ['https://pro.m.jd.com/other', venue + '?source=synthetic']) {
    const h = jd.wire(jd.reply(jd.success({ clickURL })));
    await expect(convert(h.adapter, venue, jd.identity, jd.ctx)).rejects.toMatchObject({
      code: 'invalid_dto',
    });
  }
});

it('[AC-B1-38#356] 淘宝同平台普通页面不属于活动推广长链或短链', async () => {
  const plain = 'https://pages.taobao.com/synthetic';
  for (const data of [
    { click_url: plain, short_click_url: tb.SHOP_LINK },
    { short_click_url: plain },
  ]) {
    const h = official(data);
    await expect(convert(h.adapter, material, tb.identity, tb.ctx)).rejects.toMatchObject({
      code: 'invalid_dto',
    });
  }
});
