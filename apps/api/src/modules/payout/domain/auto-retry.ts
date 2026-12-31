export interface AutoRetryRow {
  status: string;
  review_mode: string | null;
  blocked_reason: string | null;
  hold_reason: string | null;
  hold_at: Date | null;
  execute_blocked: string | null;
}

export function waitingAutoPayout(row: AutoRetryRow): boolean {
  void row;
  throw new Error('NotImplemented: waitingAutoPayout');
}

export function autoRetryDue(row: AutoRetryRow, now: Date): boolean {
  void row;
  void now;
  throw new Error('NotImplemented: autoRetryDue');
}
