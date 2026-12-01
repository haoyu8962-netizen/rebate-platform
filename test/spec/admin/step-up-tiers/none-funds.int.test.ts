import { expect, it } from 'vitest';
import * as recalc from '../../ledger/admin-recon-balance-recalc/kit.ts';
import * as writeOff from '../../ledger/admin-recon-write-off/kit.ts';
import * as payments from '../../payment/admin/kit.ts';
import { fixture as payFixture } from '../../payment/orders/kit.ts';
import * as manual from '../../payout/admin-manual-paid/manual-paid-harness.ts';
import * as watermark from '../../payout/admin-watermark-entry/kit.ts';
import { TIMEOUT, expectAudit, withAdminWindow } from './none-harness.ts';

const paymentSuite = recalc.suite();
const payoutSuite = writeOff.suite();

it(
  '[AC-B1-18l#26] recalcBalanceAdminReconDiff 窗口外无凭证可重算并写审计',
  async () => {
    const f = recalc.fixture(paymentSuite);
    const member = await recalc.plainMember(f, 4900n);
    const before = { available: 5000n, frozen: 0n };
    await recalc.tamper(f, member, { ...before, negativeSince: null });
    const diff = await recalc.seedMismatch(f, member);
    await withAdminWindow((advance) =>
      recalc.withRecalcAdmin(f, async (admin) => {
        const caller = await admin.caller([recalc.RECON], { phone: false });
        await advance(f.clock, caller.token);
        const sent = await admin.recalc(
          diff.id,
          { reason: '按分录重算' },
          { caller, stepUp: null },
        );
        await recalc.expectRecalculated(f, sent, {
          m: member,
          before,
          after: { available: 4900n, frozen: 0n },
          changed: true,
        });
        await expectAudit(f.db, f.appId, recalc.RECALC_ACTION, caller.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#27] writeOffAdminReconDiff 窗口外无凭证可核销并写审计',
  async () => {
    const f = writeOff.fixture(payoutSuite);
    const { diff } = await writeOff.seedCase(f);
    await withAdminWindow((advance) =>
      writeOff.withWriteOffAdmin(f, async (admin) => {
        await advance(f.clock, admin.executor.token);
        const sent = await admin.writeOff(diff.id, writeOff.BODY, {
          key: writeOff.newKey(),
          stepUp: null,
        });
        expect((await writeOff.writtenOff(sent)).released_hold_count).toBe(1);
        await expectAudit(f.db, f.appId, writeOff.WRITE_OFF_ACTION, admin.executor.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#28] resolveAdminPayOrder 窗口外无凭证可处置待人工确认支付单并写审计',
  async () => {
    const f = await payFixture(paymentSuite);
    const channels = payments.adminChannels(f);
    const order = await payments.seedNeedsManual(f, 'wechat_pay');
    channels.wechat_pay.script(order, 'closed');
    await withAdminWindow((advance) =>
      payments.withAdmin(f, channels, async (admin) => {
        await advance(f.clock, admin.resolver.token);
        const sent = await admin.resolve(order.id, { stepUp: null });
        expect(await payments.ok(sent)).toMatchObject({ pay_order: { status: 'CLOSED' } });
        await expectAudit(f.db, f.subject.app_id, payments.AUDIT_ACTION, admin.resolver.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#29] adminBatchManualPaid 窗口外无凭证可补录并写审计',
  async () => {
    const f = manual.fixture(payoutSuite);
    await withAdminWindow((advance) =>
      manual.withManualAdmin(f, async (admin) => {
        const withdrawal = await manual.approved(f, admin, await manual.payee(f, admin));
        await advance(f.clock, admin.entry.token);
        const sent = await admin.manualPaid([manual.entryOf(f, withdrawal)], { stepUp: null });
        await manual.expectItems(sent, [manual.paid(withdrawal.id)]);
        await expectAudit(f.db, f.appId, manual.ACTION, admin.entry.id);
      }),
    );
  },
  TIMEOUT,
);

it(
  '[AC-B1-18l#30] adminCreatePayoutWatermark 窗口外无凭证可录入水位并写审计',
  async () => {
    const f = watermark.fixture(paymentSuite);
    await withAdminWindow((advance) =>
      watermark.withWatermarkAdmin(f, async (admin) => {
        await advance(f.clock, admin.operator.token);
        const body = watermark.enterBody({ measured_at: f.clock.now().toISOString() });
        const sent = await admin.enter(body, { stepUp: null });
        const item = await watermark.entered(sent);
        const rows = await watermark.watermarkRows(f);
        expect(rows.map((row) => row.id)).toEqual([item['watermark_id']]);
        await expectAudit(f.db, f.appId, watermark.ACTION, admin.operator.id);
      }),
    );
  },
  TIMEOUT,
);
