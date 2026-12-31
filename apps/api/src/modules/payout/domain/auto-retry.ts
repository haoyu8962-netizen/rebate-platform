// B2-11i (规划/08 BR-WDR-30 细则「EXECUTE 未通过」, BR-WDR-08 细则展示映射): which withdrawals judged
// automatic but not executed are retried by the system. The one judgement the console's display
// status waiting_auto_payout, its SQL twin (infra/admin-withdrawals-store.ts waitingAutoPayoutRow)
// and the retry (application/auto-payout-retry.ts) share. A reason not listed here goes to a person.
//
// Also compiled by the `test` project: erasable syntax only, relative imports with `.ts`.
import { accountingDate } from '@couli/domain';

/** auto_decision.execute_blocked values that clear by themselves or by a console switch. */
export const RETRYABLE_EXECUTE_BLOCKED: readonly string[] = [
  'payout_disabled',
  'queue_paused',
  'channel_disabled',
  'watermark_stale',
  'watermark_below_forecast',
  'watermark_usable_exceeded',
];

const DAILY_CAP = 'daily_cap';

/** hold_reason values (W9, before any transfer) that clear the same way. */
export const RETRYABLE_HOLD_REASONS: readonly string[] = [
  'payout_disabled',
  'queue_paused',
  'channel_disabled',
  DAILY_CAP,
];

/** The withdrawal columns the judgement reads (execute_blocked out of auto_decision). */
export interface AutoRetryRow {
  readonly status: string;
  readonly review_mode: string | null;
  readonly blocked_reason: string | null;
  readonly hold_reason: string | null;
  readonly hold_at: Date | null;
  readonly execute_blocked: string | null;
}

/** 「等待自动打款」: judged automatic, still APPROVED, and every recorded reason is retryable. */
export function waitingAutoPayout(row: AutoRetryRow): boolean {
  if (row.status !== 'APPROVED' || row.review_mode !== 'auto' || row.blocked_reason !== null) {
    return false;
  }
  if (row.hold_reason === null && row.execute_blocked === null) return false;
  return (
    (row.hold_reason === null || RETRYABLE_HOLD_REASONS.includes(row.hold_reason)) &&
    (row.execute_blocked === null || RETRYABLE_EXECUTE_BLOCKED.includes(row.execute_blocked))
  );
}

/** Waiting, and due at `now`: a daily_cap return waits for the next +08:00 day. */
export function autoRetryDue(row: AutoRetryRow, now: Date): boolean {
  if (!waitingAutoPayout(row)) return false;
  if (row.hold_reason !== DAILY_CAP) return true;
  return row.hold_at !== null && accountingDate(now) > accountingDate(row.hold_at);
}

/** auto_decision.execute_blocked as stored (null when absent or not a string). */
export function executeBlockedOf(autoDecision: unknown): string | null {
  const value = (autoDecision as { execute_blocked?: unknown } | null)?.execute_blocked;
  return typeof value === 'string' ? value : null;
}
