import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createOrderPipeline } from '../../../../apps/api/src/modules/orders/index.ts';
import { selectDueSubOrders } from '../../../../apps/api/src/modules/orders/infra/snapshot-retry-store.ts';
import {
  handleSnapshotRetry,
  type SnapshotRetryDeps,
} from '../../../../apps/api/src/modules/orders/jobs/snapshot-retry.ts';
import { commission, dependencies } from '../../commission/snapshot/fixtures.ts';
import { HOUR, setupScan } from '../snapshot-retry/kit.ts';
import { prepareOrder } from '../snapshot-scene-persist/kit.ts';
import { account } from '../wiring/db-kit.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;
beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);
afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 30_000);

async function pendingTaobao(tradeId: string, scene: 'taolijin' | 'share' = 'taolijin') {
  const f = await prepareOrder(db, tradeId, { attributed: scene === 'taolijin' });
  if (scene === 'share') {
    await f.updateRegistration('share');
    await f.update({ modified_time: '2026-10-30 10:50:00' });
  }
  expect(await f.readOrder()).toMatchObject({
    platform_status: 'PAID',
    user_id: f.ownerId,
    attr_pid_scene: scene,
  });
  expect(await f.readSnapshot()).toEqual({ splits: [], totals: [] });
  const pending = await f.readRulePending();
  expect(pending).toEqual([
    expect.objectContaining({
      detail: 'commission_snapshot no published rule version',
      status: 'open',
      resolved_at: null,
    }),
  ]);

  const { deps } = dependencies({
    owner: { userId: f.ownerId, level: 'L1', status: 'active', forfeitReason: null },
    direct: null,
    indirect: null,
    warnings: [],
  });
  const create = vi.fn<SnapshotRetryDeps['snapshots']['create']>((trx, input) =>
    commission.createCommissionSnapshot(trx, input, { ...deps, clock: f.clock }),
  );
  return {
    ...f,
    create,
    pendingId: pending[0]!.id,
    scan: () =>
      handleSnapshotRetry(
        {
          id: 'synthetic-scan-scene',
          queue: 'order-sync',
          name: 'snapshot_retry',
          payload: { app_id: f.initial.app_id },
          attempt: 1,
        },
        { db, clock: f.clock, snapshots: { create }, logger: f.logger },
      ),
  };
}

it('[AC-B1-08zzk#1] 扫描按持久化的淘礼金场景补首份快照，空场景和已转人工单保持待处理', async () => {
  const f = await pendingTaobao('4920000000000000401');
  await f.updateRegistration('share');
  await f.publishRules();
  f.clock.advanceMs(HOUR + 1);
  await f.scan();

  expect(await f.readSnapshot()).toEqual({
    splits: [{ rebate_mode: 'none', raw_n_fen: 1000n }],
    totals: [{ user_share_total_fen: 0n }],
  });
  expect(await f.readRulePending()).toEqual([
    expect.objectContaining({ id: f.pendingId, status: 'resolved', resolved_at: f.clock.now() }),
  ]);

  const legacy = await pendingTaobao('4920000000000000402');
  await legacy.clearScene();
  await legacy.publishRules();
  const legacyPending = await legacy.readRulePending();
  legacy.clock.advanceMs(HOUR + 1);
  await legacy.scan();
  expect(legacy.logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ event: 'snapshot_retry_skipped', reason: 'pid_scene_unknown' }),
    expect.any(String),
  );
  expect(legacy.create).not.toHaveBeenCalled();
  expect(await legacy.readSnapshot()).toEqual({ splits: [], totals: [] });
  expect(await legacy.readRulePending()).toEqual(legacyPending);

  const manual = await pendingTaobao('4920000000000000403');
  manual.clock.advanceMs(24 * HOUR + 1);
  await manual.scan();
  expect(manual.logger.error).toHaveBeenCalledWith(
    expect.objectContaining({ event: 'order.snapshot_retry_exhausted', outcome: 'manual' }),
    expect.any(String),
  );
  manual.create.mockClear();
  await manual.publishRules();
  const manualPending = await manual.readRulePending();
  manual.clock.advanceMs(HOUR + 1);
  await manual.scan();
  expect(manual.create).not.toHaveBeenCalled();
  expect(await manual.readSnapshot()).toEqual({ splits: [], totals: [] });
  expect(await manual.readRulePending()).toEqual(manualPending);
});

it('[AC-B1-08zzk#2] 扫描按持久化的分享场景补首份普通分佣快照', async () => {
  const f = await pendingTaobao('4920000000000000404', 'share');
  await f.updateRegistration('taolijin');
  await f.publishRules();
  f.clock.advanceMs(HOUR + 1);
  await f.scan();

  expect(await f.readSnapshot()).toEqual({
    splits: [{ rebate_mode: null, raw_n_fen: 1000n }],
    totals: [{ user_share_total_fen: 500n }],
  });
  expect(await f.readRulePending()).toEqual([
    expect.objectContaining({ id: f.pendingId, status: 'resolved', resolved_at: f.clock.now() }),
  ]);
});

it('[AC-B1-08zzk#3] 有场景的淘宝单与京东单按发现时间排，空场景的淘宝单排末尾', async () => {
  const f = await setupScan(db);
  const appId = f.ctx.app_id;
  const jd = { app_id: appId, platform: 'jd', sub_order_id: f.current.sub_order_id };
  const taobaoAccount = await account(db, { app_id: appId, platform: 'taobao', status: 'active' });
  f.findBindings.mockResolvedValue([
    { user_id: f.userId, bound_at: f.incoming.paid_at!, released_at: null, cooldown_until: null },
  ]);
  const pipeline = createOrderPipeline({ ...f.deps, snapshots: f.port });
  async function addTaobao() {
    const ref = { app_id: appId, platform: 'taobao' as const, sub_order_id: randomUUID() };
    expect(
      await pipeline.process(
        {
          ...f.incoming,
          platform: ref.platform,
          sub_order_id: ref.sub_order_id,
          attr_params: {
            relation_id: 'synthetic-relation',
            sub_union_id: null,
            custom_parameters: null,
          },
        },
        { ...f.ctx, platform: 'taobao', union_account_id: taobaoAccount.id },
      ),
    ).toMatchObject({ kind: 'inserted' });
    return ref;
  }

  const legacy = await addTaobao();
  await db
    .updateTable('orders')
    .set({ attr_pid_scene: null })
    .where('app_id', '=', appId)
    .where('sub_order_id', '=', legacy.sub_order_id)
    .execute();
  f.clock.advanceMs(1_000);
  const stored = await addTaobao();
  f.clock.advanceMs(1_000);
  await db
    .updateTable('order_sync_pending')
    .set({ detected_at: f.clock.now() })
    .where('app_id', '=', appId)
    .where('sub_order_id', '=', jd.sub_order_id)
    .execute();
  f.clock.advanceMs(HOUR + 1);
  expect(await selectDueSubOrders(db, appId, f.clock.now(), 1)).toEqual([stored]);
  expect(await selectDueSubOrders(db, appId, f.clock.now(), 3)).toEqual([stored, jd, legacy]);

  await db
    .updateTable('order_sync_pending')
    .set({ detected_at: f.clock.now() })
    .where('app_id', '=', appId)
    .where('sub_order_id', '=', stored.sub_order_id)
    .execute();
  f.clock.advanceMs(HOUR + 1);
  expect(await selectDueSubOrders(db, appId, f.clock.now(), 3)).toEqual([jd, stored, legacy]);
});
