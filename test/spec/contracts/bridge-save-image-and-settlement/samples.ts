// CT-18d：media.saveImage 新结果形状的样例（规划/04 §9 media.saveImage 行，架构评估 RA-05；
// reason 的取值由编排 D10-3748 定）。只是测试里的数据，不读被测契约或生成物。

/** 逐张结果的 status（04 §9）。 */
export const STATUSES = ['saved', 'failed', 'cancelled'] as const;
/** failed 项可带的 reason（D10-3748）；saved、cancelled 项不带。 */
export const REASONS = [
  'permission_denied',
  'too_large',
  'unsupported_type',
  'decode_failed',
  'download_failed',
  'timeout',
] as const;
/** 结果对象的全部字段（全部必填、不许额外字段；没有旧字段 saved，项里没有 url）。 */
export const SUMMARY_FIELDS = ['total', 'succeeded', 'failed', 'cancelled', 'items'] as const;
/** urls 沿用既有上限 9 张。 */
export const MAX_IMAGES = 9;

export type SaveStatus = (typeof STATUSES)[number];
export type SaveReason = (typeof REASONS)[number];

export interface SaveItem {
  index: number;
  status: SaveStatus;
  reason?: SaveReason;
}

export interface SaveSummary {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  items: SaveItem[];
}

export function saved(index: number): SaveItem {
  return { index, status: 'saved' };
}

export function failed(index: number, reason?: SaveReason): SaveItem {
  return reason === undefined ? { index, status: 'failed' } : { index, status: 'failed', reason };
}

export function cancelled(index: number): SaveItem {
  return { index, status: 'cancelled' };
}

/** 由逐张结果拼出汇总：total 为张数，三个计数按 status 数。 */
export function summary(items: readonly SaveItem[]): SaveSummary {
  const count = (status: SaveStatus): number =>
    items.filter((item) => item.status === status).length;
  return {
    total: items.length,
    succeeded: count('saved'),
    failed: count('failed'),
    cancelled: count('cancelled'),
    items: items.map((item) => ({ ...item })),
  };
}

/** 0..n-1。 */
export function range(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index);
}
