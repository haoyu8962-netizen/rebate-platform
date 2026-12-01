// B1-08zzk 源码旁单元测试（实现者写）：扫描入参从 orders.attr_pid_scene 恢复推广位场景。不连库：
// paid_at_source=platform 时不读状态历史，替身 trx 不会被调用。
import type { DB } from '@couli/db';
import type { Selectable, Transaction } from 'kysely';
import { expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { readSnapshotRetryInput } from './snapshot-retry-input.ts';

const clock = new FixedClock('2026-10-18T12:00:00.000Z');
const trx = {} as Transaction<DB>;

function row(patch: Record<string, unknown> = {}): Selectable<DB['orders']> {
  return {
    app_id: 'app-a',
    order_id: 'order-1',
    platform: 'taobao',
    user_id: 'user-1',
    buy_type: 'self',
    activity_type: null,
    est_commission_fen: 789n,
    settle_commission_fen: null,
    subsidy_commission_fen: null,
    service_fee_fen: null,
    paid_at_source: 'platform',
    paid_at: new FixedClock('2026-10-17T10:00:00.000Z').now(),
    deposit_paid_at: null,
    ...patch,
  } as unknown as Selectable<DB['orders']>;
}

it('[AC-B1-08zzk#U3] 场景列非空透传给 planSnapshotRetry：taolijin → none，share → 普通', async () => {
  expect(
    await readSnapshotRetryInput(trx, row({ attr_pid_scene: 'taolijin' }), clock),
  ).toMatchObject({
    kind: 'call',
    input: { platform: 'taobao', rebateMode: 'none', nBaseFen: 789n },
  });
  expect(await readSnapshotRetryInput(trx, row({ attr_pid_scene: 'share' }), clock)).toMatchObject({
    kind: 'call',
    input: { platform: 'taobao', rebateMode: null },
  });
});

it('[AC-B1-08zzk#U4] 场景列为空或不带这一列 → unknown：淘宝 skip pid_scene_unknown，京东按非淘礼金', async () => {
  const skip = { kind: 'skip', reason: 'pid_scene_unknown' };
  expect(await readSnapshotRetryInput(trx, row({ attr_pid_scene: null }), clock)).toEqual(skip);
  expect(await readSnapshotRetryInput(trx, row(), clock)).toEqual(skip);
  expect(
    await readSnapshotRetryInput(trx, row({ platform: 'jd', attr_pid_scene: null }), clock),
  ).toMatchObject({ kind: 'call', input: { platform: 'jd', rebateMode: null } });
});
