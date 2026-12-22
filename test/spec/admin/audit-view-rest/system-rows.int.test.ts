import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createSystemAuditWriter } from '../../../../apps/api/src/modules/admin/infra/system-audit.ts';
import { append, detail, page, setup } from '../audit-query/kit.ts';
import { windowAt } from '../audit-view-funds-auth/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { singleBound } from '../system-audit/kit.ts';

const h = useHarness();

it('[AC-B1-34w-SYSTEM#1] 系统行保留对象，权限为空且权限筛选只计管理员行', async () => {
  const f = await setup(h);
  const orderId = randomUUID();
  const action = 'order_reason_sub_set';
  const target = `orders:${orderId}`;
  const actor = 'system:settlement';
  f.clock.advanceMs(1000);
  const at = f.clock.now();
  await append(h, f.actor, { action, target, at });
  const writer = createSystemAuditWriter({ clock: f.clock });
  await singleBound(h.db)
    .transaction()
    .execute((trx) =>
      writer.appendAction(trx, {
        appId: f.appId,
        actor,
        action,
        target,
        before: {},
        after: {},
      }),
    );

  const window = windowAt(at);
  const result = await page(f, window);
  expect(result.total).toBe(2);
  expect(result.items).toHaveLength(2);
  const adminRow = result.items.find((row) => row.actor_id === f.actor.id);
  const systemRow = result.items.find((row) => row.system_actor === actor);
  const object = { action, target_type: 'order', target_id: orderId };
  expect(adminRow).toMatchObject({ ...object, permission: 'order.claim' });
  expect(systemRow).toMatchObject({ ...object, permission: null });
  expect(await detail(f, adminRow!.id)).toMatchObject({ ...object, permission: 'order.claim' });
  expect(await detail(f, systemRow!.id)).toMatchObject({ ...object, permission: null });

  const permitted = await page(f, { ...window, permission: 'order.claim' });
  expect(permitted.total).toBe(1);
  expect(permitted.items).toEqual([adminRow]);

  for (const filter of [{ target_type: 'order' }, { target_id: orderId }]) {
    const matching = await page(f, { ...window, ...filter });
    expect(matching.total).toBe(2);
    expect(matching.items).toEqual(result.items);
  }
});
