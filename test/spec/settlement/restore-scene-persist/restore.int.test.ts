import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createOrderBindingReader } from '../../../../apps/api/src/modules/linking/index.ts';
import { createOrderPipeline } from '../../../../apps/api/src/modules/orders/index.ts';
import { createRootLogger } from '../../../../apps/api/src/modules/platform/index.ts';
import { createRebatePort } from '../../../../apps/api/src/modules/settlement/index.ts';
import { createUnionOrderReaders } from '../../../../apps/api/src/modules/union/index.ts';
import {
  commission,
  dependencies,
  seedVersion,
  version,
} from '../../commission/snapshot/fixtures.ts';
import { order, statusMap } from '../../orders/attribution/kit.ts';
import { ADZONE, FULL_PID, SITE } from '../../orders/taobao-slot-match/adapter-kit.ts';
import { account, at, BOUND, pid } from '../../orders/wiring/db-kit.ts';
import {
  memberOf,
  suite,
  withRestoreAdmin,
  type AdminSent,
  type RestoreFixture,
} from '../admin-recon-restore/kit.ts';
import {
  PAID_AT,
  TIMEOUT,
  bareFixture,
  seedAppealDiff,
  seedVoid,
  splitsOf,
  unavailable,
  type VoidOrder,
} from '../order-appeal-restore/kit.ts';
import { orderRow, platformRestored, seedPlatformDiff } from '../platform-restore/kit.ts';

const s = suite();
const RELATION = '987654321098';
const NET_FEN = 800n;
// 800 分先预留 1500 基点，剩 680 分。本人比例 5000 基点，应得 340 分。
const ORDINARY_SHARE_FEN = 340n;

type PidScene = 'share' | 'taolijin';
type RegistrationChange = { pid_scene: PidScene } | { pid: string };

async function importBlacklistedOrder(f: RestoreFixture, initialScene: PidScene = 'taolijin') {
  const { db, appId, clock } = f;
  const union = await account(db, { app_id: appId, platform: 'taobao', status: 'active' });
  const registration = await pid(db, union, {
    pid: FULL_PID,
    site_id: SITE,
    pid_scene: initialScene,
  });
  const userId = await memberOf(f);
  await db
    .insertInto('union_bindings')
    .values({
      id: randomUUID(),
      app_id: appId,
      union_account_id: union.id,
      platform: 'taobao',
      user_id: userId,
      relation_id: RELATION,
      status: 'active',
      bound_at: at(BOUND),
    })
    .execute();

  const logger = createRootLogger({ level: 'silent', entry: 'test', appEnv: 'test' });
  const events = { publish: async () => ({ eventId: randomUUID(), duplicate: false }) };
  const rebate = createRebatePort({
    clock,
    logger,
    events,
    config: { get: async () => null },
    estimates: {
      bases: async () => ({ before: null, after: null }),
      refresh: async () => undefined,
    },
    audit: { append: async () => undefined },
  });
  const { deps } = dependencies({
    owner: { userId, level: 'L1', status: 'active', forfeitReason: null },
    direct: null,
    indirect: null,
    warnings: [],
  });
  const pipeline = createOrderPipeline({
    ...createUnionOrderReaders(db),
    db,
    clock,
    logger,
    statusMaps: statusMap,
    bindings: createOrderBindingReader(db),
    users: { findByAttrCode: async () => null },
    // 模拟风控端口返回渠道命中。订单入库、返利作废和历史记录均走真实流水线。
    blacklist: {
      blocklist: {
        match: async () => [{ blocklist_id: randomUUID(), dimension: 'channel', value: RELATION }],
        recordHit: async () => undefined,
      },
      suffixVoidEnabled: async () => false,
    },
    rebate: {
      onImported: rebate.onImported,
      onBlacklistHit: (trx, hit) =>
        rebate.apply(
          trx,
          {
            appId: hit.app_id,
            orderId: hit.order_id,
            attrAt: hit.attr_at,
            estBefore: null,
            estAfter: null,
            settleCommissionFen: null,
          },
          'BLACKLIST_HIT',
        ),
    },
    snapshots: {
      create: (trx, input) => commission.createCommissionSnapshot(trx, input, deps),
    },
  });
  const subOrderId = randomUUID();
  const result = await pipeline.process(
    order({
      platform: 'taobao',
      sub_order_id: subOrderId,
      promotion_slot: ADZONE,
      site_id: SITE,
      attr_params: { relation_id: RELATION, sub_union_id: null, custom_parameters: null },
      commission_fen: NET_FEN,
      est_commission_fen: NET_FEN,
      service_fee_fen: 0n,
      raw_payload_id: null,
    }),
    {
      app_id: appId,
      union_account_id: union.id,
      platform: 'taobao',
      query_kind: 'increment',
      scene: '-',
      window_start: '2026-10-15T00:00:00.000Z',
      window_end: clock.now().toISOString(),
      requestId: randomUUID(),
    },
  );
  expect(result).toMatchObject({ kind: 'inserted', order_id: expect.any(String) });
  const orderId = result.order_id!;
  expect(await orderRow(f, orderId)).toMatchObject({
    pid: FULL_PID,
    attr_pid_scene: initialScene,
    user_id: userId,
    platform_status: 'PAID',
    rebate_status: 'VOID',
    reason: 'BLACKLIST',
    commission_version: 0,
  });
  expect(await splitsOf(f, orderId)).toEqual([]);
  const entry = await db
    .selectFrom('order_status_history')
    .select('id')
    .where('app_id', '=', appId)
    .where('order_id', '=', orderId)
    .where('field', '=', 'rebate')
    .where('event', '=', 'BLACKLIST_HIT')
    .where('to_status', '=', 'VOID')
    .executeTakeFirstOrThrow();
  const target: VoidOrder = {
    orderId,
    platform: 'taobao',
    subOrderId,
    orderKey: `taobao:${subOrderId}`,
    userId,
    entryId: entry.id,
    rebate: 'VOID',
    reason: 'BLACKLIST',
    platformStatus: 'PAID',
    commissionFen: NET_FEN,
    trigger: 'status',
  };
  return { target, registration };
}

async function prepareBlacklistedOrder(change: RegistrationChange, initialScene: PidScene) {
  const f = bareFixture(s);
  const { target, registration } = await importBlacklistedOrder(f, initialScene);
  // 在同一登记行模拟运营已提交的变更。
  await f.db
    .updateTable('union_pids')
    .set(change)
    .where('app_id', '=', f.appId)
    .where('id', '=', registration.id)
    .returning('id')
    .executeTakeFirstOrThrow();
  await seedVersion(
    f.db,
    f.appId,
    version({
      rule_version_id: f.ruleVersionId,
      effective_from: PAID_AT,
      reserves: [{ platform: 'taobao', reserve_bp: 1500 }],
    }),
  );
  return { f, target };
}

async function prepareOrders(change: RegistrationChange, initialScene: PidScene = 'taolijin') {
  const { f, target } = await prepareBlacklistedOrder(change, initialScene);
  const legacy = await seedVoid(f, { platform: 'taobao', pid: FULL_PID, est: NET_FEN });
  expect(await orderRow(f, legacy.orderId)).toMatchObject({
    attr_pid_scene: null,
    rebate_status: 'VOID',
    commission_version: 0,
  });
  expect(await splitsOf(f, legacy.orderId)).toEqual([]);
  return { f, target, legacy };
}

async function expectRestoredSnapshot(
  f: RestoreFixture,
  target: VoidOrder,
  sent: AdminSent,
  mode: 'none' | null,
  ownFen: bigint,
  role: 'self' | 'share' = 'self',
) {
  const data = await platformRestored(sent);
  expect(data.rebate_status_after).toBe('ESTIMATED');
  expect(await splitsOf(f, target.orderId)).toMatchObject([
    { rebate_mode: mode, raw_n_fen: NET_FEN, rule_version_id: f.ruleVersionId },
  ]);
  const amounts = await f.db
    .selectFrom('commission_split_amounts')
    .select(['user_id', 'role', 'amount_fen'])
    .where('app_id', '=', f.appId)
    .where('order_id', '=', target.orderId)
    .where('commission_version', '=', 1)
    .execute();
  expect(amounts).toEqual([{ user_id: target.userId, role, amount_fen: ownFen }]);
  expect(await orderRow(f, target.orderId)).toMatchObject({
    rebate_status: 'ESTIMATED',
    commission_version: 1,
  });
}

it(
  '[AC-B1-08zzj#1] 申诉恢复 R12：登记场景改为分享后，主单仍按入库的淘礼金场景分佣，存量单现查后按普通单分佣',
  async () => {
    const { f, target, legacy } = await prepareOrders({ pid_scene: 'share' });
    const mainDiff = await seedAppealDiff(f, target);
    const legacyDiff = await seedAppealDiff(f, legacy);
    await withRestoreAdmin(f, async (h) => {
      await expectRestoredSnapshot(f, target, await h.restore(mainDiff.id), 'none', 0n);
      await expectRestoredSnapshot(
        f,
        legacy,
        await h.restore(legacyDiff.id),
        null,
        ORDINARY_SHARE_FEN,
      );
    });
  },
  TIMEOUT,
);

it(
  '[AC-B1-08zzj#2] 平台恢复 R12：登记场景改为分享后，主单仍按入库的淘礼金场景分佣，存量单现查后按普通单分佣',
  async () => {
    const { f, target, legacy } = await prepareOrders({ pid_scene: 'share' });
    // 预置平台差错单以直接覆盖受理入口。平台同步不会为黑名单作废登记差错单。
    const mainDiff = await seedPlatformDiff(f, target);
    const legacyDiff = await seedPlatformDiff(f, legacy);
    await withRestoreAdmin(f, async (h) => {
      await expectRestoredSnapshot(f, target, await h.restore(mainDiff.id), 'none', 0n);
      await expectRestoredSnapshot(
        f,
        legacy,
        await h.restore(legacyDiff.id),
        null,
        ORDINARY_SHARE_FEN,
      );
    });
  },
  TIMEOUT,
);

it(
  '[AC-B1-08zzj#3] 登记 PID 改动后现查落空：主单按入库场景恢复，存量单返回 20001 并保持 VOID、无快照',
  async () => {
    const { f, target, legacy } = await prepareOrders({ pid: 'mm_1001_3001_2003' });
    const mainDiff = await seedAppealDiff(f, target);
    const legacyDiff = await seedAppealDiff(f, legacy);
    await withRestoreAdmin(f, async (h) => {
      await expectRestoredSnapshot(f, target, await h.restore(mainDiff.id), 'none', 0n);
      await unavailable(await h.restore(legacyDiff.id));
      expect(await orderRow(f, legacy.orderId)).toMatchObject({
        rebate_status: 'VOID',
        commission_version: 0,
      });
      expect(await splitsOf(f, legacy.orderId)).toEqual([]);
    });
  },
  TIMEOUT,
);

it(
  '[AC-B1-08zzj#4] 申诉与平台恢复 R12：登记场景改为淘礼金后，入库时命中分享场景的订单仍按普通单分佣',
  async (): Promise<void> => {
    const change = { pid_scene: 'taolijin' } as const;
    const appeal = await prepareBlacklistedOrder(change, 'share');
    const platform = await prepareBlacklistedOrder(change, 'share');
    const appealDiff = await seedAppealDiff(appeal.f, appeal.target);
    const platformDiff = await seedPlatformDiff(platform.f, platform.target);

    await withRestoreAdmin(appeal.f, async (h): Promise<void> => {
      await expectRestoredSnapshot(
        appeal.f,
        appeal.target,
        await h.restore(appealDiff.id),
        null,
        ORDINARY_SHARE_FEN,
        'share',
      );
    });
    await withRestoreAdmin(platform.f, async (h): Promise<void> => {
      await expectRestoredSnapshot(
        platform.f,
        platform.target,
        await h.restore(platformDiff.id),
        null,
        ORDINARY_SHARE_FEN,
        'share',
      );
    });
  },
  TIMEOUT,
);
