// Public surface of platform/metrics (B1-01zzh).
export {
  AGENT_TRACE_MISSING_GAUGE,
  createAgentTraceMissingCollector,
} from './agent-trace-missing.ts';
export type {
  AgentTraceMissingCount,
  AgentTraceMissingPort,
  AgentTraceMissingSnapshot,
} from './agent-trace-missing.ts';
export { cacheAutoPayoutCollector, collectAutoPayoutDaily } from './auto-payout.ts';
export type {
  AutoPayoutCapEntry,
  AutoPayoutCapFenOf,
  AutoPayoutCapSnapshot,
  AutoPayoutDailySnapshot,
} from './auto-payout.ts';
export { cacheFundCollector } from './cache.ts';
export { countPddServiceFeeMissing } from './pdd-service-fee.ts';
export { countServiceFeeMissing } from './service-fee-missing.ts';
export type { ServiceFeeMissingPlatform } from './service-fee-missing.ts';
export { collectWorkerMetrics } from './collect.ts';
export type { WorkerCollection, WorkerMetricsSnapshot } from './collect.ts';
export { collectRescanPositions } from './rescan-position.ts';
export type {
  NonSyncQueryKind,
  RescanPositionSample,
  RescanPositionSnapshot,
} from './rescan-position.ts';
export type { FundMetricsSnapshot } from './fund.ts';
export { cacheReviewOverdueCollector } from './review-overdue.ts';
export type { ReviewOverdueSnapshot } from './review-overdue.ts';
export { cacheWaterLowCollector } from './water-low.ts';
export type { WaterLowSnapshot } from './water-low.ts';
export { cacheWaterStaleCollector } from './water-stale.ts';
export type { WaterStaleSnapshot } from './water-stale.ts';
export { cacheTransferResentCollector, cacheUnsentOver24hCollector } from './payout-unsent.ts';
export type { TransferResentSnapshot, UnsentOver24hSnapshot } from './payout-unsent.ts';
export { cacheCreditPostcheckCollector } from './credit-postcheck.ts';
export type { CreditPostcheckSnapshot } from './credit-postcheck.ts';
export {
  cacheChannelMismatchCollector,
  cacheSettleBillMismatchCollector,
} from './recon-mismatch.ts';
export type { ChannelMismatchSnapshot, SettleBillMismatchSnapshot } from './recon-mismatch.ts';
export { cacheWithdrawalFailCollector } from './withdrawal-fail.ts';
export type { WithdrawalFailSnapshot } from './withdrawal-fail.ts';
// B1-34q (D10-1464 ①): the workbench daily row lag gauge.
export {
  cacheDashboardDayLagCollector,
  collectDashboardDayLag,
  readDashboardDayLag,
} from './dashboard-day-lag.ts';
export type { DashboardDayLagSample, DashboardDayLagSnapshot } from './dashboard-day-lag.ts';
export { createMetricsRegistry } from './registry.ts';
export type {
  MetricsRegistry,
  MetricsRegistryOptions,
  TaobaoSearchMetricSample,
  TaobaoSearchMetricsSnapshot,
} from './registry.ts';
export { startMetricsServer } from './server.ts';
export type { MetricsServer, MetricsServerOptions } from './server.ts';
