import { displayOf, type WithdrawalRow } from '../admin-withdrawals/kit.ts';
import { retryExecute, retryHold } from './reasons.ts';

export function retryDisplayOf(row: WithdrawalRow) {
  const decision = row.auto_decision as Record<string, unknown> | null;
  const reason = decision?.['execute_blocked'] ?? null;
  if (
    row.status === 'APPROVED' &&
    row.review_mode === 'auto' &&
    row.blocked_reason === null &&
    (row.hold_reason !== null || reason !== null) &&
    (row.hold_reason === null || retryHold.includes(row.hold_reason)) &&
    (reason === null || (typeof reason === 'string' && retryExecute.includes(reason)))
  ) {
    return 'waiting_auto_payout';
  }
  return displayOf(row);
}
