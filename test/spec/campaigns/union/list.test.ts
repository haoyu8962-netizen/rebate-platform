import { expect, it } from 'vitest';
import {
  UnionError,
  type UnionAdapter,
  type CallCtx,
} from '../../../../apps/api/src/modules/union/domain/types.ts';
import * as jd from '../../union/jd-convert/kit.ts';
import { formFields } from '../../union/jd-core/kit.ts';
import * as tb from '../../union/taobao-shop-convert/kit.ts';
import * as pdd from '../../union/pdd-convert/kit.ts';

const id = '90071992547409931';
const material = '90071992547409937';
const title = '合成会场';
const start = '2032-04-05 00:01:02';
const end = '2032-04-06 00:01:02';
const startMs = Date.parse('2032-04-05T00:01:02+08:00');
const endMs = startMs + 86400000;
const url = 'https://pro.m.jd.com/synthetic';
const cover = '//cover.invalid/synthetic';
const foreign = 'https://s.click.taobao.com/synthetic?pid=mm_900_901_902';
const rows = {
  jd: {
    id,
    title: ' ' + title + ' ',
    platformType: '2',
    advantage: ' 摘要 ',
    content: ' 规则 ',
    urlM: url,
    imgList: [{ imgUrl: cover }],
    startTime: startMs,
    endTime: String(endMs),
  },
  taobao: {
    activityId: id,
    activityName: ' ' + title + ' ',
    activityInfo: ' 摘要 ',
    activityStartTime: start,
    activityEndTime: end,
    promotionSceneId: material,
    activityLink: foreign,
    materialLink: 'http:' + cover,
  },
  pdd: { id, name: ' ' + title + ' ', start_time: start, end_time: end, type: 1 },
};
type Platform = keyof typeof rows;
type Row = Record<string, unknown>;
function list(adapter: UnionAdapter, ctx: CallCtx) {
  expect(adapter.listActivities).toBeTypeOf('function');
  return adapter.listActivities!({ ...ctx, purpose: 'pool_refresh' });
}
// Preserve the upstream numeric tokens even beyond Number.MAX_SAFE_INTEGER.
function raw(data: unknown) {
  return JSON.stringify(data)
    .replaceAll('"' + id + '"', id)
    .replaceAll('"' + material + '"', material);
}
function page(platform: Platform, items: Row[], total?: number) {
  if (platform === 'jd')
    return tb.response({
      jd_union_open_activity_query_responce: {
        code: '0',
        queryResult: raw({ code: 200, data: items }),
      },
    });
  const body =
    platform === 'taobao'
      ? tb.envelope(items)
      : {
          tmc_aty_list_response: {
            total: total ?? (items.length === 50 ? 1000 : items.length),
            tmc_aty_vo_list: items,
          },
        };
  return { ...tb.response(body), body: raw(body) };
}
function fixture(platform: Platform) {
  if (platform === 'jd') {
    const h = jd.wire();
    h.clock.set('2026-10-29T16:01:02.000Z');
    return { transport: h.transport, run: () => list(h.adapter, jd.ctx) };
  }
  if (platform === 'taobao') {
    const h = tb.setup();
    return { transport: h.dataokeTransport, run: () => list(h.adapter, tb.ctx) };
  }
  const h = pdd.setup({});
  return { transport: h.transport, run: () => list(h.adapter, pdd.ctx) };
}
function numbered(platform: Platform, n: number): Row {
  return { ...rows[platform], [platform === 'taobao' ? 'activityId' : 'id']: String(n) };
}
function full(platform: Platform) {
  return Array.from({ length: platform === 'taobao' ? 20 : 50 }, (_, i) =>
    numbered(platform, i + 1),
  );
}
function jdRequest(request: Parameters<typeof formFields>[0]) {
  const fields = formFields(request);
  expect(fields.method).toBe('jd.union.open.activity.query');
  return (JSON.parse(fields['360buy_param_json']!) as { activityReq: Record<string, unknown> })
    .activityReq;
}
it('[AC-B1-38#1] 京东按北京日查询十六天，兼容两种嵌套列表，跨日保留首条并过滤仅电脑端和坏时间', async () => {
  const h = fixture('jd');
  const nested = (activityResp: unknown) =>
    tb.response({
      jd_union_open_activity_query_responce: {
        code: '0',
        queryResult: raw({ code: 200, data: { activityResp } }),
      },
    });
  h.transport
    .mockResolvedValue(page('jd', []))
    .mockResolvedValueOnce(nested(rows.jd))
    .mockResolvedValueOnce(
      nested([
        { ...rows.jd, title: '重复' },
        { ...numbered('jd', 2), platformType: 1 },
        { ...numbered('jd', 3), startTime: endMs },
        {
          ...numbered('jd', 4),
          urlM: 'https://jd.com.invalid/x',
          imgList: [{ imgUrl: 'http:' + cover }],
        },
      ]),
    );
  const result = await h.run();
  expect(result).toHaveLength(2);
  expect(result).toContainEqual(
    expect.objectContaining({ activityId: '4', targetRef: null, coverUrl: null }),
  );
  const first = result.find((r) => r.activityId === id)!;
  expect(first).toMatchObject({
    title,
    summary: '摘要',
    rules: '规则',
    coverUrl: 'https:' + cover,
    targetRef: url,
  });
  expect([Date.parse(first.startAt), Date.parse(first.endAt)]).toEqual([startMs, endMs]);
  const requests = h.transport.mock.calls.map(([r]) => jdRequest(r));
  expect(requests).toHaveLength(16);
  for (let i = 0; i < 16; i++)
    expect(requests).toContainEqual(
      expect.objectContaining({
        pageIndex: 1,
        pageSize: 50,
        poolId: 1,
        activeDate: new Date(Date.UTC(2026, 9, 30 + i))
          .toISOString()
          .slice(0, 10)
          .replaceAll('-', ''),
      }),
    );
});
it('[AC-B1-38#2] 淘宝保留两个长整数，按北京时间解析，剔除他人推广地址、明文封面与坏条目', async () => {
  const h = fixture('taobao');
  h.transport.mockResolvedValue(
    page('taobao', [
      rows.taobao,
      { ...rows.taobao, activityName: '重复' },
      { ...numbered('taobao', 2), activityName: '  ' },
      { ...numbered('taobao', 3), activityStartTime: '坏时间' },
    ]),
  );
  const result = await h.run();
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    activityId: id,
    title,
    summary: '摘要',
    targetRef: material,
    coverUrl: null,
  });
  expect(JSON.stringify(result)).not.toMatch(/activityLink|mm_900_901_902|s\.click\.taobao\.com/);
  expect([Date.parse(result[0]!.startAt), Date.parse(result[0]!.endAt)]).toEqual([startMs, endMs]);
  expect(h.transport).toHaveBeenCalledTimes(1);
  const request = tb.sent(h.transport);
  expect(request.method).toBe('GET');
  expect(new URL(request.url).pathname).toBe('/api/category/get-tb-topic-list');
  expect(tb.queryFields(request)).toMatchObject({
    version: 'v1.2.0',
    pageId: '1',
    pageSize: '20',
    sort: '1',
  });
});
it('[AC-B1-38#3] 拼多多按北京时间查询前六天至后七天，长编号生成会场标识，去重并跳过倒置时间', async () => {
  const h = fixture('pdd');
  h.transport.mockResolvedValue(
    page('pdd', [
      rows.pdd,
      { ...rows.pdd, name: '重复' },
      { ...numbered('pdd', 2), start_time: end, end_time: start },
    ]),
  );
  const result = await h.run();
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    activityId: id,
    title,
    targetRef: 'tmc:' + id,
    summary: null,
    rules: null,
    coverUrl: null,
  });
  expect([Date.parse(result[0]!.startAt), Date.parse(result[0]!.endAt)]).toEqual([startMs, endMs]);
  expect(h.transport).toHaveBeenCalledTimes(1);
  expect(JSON.parse(tb.sent(h.transport).body!)).toMatchObject({
    type: 'pdd.ddk.tmc.activity.list',
    page_num: 1,
    page_size: 50,
    start_time_lower: '2032-03-30 14:07:08',
    start_time_upper: '2032-04-12 14:07:08',
  });
});
it('[AC-B1-38#4] 京东每天最多四页，日期切换后页号从一开始', async () => {
  const h = fixture('jd');
  h.transport.mockResolvedValue(page('jd', []));
  for (let n = 0; n < 64; n++) h.transport.mockResolvedValueOnce(page('jd', full('jd')));
  expect(await h.run()).toHaveLength(50);
  const requests = h.transport.mock.calls.map(([r]) => jdRequest(r));
  expect(requests).toHaveLength(64);
  const days = new Set(requests.map((r) => r.activeDate));
  expect(days.size).toBe(16);
  for (const day of days)
    expect(requests.filter((r) => r.activeDate === day).map((r) => r.pageIndex)).toEqual([
      1, 2, 3, 4,
    ]);
});
it('[AC-B1-38#5] 淘宝和拼多多满页继续但最多五页，跨页去重', async () => {
  for (const platform of ['taobao', 'pdd'] as const) {
    const h = fixture(platform);
    h.transport.mockResolvedValue(page(platform, []));
    for (let n = 0; n < 5; n++) h.transport.mockResolvedValueOnce(page(platform, full(platform)));
    expect(await h.run()).toHaveLength(full(platform).length);
    expect(
      h.transport.mock.calls.map(([r]) =>
        platform === 'taobao'
          ? Number(tb.queryFields(r).pageId)
          : (JSON.parse(r.body!) as { page_num: number }).page_num,
      ),
    ).toEqual([1, 2, 3, 4, 5]);
  }
});
it('[AC-B1-38#6] 三平台空页合法，京东无数据码只结束当天', async () => {
  for (const platform of ['jd', 'taobao', 'pdd'] as const) {
    const h = fixture(platform);
    h.transport.mockResolvedValue(
      platform === 'jd'
        ? tb.response({
            jd_union_open_activity_query_responce: {
              code: '0',
              queryResult: jd.failure('1002003'),
            },
          })
        : page(platform, []),
    );
    expect(await h.run()).toEqual([]);
    expect(h.transport).toHaveBeenCalledTimes(platform === 'jd' ? 16 : 1);
  }
});
it('[AC-B1-38#7] 三平台后续页失败均抛联盟错误，不能交付已收到的第一页', async () => {
  for (const platform of ['jd', 'taobao', 'pdd'] as const) {
    const h = fixture(platform);
    h.transport
      .mockResolvedValueOnce(page(platform, full(platform)))
      .mockResolvedValue(tb.response({}, 503));
    await expect(h.run()).rejects.toBeInstanceOf(UnionError);
    expect(h.transport.mock.calls.length).toBeGreaterThan(1);
  }
});

it('[AC-B1-38#31] 淘宝未接大淘客时拒绝采集，不向官方接口索取列表', async () => {
  const h = tb.setup({ withSource: false });
  await expect(list(h.adapter, tb.ctx)).rejects.toBeInstanceOf(UnionError);
  expect(h.taobaoTransport).not.toHaveBeenCalled();
});
it('[AC-B1-38#32] 满页后的短页仍收录新活动，标题去空白后截至一百字', async () => {
  for (const platform of ['taobao', 'pdd'] as const) {
    const h = fixture(platform);
    const name = platform === 'taobao' ? 'activityName' : 'name';
    const tail = { ...numbered(platform, 101), [name]: '  ' + '甲'.repeat(101) };
    const first = full(platform);
    const total = first.length + 1;
    h.transport
      .mockResolvedValue(page(platform, []))
      .mockResolvedValueOnce(page(platform, first, total))
      .mockResolvedValueOnce(page(platform, [tail], total));
    expect(await h.run()).toContainEqual(
      expect.objectContaining({ activityId: '101', title: '甲'.repeat(100) }),
    );
    expect(h.transport).toHaveBeenCalledTimes(2);
  }
});
it('[AC-B1-38#33] 京东活动摘要和规则超长时分别保留前五百和两千字', async () => {
  const h = fixture('jd');
  const summary = '摘'.repeat(500);
  const rules = '规'.repeat(2000);
  h.transport
    .mockResolvedValue(page('jd', []))
    .mockResolvedValueOnce(
      page('jd', [{ ...rows.jd, advantage: summary + '尾', content: rules + '尾' }]),
    );
  expect(await h.run()).toEqual([expect.objectContaining({ activityId: id, summary, rules })]);
});

// 首页缺少 data 时，不能将响应当作空列表。
it('[AC-B1-38#35] 淘宝大淘客活动列表首页缺少数据字段时整次采集失败', async () => {
  const h = fixture('taobao');
  const missing = tb.envelope();
  delete missing.data;
  h.transport.mockResolvedValue(tb.response(missing));
  await expect(h.run()).rejects.toBeInstanceOf(UnionError);
  expect(h.transport).toHaveBeenCalledTimes(1);
});
