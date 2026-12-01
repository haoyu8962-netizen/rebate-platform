import { expect, it } from 'vitest';
import * as restore from '../../settlement/admin-recon-restore/kit.ts';
import * as commands from '../../settlement/admin-settle-commands/kit.ts';
import * as receipts from '../../settlement/admin-union-receipts/kit.ts';
import * as clawback from '../../settlement/blacklist-clawback/kit.ts';
import * as adjust from '../../settlement/settle-adjust-approve/kit.ts';
import * as runs from '../../settlement/settle-adjust-generate/admin-harness.ts';
import { TIMEOUT, expectAudit, withAdminWindow } from './none-harness.ts';

const settlementSuite = commands.suite();
const adjustmentSuite = adjust.approveSuite();

it(
  '[AC-B1-18l#34] restoreAdminReconDiff 窗口外无凭证可恢复差错单并写审计',
  async () => {
    const f = await restore.fixture(settlementSuite);
    const { diff } = await restore.seedCase(f);
    await withAdminWindow((advance) =>
      restore.withRestoreAdmin(f, async (admin) => {
        await advance(f.clock, admin.operator.token);
        const sent = await admin.restore(diff.id, {}, { stepUp: null });
        expect((await restore.restored(sent)).restored_fen).toBe(85);
        await expectAudit(f.db, f.appId, restore.RESTORE_ACTION, admin.operator.id);
      }),
    );
  },
  TIMEOUT,
);

const noStepUp = { stepUp: null } as const;

interface SettleCommand {
  operationId: string;
  action: string;
  send(f: commands.Fixture, admin: commands.CommandsAdmin): Promise<commands.AdminSent>;
}

const settleCommands: SettleCommand[] = [
  {
    operationId: 'confirmAdminSettleBill',
    action: commands.CONFIRM_ACTION,
    async send(f, admin) {
      await commands.setSwitch(f, commands.creditSwitch('taobao'), true);
      const bill = await commands.seedBill(f, '2026-09');
      const draft = await commands.seedBatch(f, bill);
      const body = { expected_batches: commands.expected([draft]) };
      return admin.confirm(bill.bill_id, body, noStepUp);
    },
  },
  {
    operationId: 'cancelAdminSettleBatchSchedule',
    action: commands.CANCEL_ACTION,
    async send(f, admin) {
      const batch = await commands.seedBatch(f, await commands.seedBill(f, '2026-08'), {
        status: 'CONFIRMED',
        settle_mode: 'SCHEDULED',
        row_version: 1,
      });
      return admin.cancelSchedule(batch.batch_id, commands.versionOf(batch), noStepUp);
    },
  },
  {
    operationId: 'rejectAdminSettleBatch',
    action: commands.REJECT_ACTION,
    async send(f, admin) {
      const batch = await commands.seedBatch(f, await commands.seedBill(f, '2026-07'), {
        row_version: 2,
      });
      const body = { ...commands.versionOf(batch), reason: '联盟数据待核对' };
      return admin.reject(batch.batch_id, body, noStepUp);
    },
  },
  {
    operationId: 'resumeAdminSettleBatch',
    action: commands.RESUME_ACTION,
    async send(f, admin) {
      await commands.setSwitch(f, commands.creditSwitch('taobao'), true);
      const batch = await commands.seedBatch(f, await commands.seedBill(f, '2026-06'), {
        status: 'PARTIAL',
        row_version: 3,
      });
      return admin.resume(batch.batch_id, commands.versionOf(batch), noStepUp);
    },
  },
  {
    operationId: 'createAdminSettleSupplementBatches',
    action: commands.SUPPLEMENT_ACTION,
    async send(f, admin) {
      await commands.setSwitch(f, commands.creditSwitch('taobao'), true);
      const bill = await commands.seedBill(f, '2026-05');
      return admin.supplement(bill.bill_id, { platform: 'taobao' }, noStepUp);
    },
  },
];

it.each(settleCommands)(
  '[AC-B1-18l#35] $operationId 窗口外无凭证可执行并写审计',
  async ({ action, send }) => {
    const f = commands.fixture(settlementSuite);
    await withAdminWindow((advance) =>
      commands.withCommandsAdmin(f, async (admin) => {
        await advance(f.clock, admin.biller.token);
        const sent = await send(f, admin);
        await commands.answer(sent, 0);
        await expectAudit(f.db, f.appId, action, admin.biller.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#36] adminCreateUnionReceipt 窗口外无凭证可录入回款并写审计',
  async () => {
    const f = receipts.fixture(settlementSuite);
    await withAdminWindow((advance) =>
      receipts.withReceiptAdmin(f, async (admin) => {
        await advance(f.clock, admin.operator.token);
        const sent = await admin.create(receipts.entryBody(), noStepUp);
        const item = await receipts.receiptOf(sent);
        const row = await receipts.receiptRow(f, receipts.idOf(item));
        expect(row.created_by).toBe(admin.operator.id);
        await expectAudit(f.db, f.appId, receipts.CREATE_ACTION, admin.operator.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#37] adminReverseUnionReceipt 窗口外无凭证可红冲回款并写审计',
  async () => {
    const f = receipts.fixture(settlementSuite);
    const receipt = await receipts.seedReceipt(f);
    await withAdminWindow((advance) =>
      receipts.withReceiptAdmin(f, async (admin) => {
        await advance(f.clock, admin.operator.token);
        const sent = await admin.reverse(receipt.receipt_id, { reason: receipts.REASON }, noStepUp);
        await receipts.receiptOf(sent);
        const row = await receipts.receiptRow(f, receipt.receipt_id);
        expect(row.reversed_by).toBe(admin.operator.id);
        await expectAudit(f.db, f.appId, receipts.REVERSE_ACTION, admin.operator.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#38] blacklistClawbackAdminReconDiff 窗口外无凭证可扣回并写审计',
  async () => {
    const a = await clawback.app(settlementSuite);
    const diff = await clawback.seedBlacklistDiff(a, await a.h.credited());
    await withAdminWindow((advance) =>
      clawback.withAdmin(a, async (admin) => {
        await advance(a.f.clock, admin.operator.token);
        const sent = await admin.confirm(diff.id, {}, noStepUp);
        expect((await clawback.confirmed(sent)).clawed_back_fen).toBe(552);
        await expectAudit(a.f.db, a.f.appId, clawback.ACTION, admin.operator.id);
      }),
    );
  },
  TIMEOUT,
);

it.each([
  {
    operationId: 'adminApproveSettleAdjustBatch',
    action: adjust.APPROVE_ACTION,
    send: (admin: adjust.AdjustAdmin, id: string) => admin.approve(id, noStepUp),
  },
  {
    operationId: 'adminRejectSettleAdjustBatch',
    action: adjust.REJECT_ACTION,
    send(admin: adjust.AdjustAdmin, id: string) {
      return admin.reject(id, { reason: '核对不符' }, noStepUp);
    },
  },
])(
  '[AC-B1-18l#39] $operationId 窗口外无凭证可处置并写审计',
  async ({ action, send }) => {
    const f = await adjust.approveHarness(adjustmentSuite);
    await f.raised(adjust.EXAMPLE, 1300n);
    const batchId = await f.generate();
    await withAdminWindow((advance) =>
      adjust.withAdmin(adjustmentSuite, f, async (admin) => {
        await advance(f.clock, admin.adjuster.token);
        const sent = await send(admin, batchId);
        await adjust.answer(sent, 0);
        await expectAudit(adjustmentSuite.db, f.appId, action, admin.adjuster.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#40] adminRunSettleAdjust 窗口外无凭证可发起补差、入队并写审计',
  async () => {
    const f = runs.fixture(settlementSuite);
    const body = { platform: 'taobao', bill_date: '2026-10-24' };
    await withAdminWindow((advance) =>
      runs.withRunAdmin(f, async (admin) => {
        await advance(f.clock, admin.adjuster.token);
        const sent = await admin.run(body, noStepUp);
        await runs.answer(sent, 0, { result: 'submitted' });
        const jobs = await runs.jobsUnder(f, runs.runKey(f, body.platform, body.bill_date));
        expect(jobs).toHaveLength(1);
        await expectAudit(f.db, f.appId, runs.RUN_ACTION, admin.adjuster.id);
      }),
    );
  },
  TIMEOUT,
);
