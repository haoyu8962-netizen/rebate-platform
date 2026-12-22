import { it } from 'vitest';
import {
  newPoolId,
  send,
  setup,
  success,
  useHarness,
  type Pool,
} from '../../catalog/product-pool-admin/kit.ts';
import { expectView, reader, windowAt } from '../audit-view-funds-auth/kit.ts';

const h = useHarness();

it('[AC-B1-34w-CHAIN#8] 新增商品池后可按三栏查询操作日志', async () => {
  const f = await setup(h);
  const id = newPoolId();
  await success<Pool>(await send(f, 'createPool', {}, { pool_id: id, name: '首页爆款' }));
  const at = f.clock.now();
  await expectView(await reader(h, f.appId), windowAt(at), {
    action: 'product_pool_create',
    target_type: 'product_pool',
    target_id: id,
    permission: 'content.pool',
  });
});
