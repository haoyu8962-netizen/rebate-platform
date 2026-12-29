import { expect, it } from 'vitest';
import { UnionError, type UnionAdapter } from '../../../apps/api/src/modules/union/domain/types.ts';
import * as pdd from '../union/pdd-convert/kit.ts';

const custom = { app: 'n', uid: 'abcd1234', sc: 'self_buy' };
const who = new pdd.TestIdentity(custom);
const pid = 'pid=' + who.claims.promotionSlot;
const encode = (value: unknown) => encodeURIComponent(JSON.stringify(value));
const camel = 'customParameters=' + encode(custom);
const snake = 'custom_parameters=' + encode(custom);
const other = encode({ ...custom, uid: 'other123' });
const invalidValues = [
  encode({ ...custom, sc: 'other' }),
  encode({ ...custom, lk: 'extra' }),
  encode({ uid: custom.uid, app: custom.app }),
  '%7B',
  '',
];
const base = 'https://mobile.yangkeduo.com/venue?';
const query = pid + '&' + camel;
const mobile = base + query;
const schema = pdd.schema + '?' + query;

function wire(row: Record<string, string | null>, ref = 'rp:58', identity = who) {
  return activity(pdd.authorityReply(row), ref, identity);
}

function activity(reply: unknown, ref: string, identity = who) {
  const h = pdd.setup(reply);
  const adapter: UnionAdapter = h.adapter;
  const run = () => adapter.convertActivity!({ targetRef: ref }, identity, pdd.ctx);
  const outcome = async () => {
    try {
      return { ok: await run() };
    } catch (error) {
      return { refused: error instanceof UnionError ? error.code : 'unexpected' };
    }
  };
  return { ...h, run, outcome };
}

function decode(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

async function reject(row: Record<string, string>, ref = 'rp:58') {
  await expect(wire(row, ref).run()).rejects.toMatchObject({ code: 'invalid_dto' });
}

// 错用神券频道、带入神券参数或改用公用归因。
it('[AC-B1-38b#1] 七个频道分别携带本人推广位和归因，均不发神券参数', async () => {
  for (const channel of [16, 39, 42, 46, 56, 58, 59]) {
    const h = wire({ mobile_url: mobile, schema_url: schema }, 'rp:' + channel);
    expect(await h.outcome()).toMatchObject({ ok: { url: mobile, schemaUrl: schema } });
    expect(h.requests).toHaveLength(1);
    const body = h.requests[0]!;
    expect(body).toMatchObject({ type: pdd.authorityUrlMethod, channel_type: channel });
    expect(body).not.toHaveProperty('tmcc_param');
    expect(decode(body.p_id_list)).toEqual([who.claims.promotionSlot]);
    expect(decode(body.custom_parameters)).toEqual(custom);
  }
});

// 宽松数字转换会容许前导零、尾缀或名单外频道。
it('[AC-B1-38b#2] 缺本人归因或频道号不在规范名单时不发送请求', async () => {
  expect(await wire({ mobile_url: mobile }).outcome()).toMatchObject({ ok: { url: mobile } });
  const missing = new pdd.TestIdentity({ app: 'n', sc: 'self_buy' });
  const invalid = wire({ mobile_url: mobile }, 'rp:58', missing);
  await expect(invalid.run()).rejects.toBeInstanceOf(UnionError);
  expect(invalid.transport).not.toHaveBeenCalled();
  for (const suffix of ['34', '0', '58x', '-1', '058', '', '58.0', ' 58']) {
    const h = wire({ mobile_url: mobile }, 'rp:' + suffix);
    await expect(h.run()).rejects.toMatchObject({ code: 'item_unavailable' });
    expect(h.transport).not.toHaveBeenCalled();
  }
});

// 新分支可能覆盖原有神券参数，或只给长期会场支持驼峰。
it('[AC-B1-38b#3] 神券仍发频道三十四和配置编号，兼容两种回显', async () => {
  for (const field of [camel, snake]) {
    const url = base + pid + '&' + field;
    const h = wire({ mobile_url: url }, 'tmc:123456');
    expect(await h.outcome()).toMatchObject({ ok: { url } });
    const body = h.requests[0]!;
    expect(body).toMatchObject({ type: pdd.authorityUrlMethod, channel_type: 34 });
    expect(String((decode(body.tmcc_param) as { tmc_config_id: unknown }).tmc_config_id)).toBe(
      '123456',
    );
    await reject({ mobile_url: url + '&customParameters=' + other }, 'tmc:123456');
  }
});

// 只看第一个参数或只核对一种拼写，会放过另一份他人归因。
it('[AC-B1-38b#4] 两种标识混用或重复时逐个核对，任一冲突即拒绝', async () => {
  for (const fields of [
    'customParameters=' + other,
    camel + '&custom_parameters=' + other,
    snake + '&customParameters=' + other,
    camel + '&customParameters=' + other,
    'customParameters=' + other + '&' + camel,
    snake + '&custom_parameters=' + other,
  ])
    await reject({ mobile_url: base + pid + '&' + fields, schema_url: schema });
  for (const value of invalidValues) {
    await reject({ mobile_url: mobile + '&custom_parameters=' + value, schema_url: schema });
    await reject({
      mobile_url: base + pid + '&' + snake + '&customParameters=' + value,
      schema_url: schema,
    });
  }
});

// 直接比较 JSON 字符串会误拒键序不同的本人标识，只查 uid 又会漏掉场景变化。
it('[AC-B1-38b#5] 允许键序变化和重复一致值，拒绝增删键、错场景及坏格式', async () => {
  const reordered = encode({ sc: custom.sc, app: custom.app, uid: custom.uid });
  const url = mobile + '&' + pid + '&' + snake + '&customParameters=' + reordered;
  expect(await wire({ mobile_url: url }).outcome()).toMatchObject({ ok: { url } });
  for (const value of invalidValues)
    await reject({ mobile_url: base + pid + '&customParameters=' + value });
});

// 缺少一类凭证或只核对首个推广位仍返回主链。
it('[AC-B1-38b#6] 推广位和标识缺一不可，每个推广位均须属于本人', async () => {
  for (const bad of [
    pid,
    camel,
    'pid=&' + camel,
    query + '&pid=other',
    'pid=other&' + query,
    query + '&pid=',
  ])
    await reject({ mobile_url: base + bad, schema_url: schema });
});

// 协议地址未经核验就透传，或单个坏协议地址连带废弃主链。
it('[AC-B1-38b#7] 协议地址单独核验，冲突或缺失归因只丢协议地址', async () => {
  for (const bad of [
    pid,
    camel,
    query + '&pid=other',
    query + '&pid=',
    ...invalidValues.map((value) => query + '&custom_parameters=' + value),
    ...invalidValues.map((value) => pid + '&' + snake + '&customParameters=' + value),
    query + '&custom_parameters=' + other,
    query + '&customParameters=' + other,
    pid + '&customParameters=' + other,
  ]) {
    const h = wire({ mobile_url: mobile, schema_url: pdd.schema + '?' + bad });
    expect(await h.outcome()).toEqual({ ok: { url: mobile } });
  }
});

// 忽略只有 url 的响应，或直接信任网页地址。
it('[AC-B1-38b#8] 七个频道仅返回网页时也核对域名、推广位和标识', async () => {
  for (const channel of [16, 39, 42, 46, 56, 58, 59]) {
    for (const row of [{ url: mobile }, { mobile_url: null, url: mobile }]) {
      expect(await wire(row, 'rp:' + channel).outcome()).toMatchObject({ ok: { url: mobile } });
    }
  }
  for (const url_list of [[], [{}]]) {
    const h = activity({ rp_promotion_url_generate_response: { url_list } }, 'rp:58');
    await expect(h.run()).rejects.toBeInstanceOf(UnionError);
  }
  for (const url of [
    mobile.replace('.com/', '.com.invalid/'),
    mobile.replace('https:', 'http:'),
    base + camel,
    base + pid,
    mobile + '&pid=other',
    mobile + '&custom_parameters=' + other,
  ])
    await reject({ url }, 'rp:46');
});

// 先挑可用链接会让备用网页掩盖移动地址归因冲突。
it('[AC-B1-38b#9] 优先移动地址，移动地址不合格时禁止回退网页', async () => {
  const url = mobile.replace('/venue', '/fallback');
  expect(await wire({ mobile_url: mobile, url }).outcome()).toMatchObject({ ok: { url: mobile } });
  for (const bad of [base + pid, mobile + '&pid=other', mobile.replace('.com/', '.invalid/')])
    await reject({ mobile_url: bad, url });
});

// 把会场下线当成上游故障，或把同接口的备案错误也误判为下线。
it('[AC-B1-38b#23] 仅活动转链的 50001/2 表示会场下线，其他错误保留原分类', async () => {
  for (const cast of [Number, String]) {
    const error_code = cast(50001);
    const offline = { error_response: { error_code, sub_code: cast(2) } };
    for (const ref of ['rp:58', 'tmc:123456']) {
      const h = activity(offline, ref);
      const result = h.run();
      await expect(result).rejects.toBeInstanceOf(UnionError);
      await expect(result).rejects.toMatchObject({ code: 'item_unavailable' });
      expect(h.transport).toHaveBeenCalled();
      for (const sub_code of [undefined, cast(3000000), cast(60001)]) {
        const reply = { error_response: { error_code, sub_code } };
        await expect(activity(reply, ref).run()).rejects.toMatchObject({
          code: sub_code === cast(60001) ? 'upstream_rejected' : 'upstream_unavailable',
        });
      }
    }
    await expect(pdd.setup(offline).adapter.pddAuthorityUrl(who, pdd.ctx)).rejects.toMatchObject({
      code: 'upstream_unavailable',
    });
  }
});
