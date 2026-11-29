// B1-08zzj 实现者单元测试：R12 补首份快照的推广位场景先取 orders.attr_pid_scene，为空才经端口现查
// （不连库：替身驱动对任何语句都回空结果，只承接淘礼金面额未匹配的待处理写入）。
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Selectable,
  type Transaction,
} from 'kysely';
import { expect, it, vi } from 'vitest';
import type { CommissionSnapshotCallInput } from '../domain/commission-snapshot.ts';
import {
  createRestoreSnapshot,
  type RestoreSnapshotDeps,
} from './commission-snapshot-step-restore.ts';

const NOW = new Date('2026-10-31T16:30:00.000Z');
const PAID_AT = new Date('2026-10-20T02:00:00.000Z');
const PID = 'mm_1001_2001_3001';

function dummyTrx(): Transaction<DB> {
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return db as unknown as Transaction<DB>;
}

function orderRow(attrPidScene: string | null): Selectable<DB['orders']> {
  return {
    app_id: 'app-u',
    order_id: '019a0000-0000-7000-8000-000000000020',
    sub_order_id: 'sub-1',
    platform: 'taobao',
    pid: PID,
    attr_pid_scene: attrPidScene,
    user_id: '019a0000-0000-7000-8000-0000000000aa',
    platform_status: 'PAID',
    paid_at_source: 'platform',
    paid_at: PAID_AT,
    deposit_paid_at: null,
    buy_type: 'self',
    activity_type: null,
    est_commission_fen: 800n,
    settle_commission_fen: null,
    subsidy_commission_fen: null,
    service_fee_fen: 0n,
    raw_payload_id: null,
  } as unknown as Selectable<DB['orders']>;
}

type Logger = RestoreSnapshotDeps['logger'];

function harness(portScene: string | null) {
  const calls: CommissionSnapshotCallInput[] = [];
  const pidScene = vi.fn<RestoreSnapshotDeps['pidScene']>(async () => portScene);
  const deps: RestoreSnapshotDeps = {
    snapshots: {
      create: async (_trx, input) => {
        calls.push(input);
        return { kind: 'created' };
      },
    },
    pidScene,
    hasSnapshot: async () => false,
    hasPublishedVersion: async () => true,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger,
  };
  return { restore: createRestoreSnapshot(deps), calls, pidScene };
}

it('[AC-B1-08zzj#u1] attr_pid_scene 非空：不调 pidScene 端口，快照按列里的淘礼金场景生成', async () => {
  const h = harness('share');
  const outcome = await h.restore(dummyTrx(), orderRow('taolijin'), NOW);
  expect(outcome).toBe('ready');
  expect(h.pidScene).not.toHaveBeenCalled();
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).toMatchObject({ rebateMode: 'none', tljRedpacketFen: null });
});

it('[AC-B1-08zzj#u2] attr_pid_scene 非空且为分享：不调端口，即使登记行已改为淘礼金也按普通单', async () => {
  const h = harness('taolijin');
  expect(await h.restore(dummyTrx(), orderRow('share'), NOW)).toBe('ready');
  expect(h.pidScene).not.toHaveBeenCalled();
  expect(h.calls[0]).toMatchObject({ rebateMode: null, tljRedpacketFen: 0n });
});

it('[AC-B1-08zzj#u3] attr_pid_scene 为空：调 pidScene 端口一次，快照用它的返回值', async () => {
  const h = harness('share');
  expect(await h.restore(dummyTrx(), orderRow(null), NOW)).toBe('ready');
  expect(h.pidScene).toHaveBeenCalledTimes(1);
  const lookup = { appId: 'app-u', platform: 'taobao', pid: PID };
  expect(h.pidScene.mock.calls[0]?.[1]).toEqual(lookup);
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).toMatchObject({ rebateMode: null, tljRedpacketFen: 0n });
});

it('[AC-B1-08zzj#u4] attr_pid_scene 为空且现查落空：淘宝单拒绝恢复，不调快照端口', async () => {
  const h = harness(null);
  expect(await h.restore(dummyTrx(), orderRow(null), NOW)).toBe('unavailable');
  expect(h.pidScene).toHaveBeenCalledTimes(1);
  expect(h.calls).toEqual([]);
});

it('[AC-B1-08zzj#u5] 行上没有这一列（替身行 undefined）：按列为空处理，照常现查', async () => {
  const h = harness('taolijin');
  const row = { ...orderRow(null) } as Record<string, unknown>;
  delete row['attr_pid_scene'];
  const bare = row as unknown as Selectable<DB['orders']>;
  expect(await h.restore(dummyTrx(), bare, NOW)).toBe('ready');
  expect(h.pidScene).toHaveBeenCalledTimes(1);
  expect(h.calls[0]).toMatchObject({ rebateMode: 'none' });
});
