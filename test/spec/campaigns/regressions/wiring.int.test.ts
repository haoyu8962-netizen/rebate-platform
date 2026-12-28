// Use the real functions handed to the worker by AppModule, without starting timers or contacting
// a union. No replacement for the deletion-stage reader, notification writer or cleanup ports.
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import {
  createCampaignReminderScan,
  type CampaignReminderScanOptions,
} from '../../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import type { DeletionCleanupStep } from '../../../../apps/api/src/modules/identity/ports/deletion-cleanup.ts';
import { countOf } from '../../catalog/favorites/db-kit.ts';
import {
  assembledCleanup,
  bystanders,
  fixture as favorites,
  lockUserRow,
} from '../../catalog/favorites-deletion/kit.ts';
import {
  ROOT,
  capturedWorkerOptions,
  identity,
  ports,
} from '../../identity/deletion-processing/kit.ts';
import { deletionRequest, member } from '../../notification/balance-corrected/db-kit.ts';
import { useDb } from '../catalog/kit.ts';
import { clock, fixture, key } from '../reminders/kit.ts';

const database = useDb(createTestDatabase);

it('[AC-B1-38#223] 真实任务入口只给正常账号发信，冷静期、注销处理和已注销的待发记录全部清理', async () => {
  const db = database();
  const api = await identity();
  const p = await ports();
  type WorkerInput = Pick<CampaignReminderScanOptions, 'record' | 'reachable'> & {
    config(
      db: ReturnType<typeof database>,
      time: typeof clock,
    ): CampaignReminderScanOptions['config'];
  };
  const { CampaignWorkerModule } = (await import(
    new URL('apps/api/src/modules/catalog/campaigns/campaign-worker.module.ts', ROOT).href
  )) as { CampaignWorkerModule: { forWorker(input: WorkerInput): unknown } };
  const factory = vi.spyOn(CampaignWorkerModule, 'forWorker');
  let options: WorkerInput;
  try {
    await capturedWorkerOptions(api, p);
    expect(factory).toHaveBeenCalledTimes(1);
    options = factory.mock.calls[0]![0];
  } finally {
    factory.mockRestore();
  }
  const f = await fixture(db);
  const id = await f.campaign(10);
  await db
    .insertInto('config_items')
    .values({
      app_id: f.appId,
      key,
      value: true,
      version: 1,
      updated_by: 'synthetic',
    })
    .execute();
  await f.seed([id]);
  for (const [stage, status] of [
    ['cooling', 'normal'],
    ['processing', 'deleting'],
    ['done', 'deleted'],
  ] as const) {
    const m = await member(db, { appId: f.appId, status });
    await deletionRequest(db, m, stage);
    await f.seed([id], m.uid);
  }
  expect(await f.pending()).toHaveLength(4);
  await createCampaignReminderScan({
    db,
    clock,
    config: options.config(db, clock),
    record: options.record,
    reachable: options.reachable,
    logger: p.logger,
  }).runDue();
  expect(await f.pending()).toHaveLength(0);
  const { logs, inbox } = await f.messages();
  expect(logs.map((row) => row.user_id)).toEqual([f.userId]);
  expect(inbox.map((row) => row.user_id)).toEqual([f.userId]);
}, 60_000);

it('[AC-B1-38#224] 注销入口在同一事务清除本人的收藏和提醒，保留同品牌其他用户和另一品牌的数据', async () => {
  const db = database();
  const api = await identity();
  const p = await ports();
  const cleanup = assembledCleanup(await capturedWorkerOptions(api, p), p);
  expect(cleanup.catalog).toBeTypeOf('function');
  const step = cleanup.catalog as DeletionCleanupStep;
  const owner = await fixture(db);
  const list = await favorites(db, owner);
  const before = await bystanders(db, list);
  const own = await owner.seed(await owner.campaigns(2));
  const sibling = await owner.seed([own[0]!.campaign_id], list.otherUserId);
  const cross = await owner.seed(
    [await owner.campaign(30, list.otherAppId)],
    owner.userId,
    list.otherAppId,
  );
  await db.transaction().execute(async (trx) => {
    expect(await lockUserRow(trx, owner.appId, owner.userId)).toBe(1);
    await step(trx, list.input);
    expect(await countOf(trx, owner.appId, owner.userId)).toBe(0);
    expect(
      await trx
        .selectFrom('campaign_reminders')
        .select('id')
        .where('app_id', '=', owner.appId)
        .where('user_id', '=', owner.userId)
        .execute(),
    ).toEqual([]);
    expect(await countOf(db, owner.appId, owner.userId)).toBe(list.seeded);
    expect(await owner.pending()).toHaveLength(3);
  });
  expect(await countOf(db, owner.appId, owner.userId)).toBe(0);
  expect(await bystanders(db, list)).toStrictEqual(before);
  expect(await owner.pending()).toStrictEqual(sibling);
  expect(await owner.pending(list.otherAppId)).toStrictEqual(cross);
}, 60_000);
