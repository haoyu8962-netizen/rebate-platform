import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import {
  UnionIdentity,
  type CallCtx,
  type RegisteredPlatform,
  type UnionEndpoint,
} from '../domain/types.ts';
import { DataokeClient } from './dataoke/dataoke-client.ts';
import { JdUnionAdapter } from './jd/jd-adapter.ts';
import { PddUnionAdapter } from './pdd/pdd-adapter.ts';
import type { UnionTransport, UnionTransportRequest } from './replay.ts';
import { TaobaoUnionAdapter } from './taobao/taobao-adapter.ts';

// 合成值，不是录制（B1-38）。规则测试在 test/spec/campaigns/**，这里只补号码精度、报文形状与不发请求的细节。
const clock = new FixedClock('2026-12-27T18:00:00.000Z'); // 北京时间 12-28 02:00
const ctx: CallCtx = { appId: 'unit-app', requestId: 'unit-req', purpose: 'pool_refresh' };
/** 超过 JS 安全整数：经过 number 就会变成 …276。 */
const BIG_ID = '20150318019999275';

function endpoint(platform: RegisteredPlatform): UnionEndpoint {
  return { platform, mode: 'live', baseUrl: 'https://gateway.invalid/', quotaKey: 'unit' };
}

function transportOf(answer: (request: UnionTransportRequest) => string) {
  return vi.fn<UnionTransport>(async (request) => ({
    status: 200,
    headers: {},
    body: answer(request),
  }));
}

function jd(answer: (request: UnionTransportRequest) => string) {
  const transport = transportOf(answer);
  const credentials = async () => ({ appKey: 'k', appSecret: 'plain-plain' });
  const options = { credentials, transport, clock, endpoint: endpoint('jd'), siteId: '4000123' };
  return { adapter: new JdUnionAdapter(options), transport };
}

function jdBody(name: string, key: string, inner: string): string {
  return JSON.stringify({ [`jd_union_open_${name}_responce`]: { code: '0', [key]: inner } });
}

function jdParameters(request: UnionTransportRequest): Record<string, Record<string, unknown>> {
  const text = new URLSearchParams(request.body).get('360buy_param_json')!;
  return JSON.parse(text) as Record<string, Record<string, unknown>>;
}

function pdd(answer: (request: UnionTransportRequest) => string) {
  const transport = transportOf(answer);
  const credentials = async () => ({ clientId: 'c', clientSecret: 'plain-plain' });
  const options = { credentials, transport, clock, endpoint: endpoint('pdd') };
  return { adapter: new PddUnionAdapter(options), transport };
}

function taobao(answer: (request: UnionTransportRequest) => string) {
  const transport = transportOf(answer);
  const credentials = async () => ({ appKey: 'k', appSecret: 'plain-plain' });
  const orderSource = new DataokeClient({
    credentials,
    transport,
    clock,
    random: () => 1,
    baseUrl: 'https://dataoke.invalid',
  });
  const options = { credentials, transport, clock, endpoint: endpoint('taobao'), orderSource };
  return { adapter: new TaobaoUnionAdapter(options), transport };
}

class UnitIdentity extends UnionIdentity {
  readonly subUnionId?: string;
  readonly custom_parameters?: Readonly<Record<string, string>>;

  constructor(
    platform: RegisteredPlatform,
    promotionSlot: string,
    keys: {
      readonly relationId?: string;
      readonly subUnionId?: string;
      readonly custom?: Readonly<Record<string, string>>;
    } = {},
  ) {
    const relationId = keys.relationId ?? null;
    super({ appId: 'unit-app', userId: 'unit-user', platform, promotionSlot, relationId });
    if (keys.subUnionId !== undefined) this.subUnionId = keys.subUnionId;
    if (keys.custom !== undefined) this.custom_parameters = keys.custom;
  }
}

const JD_ROW = {
  id: 7,
  title: ' 年货节 ',
  startTime: 1_798_300_800_000,
  endTime: '1798387200000',
  imgList: [{ imgUrl: '//img.example.invalid/a.png' }],
  urlM: 'https://pro.m.jd.com/mall/active/x/index.html',
};

it('[B1-38-UNIT#1] 京东从北京日的今天起逐日查 16 天，1002003 是空页，跨日同一活动只留一条', async () => {
  const { adapter, transport } = jd((request) => {
    const day = jdParameters(request).activityReq!.activeDate;
    const found = day === '20261228' || day === '20261229';
    const inner = found
      ? { code: 200, data: { activityResp: { ...JD_ROW, title: `${JD_ROW.title}${String(day)}` } } }
      : { code: 1002003, message: 'x' };
    return jdBody('activity_query', 'queryResult', JSON.stringify(inner));
  });
  expect(await adapter.listActivities(ctx)).toEqual([
    {
      activityId: '7',
      title: '年货节 20261228',
      summary: null,
      rules: null,
      coverUrl: 'https://img.example.invalid/a.png',
      startAt: '2026-12-27T00:00:00+08:00',
      endAt: '2026-12-28T00:00:00+08:00',
      targetRef: JD_ROW.urlM,
    },
  ]);
  const days = transport.mock.calls.map(([r]) => jdParameters(r).activityReq!.activeDate);
  expect(days).toHaveLength(16);
  expect([days[0], days[4], days[15]]).toEqual(['20261228', '20270101', '20270112']);
});

it.each([
  ['仅电脑端', { platformType: '1' }, []],
  ['开始不早于结束', { endTime: JD_ROW.startTime }, []],
  ['秒级时间', { startTime: 1_798_300_800 }, []],
  ['落地页不是京东主机', { urlM: 'https://jd.com.evil.invalid/x' }, [null]],
  ['落地页是 http', { urlM: 'http://pro.m.jd.com/x' }, [null]],
  ['落地页过长', { urlM: `https://pro.m.jd.com/${'x'.repeat(2048)}` }, [null]],
])('[B1-38-UNIT#2] 京东行：%s', async (_label, change, targets) => {
  const inner = JSON.stringify({ code: 200, data: [{ ...JD_ROW, ...change }] });
  const { adapter } = jd(() => jdBody('activity_query', 'queryResult', inner));
  const found = await adapter.listActivities(ctx);
  expect(found.map((activity) => activity.targetRef)).toEqual(targets);
});

it('[B1-38-UNIT#3] 京东会场转链带 subUnionId；没有它、或会场不是京东主机都不发请求；原始会场地址不当结果', async () => {
  let clickURL = 'https://union-click.jd.com/jdc?e=unit';
  const { adapter, transport } = jd(() =>
    jdBody('promotion_common_get', 'getResult', JSON.stringify({ code: 200, data: { clickURL } })),
  );
  const who = new UnitIdentity('jd', '123', { subUnionId: 'n_abc' });
  const req = { targetRef: JD_ROW.urlM };
  await expect(
    adapter.convertActivity(req, new UnitIdentity('jd', '123'), ctx),
  ).rejects.toMatchObject({ code: 'invalid_identity' });
  await expect(
    adapter.convertActivity({ targetRef: 'https://evil.invalid/' }, who, ctx),
  ).rejects.toMatchObject({ code: 'invalid_dto' });
  expect(transport).not.toHaveBeenCalled();
  expect(await adapter.convertActivity(req, who, ctx)).toEqual({ url: clickURL });
  expect(jdParameters(transport.mock.calls[0]![0]).promotionCodeReq).toEqual({
    materialId: JD_ROW.urlM,
    siteId: '4000123',
    positionId: 123,
    sceneId: 1,
    subUnionId: 'n_abc',
  });
  clickURL = JD_ROW.urlM;
  await expect(adapter.convertActivity(req, who, ctx)).rejects.toMatchObject({
    code: 'invalid_dto',
  });
  const onClickHost = { targetRef: 'https://u.jd.com/venue' };
  for (const tail of ['', '?', '#top']) {
    clickURL = `https://U.JD.com/a/../venue${tail}`;
    await expect(adapter.convertActivity(onClickHost, who, ctx)).rejects.toMatchObject({
      code: 'invalid_dto',
    });
  }
  clickURL = 'https://u.jd.com/converted';
  expect(await adapter.convertActivity(onClickHost, who, ctx)).toEqual({ url: clickURL });
});

const TOPIC = `"activityName":"会场","activityStartTime":"2026-12-28 00:00:00",
  "activityEndTime":"2026-12-31 23:59:59","activityLink":"https://s.click.taobao.com/foreign"`;

it.each([
  ['数字 id', `[{"promotionSceneId":${BIG_ID},${TOPIC}}]`],
  ['字符串 id，再包一层', `{"status":0,"data":[{"promotionSceneId":"${BIG_ID}",${TOPIC}}]}`],
])('[B1-38-UNIT#4] 淘宝活动 id 不丢精度，不带出 activityLink：%s', async (_label, data) => {
  const { adapter } = taobao(() => `{"code":0,"data":${data}}`);
  const found = await adapter.listActivities(ctx);
  expect(found).toMatchObject([
    { activityId: BIG_ID, targetRef: BIG_ID, startAt: '2026-12-28T00:00:00+08:00' },
  ]);
  expect(JSON.stringify(found)).not.toContain('foreign');
});

it('[B1-38-UNIT#10] 淘宝行没有 promotionSceneId：用 id 展示，不能转链', async () => {
  const { adapter } = taobao(() => `{"code":0,"data":[{"id":${BIG_ID},${TOPIC}},{${TOPIC}}]}`);
  const found = await adapter.listActivities(ctx);
  expect(found.map((a) => [a.activityId, a.targetRef])).toEqual([[BIG_ID, null]]);
});

it('[B1-38-UNIT#5] 淘宝翻过最后一页没有 data 算翻完；第 1 页没有 data 是故障', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => `{"promotionSceneId":"${i + 1}",${TOPIC}}`);
  const { adapter } = taobao((request) =>
    new URL(request.url).searchParams.get('pageId') === '1'
      ? `{"code":0,"data":[${rows.join(',')}]}`
      : '{"code":0,"data":null}',
  );
  expect(await adapter.listActivities(ctx)).toHaveLength(20);
  const empty = taobao(() => '{"code":0,"data":null}');
  await expect(empty.adapter.listActivities(ctx)).rejects.toMatchObject({
    code: 'upstream_unavailable',
  });
});

it('[B1-38-UNIT#6] 淘宝会场转链：参数、失效会场的分类、没有 relation_id 不发请求', async () => {
  let body = JSON.stringify({
    tbk_activity_info_get_response: {
      data: { short_click_url: 'https://s.click.taobao.com/unit' },
    },
  });
  const { adapter, transport } = taobao(() => body);
  const who = new UnitIdentity('taobao', 'mm_1_2_3', { relationId: '99' });
  const req = { targetRef: BIG_ID };
  await expect(
    adapter.convertActivity(req, new UnitIdentity('taobao', 'mm_1_2_3'), ctx),
  ).rejects.toMatchObject({ code: 'invalid_identity' });
  expect(transport).not.toHaveBeenCalled();
  expect(await adapter.convertActivity(req, who, ctx)).toEqual({
    url: 'https://s.click.taobao.com/unit',
  });
  const form = Object.fromEntries(new URLSearchParams(transport.mock.calls[0]![0].body));
  expect(form).toMatchObject({ activity_material_id: BIG_ID, adzone_id: '3', relation_id: '99' });
  body = JSON.stringify({
    error_response: { code: 15, sub_code: 'isv.invalid-parameter-materialId' },
  });
  await expect(adapter.convertActivity(req, who, ctx)).rejects.toMatchObject({
    code: 'item_unavailable',
  });
});

// 拼多多会场地址明文回显本人归因是合成的假设，不是录制；真实样本核对之前拼多多会场默认关闭。
const PDD_PID = '?pid=unit-pid';
const pddEcho = (text: string) => `${PDD_PID}&custom_parameters=${encodeURIComponent(text)}`;
const PDD_OWN = pddEcho('{"app":"n","uid":"abc"}');

it('[B1-38-UNIT#7] 拼多多活动 id 不丢精度，转链时原样进 tmcc_param，归档按转链记', async () => {
  const { adapter, transport } = pdd((request) =>
    request.body!.includes('pdd.ddk.tmc.activity.list')
      ? `{"tmc_aty_list_response":{"tmc_aty_vo_list":[{"id":${BIG_ID},"name":"神券",
          "start_time":"2026-12-28 00:00:00","end_time":"2026-12-29 00:00:00"}]}}`
      : JSON.stringify({
          rp_promotion_url_generate_response: {
            url_list: [
              {
                mobile_url: `https://mobile.yangkeduo.com/a${PDD_OWN}`,
                schema_url: `pinduoduo://a${PDD_OWN}`,
              },
            ],
          },
        }),
  );
  const [activity] = await adapter.listActivities(ctx);
  expect(activity).toMatchObject({ activityId: BIG_ID, targetRef: `tmc:${BIG_ID}` });
  const listed = JSON.parse(transport.mock.calls[0]![0].body!) as Record<string, unknown>;
  expect(listed).toMatchObject({
    start_time_lower: '2026-12-22 02:00:00',
    start_time_upper: '2027-01-04 02:00:00',
  });

  const req = { targetRef: activity!.targetRef! };
  const who = new UnitIdentity('pdd', 'unit-pid', { custom: { app: 'n', uid: 'abc' } });
  expect(await adapter.convertActivity(req, who, ctx)).toEqual({
    url: `https://mobile.yangkeduo.com/a${PDD_OWN}`,
    schemaUrl: `pinduoduo://a${PDD_OWN}`,
  });
  const sent = transport.mock.calls[1]![0];
  expect(JSON.parse(sent.body!)).toMatchObject({
    channel_type: 34,
    tmcc_param: `{"tmc_config_id":${BIG_ID}}`,
    custom_parameters: '{"app":"n","uid":"abc"}',
  });
  expect(sent.archive).toEqual({ appId: 'unit-app', kind: 'convert' });

  const anonymous = new UnitIdentity('pdd', 'unit-pid', { custom: { app: 'n' } });
  await expect(adapter.convertActivity(req, anonymous, ctx)).rejects.toMatchObject({
    code: 'invalid_identity',
  });
  await expect(adapter.convertActivity({ targetRef: 'tmc:x' }, who, ctx)).rejects.toMatchObject({
    code: 'item_unavailable',
  });
  expect(transport).toHaveBeenCalledTimes(2);
});

it('[B1-38-UNIT#11] 拼多多后续页缺列表或空数组：total 说还有就整次失败，说没有了才算翻完', async () => {
  const first = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    name: '神券',
    start_time: '2026-12-28 00:00:00',
    end_time: '2026-12-29 00:00:00',
  }));
  const list = (total: number, second: { readonly tmc_aty_vo_list?: readonly unknown[] }) => {
    let page = 0;
    const { adapter } = pdd(() => {
      page += 1;
      const answer = page === 1 ? { total, tmc_aty_vo_list: first } : { total, ...second };
      return JSON.stringify({ tmc_aty_list_response: answer });
    });
    return adapter.listActivities(ctx);
  };
  for (const second of [{}, { tmc_aty_vo_list: [] }]) {
    await expect(list(80, second)).rejects.toMatchObject({ code: 'upstream_unavailable' });
    expect(await list(50, second)).toHaveLength(50);
  }
});

it('[B1-38-UNIT#12] 拼多多会场地址写着别人的推广位：拒绝', async () => {
  let query = PDD_OWN.replace('unit-pid', 'other-pid');
  const { adapter } = pdd(() =>
    JSON.stringify({
      rp_promotion_url_generate_response: {
        url_list: [{ mobile_url: `https://mobile.yangkeduo.com/a${query}` }],
      },
    }),
  );
  const who = new UnitIdentity('pdd', 'unit-pid', { custom: { app: 'n', uid: 'abc' } });
  const convert = () => adapter.convertActivity({ targetRef: 'tmc:7' }, who, ctx);
  await expect(convert()).rejects.toMatchObject({ code: 'invalid_dto' });
  query = PDD_OWN;
  expect(await convert()).toEqual({ url: `https://mobile.yangkeduo.com/a${PDD_OWN}` });
});

it('[B1-38-UNIT#13] 拼多多会场回显的 custom_parameters：一致放行，缺失、冲突或解析不了时主链接拒绝、协议地址丢掉', async () => {
  const convert = (mobile: string, schema: string) => {
    const row = {
      mobile_url: `https://mobile.yangkeduo.com/a${mobile}`,
      schema_url: `pinduoduo://a${schema}`,
    };
    const { adapter } = pdd(() =>
      JSON.stringify({ rp_promotion_url_generate_response: { url_list: [row] } }),
    );
    const who = new UnitIdentity('pdd', 'unit-pid', { custom: { app: 'n', uid: 'abc' } });
    return adapter.convertActivity({ targetRef: 'tmc:7' }, who, ctx);
  };
  const same = pddEcho('{"uid":"abc","app":"n"}');
  expect(await convert(same, same)).toEqual({
    url: `https://mobile.yangkeduo.com/a${same}`,
    schemaUrl: `pinduoduo://a${same}`,
  });
  const texts = ['{"app":"n","uid":"other"}', '{"app":"n"}', 'null', '', '{'];
  const conflicting = `${same}&custom_parameters=${encodeURIComponent(texts[0]!)}`;
  for (const bad of [PDD_PID, conflicting, ...texts.map(pddEcho)]) {
    await expect(convert(bad, same)).rejects.toMatchObject({ code: 'invalid_dto' });
    expect(await convert(same, bad)).toEqual({ url: `https://mobile.yangkeduo.com/a${same}` });
  }
});
