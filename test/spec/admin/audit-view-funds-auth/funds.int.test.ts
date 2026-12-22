import { randomUUID } from 'node:crypto';
import { it } from 'vitest';
import { createAuditWriter } from '../../../../apps/api/src/modules/admin/infra/audit-writer.ts';
import { lockUsersForUpdate } from '../../../../apps/api/src/modules/identity/ports/lock-users.ts';
import { createWithdrawHolds } from '../../../../apps/api/src/modules/payout/application/withdraw-holds.ts';
import * as recon from '../../ledger/admin-recon-close/kit.ts';
import * as settle from '../../settlement/admin-settle-commands/kit.ts';
import { fixture as payFixture, type Suite } from '../../payment/orders/kit.ts';
import { adminChannels, seedNeedsManual, withAdmin, ok } from '../../payment/admin/kit.ts';
import { append, FROM, TO, setup } from '../audit-query/kit.ts';
import { useHarness } from '../auth/kit.ts';
import { expectView, reader, windowAt } from './kit.ts';

const h = useHarness();
// Reuse the domain kits' fixture builders and real admin HTTP entry on the audit kit's database.
// These sequential cases do not use the separate connection for lock contention.
const s: Suite = {
  db: () => h.db,
  holder: () => h.db,
  redisUrl: () => h.redis.url,
};

it('[AC-B1-34v-FUNDS#1] 关闭差错单后可读可筛', { timeout: 60_000 }, async () => {
  const f = recon.fixture(s);
  const diff = await recon.seedDiff(f);
  await recon.withCloseAdmin(f, async (admin) => {
    await recon.closed(await admin.close(diff.id, { reason: '合成差错单核对完毕' }));
  });
  // recon_diff_close → ledger/application/admin-recon-diff-close.ts:231 (bare recon_diffs.id)
  // → ledger/http/admin/recon-diff-close.controller.ts:37 (specs/permissions.yaml:179) → fund.recon.
  await expectView(await reader(h, f.appId), windowAt(f.clock.now()), {
    action: 'recon_diff_close',
    target_type: 'recon_diff',
    target_id: diff.id,
    permission: 'fund.recon',
  });
});

it('[AC-B1-34v-FUNDS#2] 确认月结账单后可读可筛', { timeout: 60_000 }, async () => {
  const f = settle.fixture(s);
  const bill = await settle.seedBill(f, '2026-09');
  const batch = await settle.seedBatch(f, bill);
  await settle.withCommandsAdmin(f, async (admin) => {
    const body = { expected_batches: settle.expected([batch]) };
    const response = await admin.confirm(bill.bill_id, body);
    await settle.billOf(response);
  });
  // settle_bill_confirm → settlement/application/admin-settle-commands.ts:353 (settle_bills.bill_id)
  // → settlement/http/admin/settle-commands.controller.ts:136 (specs/permissions.yaml:164) → settle.bill.
  await expectView(await reader(h, f.appId), windowAt(f.clock.now()), {
    action: 'settle_bill_confirm',
    target_type: 'settle_bill',
    target_id: bill.bill_id,
    permission: 'settle.bill',
  });
});

it('[AC-B1-34v-FUNDS#3] 新增提现冻结后可读可筛', { timeout: 60_000 }, async () => {
  const f = await setup(h);
  const userId = await recon.member({ s, db: h.db, clock: f.clock, appId: f.appId });
  const hold = await h.db.transaction().execute(async (trx) => {
    const holds = createWithdrawHolds({
      clock: f.clock,
      lockUsersForUpdate,
      audit: createAuditWriter({ db: trx, clock: f.clock }),
    });
    return holds.add(trx, {
      appId: f.appId,
      userId,
      reason: 'manual',
      sourceRef: null,
      createdBy: f.actor.id,
      holdUntil: null,
    });
  });
  // withdraw_hold.add → payout/application/withdraw-holds.ts:61 (bare withdraw_holds.id)
  // → app.module.ts:4865,4878 / payout/payout.module.ts:668 (worker wiring, no single guard) → null.
  // Bind the real audit port to the transaction and use a synthetic admin as in payout/state/holds-readers.
  await expectView(f, windowAt(f.clock.now()), {
    action: 'withdraw_hold.add',
    target_type: 'withdraw_hold',
    target_id: hold.id,
    permission: null,
  });
});

it('[AC-B1-34v-FUNDS#4] 支付单处置后可读可筛', { timeout: 60_000 }, async () => {
  const f = await payFixture(s);
  const channels = adminChannels(f);
  const order = await seedNeedsManual(f, 'wechat_pay');
  channels.wechat_pay.script(order, 'closed');
  f.clock.advanceMs(60_000);
  await withAdmin(f, channels, async (admin) => {
    await ok(await admin.resolve(order.id));
  });
  // pay_order_resolve → payment/application/pay-resolve.ts:180 (pay_order:<pay_orders.id>)
  // → payment/http/admin/pay-orders.controller.ts:130 (specs/permissions.yaml:158) → pay.resolve.
  await expectView(await reader(h, f.subject.app_id), windowAt(f.clock.now()), {
    action: 'pay_order_resolve',
    target_type: 'pay_order',
    target_id: order.id,
    permission: 'pay.resolve',
  });
});

it('[AC-B1-34v-HISTORY#1] 历史差错单可读可筛', async () => {
  const f = await setup(h);
  const id = randomUUID();
  await append(h, f.actor, { action: 'recon_diff_close', target: id, at: FROM });
  const window = { from: FROM, to: TO };
  await expectView(f, window, {
    action: 'recon_diff_close',
    target_type: 'recon_diff',
    target_id: id,
    permission: 'fund.recon',
  });
});
