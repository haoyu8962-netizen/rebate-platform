import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { handleSnapshotRetry } from '../../../../apps/api/src/modules/orders/jobs/snapshot-retry.ts';
import { fakePort, fresh, runFresh } from '../commission-snapshot/db-kit.ts';
import { HOUR } from '../snapshot-retry/kit.ts';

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

it('[AC-B1-08zzk#5] taolijin 场景的京东单同步和扫描均按普通分佣，淘宝单同步仍用 none', async () => {
  const jd = await fresh(db, {
    platform: 'jd',
    attr_params: { relation_id: null, sub_union_id: 'n_abcd1234', custom_parameters: null },
    service_fee_fen: null,
  });
  jd.findPid.mockResolvedValue([{ pid_scene: 'taolijin', status: 'active', site_id: null }]);
  const syncPort = fakePort();
  syncPort.create.mockResolvedValue({ kind: 'pending', reason: 'no published rule version' });
  expect(await runFresh(jd, syncPort)).toMatchObject({ ok: true, value: { kind: 'inserted' } });
  expect(syncPort.create).toHaveBeenCalledTimes(1);
  const saved = await jd.read();
  expect(saved.orders).toHaveLength(1);
  const orderId = saved.orders[0]!.order_id;
  expect(saved.orders[0]).toMatchObject({ user_id: jd.userId, attr_pid_scene: 'taolijin' });
  expect(saved.pending).toContainEqual(
    expect.objectContaining({
      order_id: orderId,
      reason: 'RULE_VERSION_PLATFORM_MISSING',
      status: 'open',
    }),
  );

  const scanPort = fakePort();
  jd.clock.advanceMs(HOUR + 1);
  await handleSnapshotRetry(
    {
      id: 'synthetic-jd-scene-scan',
      queue: 'order-sync',
      name: 'snapshot_retry',
      payload: { app_id: jd.ctx.app_id },
      attempt: 1,
    },
    { db, clock: jd.clock, snapshots: scanPort, logger: jd.logger },
  );
  expect(scanPort.create).toHaveBeenCalledTimes(1);
  expect(scanPort.create.mock.calls[0]?.[1], '京东扫描').toMatchObject({
    orderId,
    platform: 'jd',
    rebateMode: null,
    tljRedpacketFen: 0n,
  });

  const taobao = await fresh(db, {
    platform: 'taobao',
    attr_params: { relation_id: 'synthetic-relation', sub_union_id: null, custom_parameters: null },
  });
  taobao.findBindings.mockResolvedValue([
    {
      user_id: taobao.userId,
      bound_at: taobao.incoming.paid_at!,
      released_at: null,
      cooldown_until: null,
    },
  ]);
  taobao.findPid.mockResolvedValue([{ pid_scene: 'taolijin', status: 'active', site_id: null }]);
  const taobaoPort = fakePort();
  const imported = await runFresh(taobao, taobaoPort);
  expect(imported).toMatchObject({ ok: true, value: { kind: 'inserted' } });
  expect(taobaoPort.create).toHaveBeenCalledTimes(1);
  expect(taobaoPort.create.mock.calls[0]?.[1], '淘宝同步').toMatchObject({
    platform: 'taobao',
    rebateMode: 'none',
    tljRedpacketFen: null,
  });

  expect(syncPort.create.mock.calls[0]?.[1], '京东同步').toMatchObject({
    orderId,
    platform: 'jd',
    rebateMode: null,
    tljRedpacketFen: 0n,
  });
});
