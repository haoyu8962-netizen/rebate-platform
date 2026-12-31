// BR-WDR-30 分开列出两种来源，刻意包含仅在另一列有效的值。
export const switches = ['payout_disabled', 'queue_paused', 'channel_disabled'];
export const watermarks = [
  'watermark_stale',
  'watermark_below_forecast',
  'watermark_usable_exceeded',
];
export const retryExecute = [...switches, ...watermarks];
export const retryHold = [...switches, 'daily_cap'];
export const manualExecute = [
  'member_blocked',
  'has_transfer_attempt',
  'not_approved',
  'auto_disabled',
  'blacklist_hit',
  'daily_cap',
  'future_code',
];
export const manualHold = ['member_blocked', 'single_cap', 'payer_side_after_transfer'];
