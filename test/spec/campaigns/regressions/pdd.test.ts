import { expect, it } from 'vitest';
import * as pdd from '../../union/pdd-convert/kit.ts';
import { response } from '../../union/taobao-shop-convert/kit.ts';

it('[AC-B1-38#312] 拼多多第三页声明仍有一条但缺列表，拒绝整次采集', async () => {
  const h = pdd.setup({});
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: String(i + 1),
    name: '合成专场',
    start_time: '2032-04-05 00:01:02',
    end_time: '2032-04-06 00:01:02',
    type: 1,
  }));
  h.transport
    .mockResolvedValueOnce(
      response({ tmc_aty_list_response: { total: 101, tmc_aty_vo_list: rows } }),
    )
    .mockResolvedValueOnce(
      response({
        tmc_aty_list_response: {
          total: 101,
          tmc_aty_vo_list: rows.map((row, i) => ({ ...row, id: String(i + 51) })),
        },
      }),
    )
    .mockResolvedValueOnce(response({ tmc_aty_list_response: { total: 101 } }));
  await expect(h.adapter.listActivities(pdd.ctx)).rejects.toMatchObject({
    code: 'upstream_unavailable',
  });
  expect(h.transport).toHaveBeenCalledTimes(3);
});
it('[AC-B1-38#313] 拼多多白名单会场地址带编码后的其他推广位时拒绝', async () => {
  const h = pdd.setup(
    pdd.authorityReply({
      mobile_url: 'https://mobile.yangkeduo.com/venue?source=activity&%70id=987654%5F123456',
    }),
  );
  const who = new pdd.TestIdentity({ app: 'n', uid: 'abcd1234', sc: 'self_buy' });
  await expect(
    h.adapter.convertActivity({ targetRef: 'tmc:123' }, who, pdd.ctx),
  ).rejects.toMatchObject({ code: 'invalid_dto' });
  expect(h.transport).toHaveBeenCalledTimes(1);
});

it('[AC-B1-38#354] 声明仍有活动却返回空数组时不能把残缺的采集算成功', async () => {
  const h = pdd.setup({});
  h.transport.mockResolvedValueOnce(
    response({ tmc_aty_list_response: { total: 1, tmc_aty_vo_list: [] } }),
  );
  await expect(h.adapter.listActivities(pdd.ctx)).rejects.toMatchObject({
    code: 'upstream_unavailable',
  });
  expect(h.transport).toHaveBeenCalledTimes(1);
});

// 抓住遇到短页就停止采集，或已取齐总数仍请求下一页的实现。
it('[AC-B1-38#318] 拼多多首屏仅返回四十九条时按总数决定是否继续翻页', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: String(i + 1),
    name: '合成专场',
    start_time: '2032-04-05 00:01:02',
    end_time: '2032-04-06 00:01:02',
    type: 1,
  }));
  for (const total of [60, 49]) {
    const h = pdd.setup({});
    const page = (items: typeof rows) =>
      response({ tmc_aty_list_response: { total, tmc_aty_vo_list: items } });
    h.transport.mockResolvedValueOnce(page(rows.slice(0, 49)));
    if (total > 49) h.transport.mockResolvedValueOnce(page(rows.slice(49)));
    const activities = await h.adapter.listActivities(pdd.ctx);
    expect(h.transport).toHaveBeenCalledTimes(total > 49 ? 2 : 1);
    expect(activities).toHaveLength(total);
    expect(activities.map((item) => item.activityId).sort()).toEqual(
      rows
        .slice(0, total)
        .map((row) => row.id)
        .sort(),
    );
  }
});
