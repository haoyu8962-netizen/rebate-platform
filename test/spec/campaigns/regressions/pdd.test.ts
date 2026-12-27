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
