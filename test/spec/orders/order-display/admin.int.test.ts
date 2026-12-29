import { sql } from 'kysely';
import * as writes from '../admin-mounts/kit.ts';
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { detail, order, page, setup } from '../admin-orders-read/kit.ts';
const h = useHarness();
const shop = { shop_id: 'shop-example', shop_name: '样品店' };
const params = {
  pid: 'slot-example',
  custom_params: 'pdd-example',
  sub_union_id: 'jd-example',
  relation_id: 'taobao-example',
};
const keys = ['shop_name', 'shop_id', 'service_fee_fen', 'pid', 'union_user_param'];

async function expectShopColumn() {
  const { rows } = await sql<{ column_name: string }>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'orders'
  `.execute(h.db);
  expect(
    rows.map((row) => row.column_name),
    'app.orders',
  ).toContain('shop_name');
}

it('[AC-B1-08zzp#14] 后台详情按平台只取对应标识，零服务费保留，缺值与列表均省略键', async () => {
  await expectShopColumn();
  const s = await setup(h);
  for (const platform of ['pdd', 'jd', 'taobao'] as const) {
    const row = await order(s, { platform, ...shop, ...params, service_fee_fen: 0n });
    const d = await detail(await s.get({}, row.order_id));
    expect(d).toMatchObject({
      ...shop,
      pid: params.pid,
      service_fee_fen: 0,
      union_user_param: platform + '-example',
    });
    for (const other of ['pdd', 'jd', 'taobao'])
      if (other !== platform) expect(JSON.stringify(d)).not.toContain(other + '-example');
  }
  const absent = await order(s, { platform: 'pdd', custom_params: '' });
  const d = await detail(await s.get({}, absent.order_id));
  const p = await page(await s.get());
  expect(p.items).toHaveLength(4);
  for (const item of [d, ...p.items]) for (const key of keys) expect(item).not.toHaveProperty(key);
});

it('[AC-B1-08zzp#15] 仅用户查询权限可核对店铺与服务费，不能获取推广位或联盟标识', async () => {
  await expectShopColumn();
  const s = await setup(h, { grants: ['user.lookup'] });
  const row = await order(s, { ...shop, ...params, service_fee_fen: 385n });
  const d = await detail(await s.get({ user_id: s.userId }, row.order_id));
  expect(d).toMatchObject({ ...shop, service_fee_fen: 385 });
  expect(d).not.toHaveProperty('pid');
  expect(d).not.toHaveProperty('union_user_param');
  for (const value of Object.values(params)) expect(JSON.stringify(d)).not.toContain(value);
});

it('[AC-B1-08zzp#19] 仅暂停或改派权限的写入响应保留店铺，隐藏推广位与联盟标识', async () => {
  await expectShopColumn();
  for (const action of ['hold', 'reassign'] as const) {
    const s = await writes.setup(h, { grants: writes.GRANTS[action] });
    const patch = { ...shop, pid: params.pid, sub_union_id: params.sub_union_id };
    const row =
      action === 'hold' ? await writes.attributedOrder(s, patch) : await writes.seedOrder(s, patch);
    const body =
      action === 'hold'
        ? { reason_code: 'CS', note: writes.NOTE, expected_row_version: row.row_version }
        : {
            user_id: s.userId,
            expected_user_id: null,
            expected_locked: row.locked,
            reason: writes.REASON,
          };
    const response = await s.post(
      writes.orderPath(row.order_id, action),
      body,
      await writes.allowed(s, action),
    );
    const d = await writes.accepted(response, writes.ANSWER[action]);
    expect(d).toMatchObject(shop);
    expect(d).not.toHaveProperty('pid');
    expect(d).not.toHaveProperty('union_user_param');
  }
});
