// B1-04zg（D10-529）：京东 validCode 的两处日志判定，纯函数，不改映射与表外码流程；B2-19a：已完成单的已结算信号。
// 码到事件的映射在 specs/order-status-map/jd.csv；这里只回答这一行要不要额外写 warn、要不要省掉 warn。
import type { RegisteredPlatform, UnionOrder } from '../../../union/index.ts';

/** 京东 14、40 多半是推广位或 siteId 与备案不符：order-sync 处理到时额外写 order_source_mismatch。 */
export function isOrderSourceMismatch(
  platform: RegisteredPlatform,
  rawStatus: string | null,
): boolean {
  return platform === 'jd' && (rawStatus === '14' || rawStatus === '40');
}

/** BR-ATTR-25 京东例外：15 待付款没有付款时间是常态，NO_PAY_TIME 丢弃照记，不写 warn。 */
export function isAwaitingPaymentDrop(
  platform: RegisteredPlatform,
  rawStatus: string | null,
): boolean {
  return platform === 'jd' && rawStatus === '15';
}

/** B2-19a：按 payMonth 判已结算、由本地日跑补拉的平台。 */
export const PAY_MONTH_PLATFORM: RegisteredPlatform = 'jd';

type FinishedReport = Pick<
  UnionOrder,
  'platform' | 'raw_status' | 'settle_commission_fen' | 'settled_at'
>;

/** 已完成的报文（京东 17）：payMonth 只随它起作用，不管带没带已结算信号。 */
export function isFinishedReport(order: FinishedReport): boolean {
  return order.platform === PAY_MONTH_PLATFORM && order.raw_status === '17';
}

/**
 * 整条拒收的先后要留给日跑补拉核对的单：按 payMonth 补拉的平台、库内 RECEIVED（补拉的候选）。只有它们的拒收合并进已有
 * open 待处理时推进归档号。
 */
export function tracksRefusedArchive(platform: string, platformStatus: string): boolean {
  return platform === PAY_MONTH_PLATFORM && platformStatus === 'RECEIVED';
}

function carriesSettlement(order: FinishedReport): boolean {
  return (order.settle_commission_fen ?? null) !== null && (order.settled_at ?? null) !== null;
}

/**
 * B2-19a（BR-FUND-02 细则「京东、拼多多已结算时的结算佣金」第 1 点）：京东没有已结算 validCode，17 的报文由适配器同时给出
 * 结算佣金（0 与负数都算）与结算时间才是已结算。
 */
export function isFinishedSettled(order: FinishedReport): boolean {
  return isFinishedReport(order) && carriesSettlement(order);
}

/** 17 而适配器没给已结算信号：payMonth 未过或没有值，或者开关关着。 */
export function isFinishedUnsettled(order: FinishedReport): boolean {
  return isFinishedReport(order) && !carriesSettlement(order);
}
