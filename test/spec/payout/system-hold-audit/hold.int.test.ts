// BR-WDR-05: 新增和解除都记审计。每条用例使用独立的 app_id。
import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import { expect, it } from 'vitest';
import { expectView, reader, windowAt } from '../../admin/audit-view-funds-auth/kit.ts';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  RELEASE_ACTION,
  allHolds,
  audits,
  closed,
  fixture,
  sourceOf,
  withCloseAdmin,
  type Fixture,
} from '../../ledger/admin-recon-close/kit.ts';
import { RUN_AT, diffsOf, member } from '../../ledger/daily-check-schedule/kit.ts';
import { NOW } from '../review-overdue/kit.ts';
import {
  ADD,
  auditFault,
  creditPostcheck,
  dailyCheck,
  dailyPorts,
  payoutRecon,
  withReconWorker,
} from './kit.ts';

const h = useHarness();
const suite = {
  db: () => h.db,
  holder: () => h.db,
  redisUrl: () => h.redis.url,
};

async function oneHold(f: Fixture) {
  const rows = await allHolds(f);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function expectAdd(
  f: Fixture,
  lines: Record<string, unknown>[],
  createdBy: string,
  actor: string,
) {
  const hold = await oneHold(f);
  expect(hold.created_by).toBe(createdBy);
  const logged = lines.filter((line) => line['action'] === ADD);
  expect(logged.map((line) => line['target'])).toEqual([hold.id]);
  const rows = await audits(f, ADD);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    app_id: hold.app_id,
    target: hold.id,
    admin_id: null,
    system_actor: actor,
    after: {
      user_id: hold.user_id,
      reason: hold.reason,
      source_ref: hold.source_ref,
      hold_until: hold.hold_until?.toISOString() ?? null,
    },
  });
}

it('[AC-B2-05x#1] 日终校验新增暂缓时保留日志并写一行账务系统审计', async () => {
  const f = fixture(suite, RUN_AT);
  const check = await dailyCheck(f);
  await check.run();
  await expectAdd(f, check.lines(), 'system', 'system:ledger');
});

it('[AC-B2-05x#1] 入账后复核新增暂缓时保留日志并写一行账务系统审计', async () => {
  const { appId, clock, lines } = await creditPostcheck(h.db);
  await expectAdd({ s: suite, db: h.db, clock, appId }, lines, 'system', 'system:ledger');
});

it('[AC-B2-05x#1] 打款对账新增暂缓时保留日志并写一行打款系统审计', async () => {
  const f = fixture(suite, NOW.toISOString());
  const lines = await payoutRecon(f);
  await expectAdd(f, lines(), 'system:payout-recon', 'system:payout');
});

type Add = (trx: Transaction<DB>) => Promise<{ id: string }>;

async function expectAtomic(f: Fixture, add: Add) {
  const rollback = new Error('stop after add');
  let auditedInside = false;
  const aborted = f.db.transaction().execute(async (trx) => {
    const { id } = await add(trx);
    const inside = { ...f, db: trx };
    expect(await allHolds(inside)).toMatchObject([{ id }]);
    const rows = await audits(inside, ADD);
    auditedInside = rows.length === 1 && rows[0]?.target === id;
    throw rollback;
  });
  await expect(aborted).rejects.toBe(rollback);
  expect(await allHolds(f)).toEqual([]);
  expect(await audits(f, ADD)).toEqual([]);

  const fault = auditFault();
  const attempted = f.db.withPlugin(fault.plugin).transaction().execute(add);
  await expect(attempted).rejects.toThrow();
  expect(fault.hits()).toBe(1);
  expect(await allHolds(f)).toEqual([]);
  expect(await audits(f, ADD)).toEqual([]);
  expect(auditedInside, '抛错前在原事务中能读到对应的审计行').toBe(true);
}

it.each(['日终校验', '打款对账'])(
  '[AC-B2-05x#2] %s 新增暂缓后抛错或审计插入失败，两张表都回滚',
  async (source) => {
    const f = fixture(suite, RUN_AT);
    const input = {
      appId: f.appId,
      userId: await member(f.db, f.clock, f.appId),
      sourceRef: sourceOf(randomUUID()),
      holdUntil: null,
    };
    if (source === '日终校验') {
      const { holds } = await dailyPorts(f);
      await expectAtomic(f, (trx) =>
        holds.add(trx, { ...input, reason: 'ledger_mismatch', createdBy: 'system' }),
      );
    } else {
      await withReconWorker(f, ({ holds }) =>
        expectAtomic(f, (trx) =>
          holds.add(trx, { ...input, reason: 'recon_diff', createdBy: 'system:payout-recon' }),
        ),
      );
    }
  },
);

it('[AC-B2-05x#3] 同日同一账户差异重跑，保留原暂缓和唯一的新增审计', async () => {
  const f = fixture(suite, RUN_AT);
  const check = await dailyCheck(f);
  await check.run();
  const hold = await oneHold(f);
  const first = await audits(f, ADD);
  await check.run();
  expect(await allHolds(f)).toEqual([hold]);
  const second = await audits(f, ADD);
  expect(second).toMatchObject([{ target: hold.id }]);
  expect(second).toEqual(first);
});

it('[AC-B2-05x#4] 后台列表与详情显示系统打款身份，按暂缓类型和编号均可筛到', async () => {
  const f = fixture(suite, NOW.toISOString());
  await payoutRecon(f);
  const hold = await oneHold(f);
  const expected = {
    action: ADD,
    target_type: 'withdraw_hold',
    target_id: hold.id,
    permission: null,
    actor_id: null,
    actor_kind: 'system',
    actor_name: '系统（打款）',
    system_actor: 'system:payout',
  };
  await expectView(await reader(h, f.appId), windowAt(f.clock.now()), expected);
});

it('[AC-B2-05x#5] 管理员关闭日终差错单，同一暂缓的新增与解除各记一行', async () => {
  const f = fixture(suite, RUN_AT);
  const check = await dailyCheck(f);
  await check.run();
  const hold = await oneHold(f);
  const diffs = await diffsOf(f.db, f.appId);
  expect(diffs).toHaveLength(1);
  await withCloseAdmin(f, async (admin) => {
    await closed(await admin.close(diffs[0]!.id, { reason: '合成账户差额已核对' }));
    expect(await audits(f, RELEASE_ACTION)).toMatchObject([
      { target: hold.id, admin_id: admin.recon.id, system_actor: null },
    ]);
    expect(await audits(f, ADD)).toMatchObject([
      { target: hold.id, admin_id: null, system_actor: 'system:ledger' },
    ]);
  });
});
