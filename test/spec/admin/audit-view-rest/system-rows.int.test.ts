import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createSystemAuditWriter } from '../../../../apps/api/src/modules/admin/infra/system-audit.ts';
import { append, detail, page, setup } from '../audit-query/kit.ts';
import { windowAt } from '../audit-view-funds-auth/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { singleBound } from '../system-audit/kit.ts';

const h = useHarness();

async function expectSystemPermission(
  action: string,
  targetType: string,
  prefix: string,
  after: Record<string, string> | null,
) {
  const f = await setup(h);
  const targetId = randomUUID();
  const target = `${prefix}:${targetId}`;
  const actor = 'system:settlement';
  f.clock.advanceMs(1000);
  const at = f.clock.now();
  await append(h, f.actor, { action, target, after, at });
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
        after: after ?? {},
      }),
    );

  const window = windowAt(at);
  const result = await page(f, window);
  expect(result.total).toBe(2);
  expect(result.items).toHaveLength(2);
  const adminRow = result.items.find((row) => row.actor_id === f.actor.id);
  const systemRow = result.items.find((row) => row.system_actor === actor);
  const object = { action, target_type: targetType, target_id: targetId };
  expect(adminRow).toMatchObject({ ...object, permission: 'order.claim' });
  expect(systemRow).toMatchObject({ ...object, permission: null });
  expect(await detail(f, adminRow!.id)).toMatchObject({ ...object, permission: 'order.claim' });
  expect(await detail(f, systemRow!.id)).toMatchObject({ ...object, permission: null });

  const permitted = await page(f, { ...window, permission: 'order.claim' });
  expect(permitted.total).toBe(1);
  expect(permitted.items).toEqual([adminRow]);

  for (const filter of [{ target_type: targetType }, { target_id: targetId }]) {
    const matching = await page(f, { ...window, ...filter });
    expect(matching.total).toBe(2);
    expect(matching.items).toEqual(result.items);
  }
}

it('[AC-B1-34w-SYSTEM#1] 系统行保留对象，权限为空且权限筛选只计管理员行', async () => {
  await expectSystemPermission('order_reason_sub_set', 'order', 'orders', null);
});

it('[AC-B1-34w-SYSTEM#2] 按 after 推导权限的动作也只显示并筛出管理员行的权限', async () => {
  await expectSystemPermission('rights_import_create', 'rights_import', 'rights_imports', {
    kind: 'rights',
  });
});
