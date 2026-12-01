// B1-04zg（D10-529）：京东 validCode 的两处日志判定，纯函数，不改映射与表外码流程。
// 码到事件的映射在 specs/order-status-map/jd.csv；这里只回答这一行要不要额外写 warn、要不要省掉 warn，
// 以及（B2-19a）17 的报文带没带已结算信号。
export {
  PAY_MONTH_PLATFORM,
  isAwaitingPaymentDrop,
  isFinishedReport,
  isFinishedSettled,
  isFinishedUnsettled,
  isOrderSourceMismatch,
  tracksRefusedArchive,
} from './platform-rules/jd-status.ts';
