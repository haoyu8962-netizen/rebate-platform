// Prometheus registry of one entry (B1-01zzh): process-level metrics everywhere; the five business
// gauges only on the worker, filled by `collect` at scrape time (no polling loop). The five fund
// gauges (B1-01zzi) likewise only on the worker, filled by `collectFund` at scrape time; a rejected
// collection rejects render() (the scrape fails visibly, no value is made up). The two auto-payout
// daily gauges (B1-01zzp) likewise only on the worker, filled by `collectAutoPayout`; the review
// overdue gauge (B2-05o) likewise, filled by `collectReviewOverdue`. The Taobao search counter
// (B1-04zy) only on the api, filled by `collectTaobaoSearch` from union's in-process counter.
// The agent trace missing gauge (B3-08za) only on the worker, filled by `collectAgentTraceMissing`.
// The open post-credit diffs gauge (B2-02v) only on the worker, filled by `collectCreditPostcheck`.
// The channel recon diff gauge and the two latest-bill gauges (B2-09zn) only on the worker, filled by
// `collectChannelMismatch` and `collectSettleBillMismatch`.
// The two gauges of payouts never sent (B2-09zr) only on the worker, filled by `collectUnsentOver24h`
// and `collectTransferResent`.
// The three payout failure gauges (B2-09zj) only on the worker, filled by `collectWithdrawalFail`.
// The empty reply counter (B1-01zzv) only on the stream, filled by `collectAgentReplyEmpty` from
// agent's in-process counter.
// The workbench daily row lag gauge (B1-34q) only on the worker, filled by `collectDashboardDayLag`.
// The text exposition format 0.0.4 is written here from Node built-ins only: the client library
// cannot be loaded in the test environment (its @opentelemetry/api dependency resolves to an ESM
// build Node cannot import), so no third-party metrics library is used at runtime.
import { performance } from 'node:perf_hooks';
import type { EntryName } from '../entries.ts';
import {
  AGENT_TRACE_MISSING_GAUGE,
  type AgentTraceMissingSnapshot,
} from './agent-trace-missing.ts';
import type { AutoPayoutDailySnapshot } from './auto-payout.ts';
import type { WorkerCollection, WorkerMetricsSnapshot } from './collect.ts';
import { CREDIT_POSTCHECK_GAUGE, type CreditPostcheckSnapshot } from './credit-postcheck.ts';
import { DASHBOARD_DAY_LAG_GAUGE, type DashboardDayLagSnapshot } from './dashboard-day-lag.ts';
import type { FundMetricsSnapshot } from './fund.ts';
import {
  TRANSFER_RESENT_GAUGE,
  UNSENT_OVER_24H_GAUGE,
  type TransferResentSnapshot,
  type UnsentOver24hSnapshot,
} from './payout-unsent.ts';
import { pddServiceFeeMissingTotal } from './pdd-service-fee.ts';
import {
  CHANNEL_MISMATCH_GAUGE,
  SETTLE_BILL_MISMATCH_GAUGES,
  type ChannelMismatchSnapshot,
  type SettleBillMismatchSnapshot,
} from './recon-mismatch.ts';
import { serviceFeeMissingSamples } from './service-fee-missing.ts';
import { REVIEW_OVERDUE_GAUGE, type ReviewOverdueSnapshot } from './review-overdue.ts';
import { WATER_LOW_GAUGE, type WaterLowSnapshot } from './water-low.ts';
import { WATER_STALE_GAUGE, type WaterStaleSnapshot } from './water-stale.ts';
import {
  WITHDRAWAL_FAIL_GAUGES,
  WITHDRAWAL_FAIL_LABEL,
  type WithdrawalFailSnapshot,
} from './withdrawal-fail.ts';

export interface MetricsRegistryOptions {
  readonly entry: EntryName;
  /** BR-AI-01: process-local empty replies; collected only on the stream entry. */
  readonly collectAgentReplyEmpty?: () => number;
  /**
   * Used only when entry is 'worker'; called once per render(). Its optional rescan positions
   * (B1-01zzr) fill couli_sync_rescan_position_seconds in the same scrape.
   */
  readonly collect?: () => Promise<WorkerCollection>;
  /** The fund gauges (B1-01zzi). Used only when entry is 'worker'; called once per render(). */
  readonly collectFund?: () => Promise<FundMetricsSnapshot>;
  /** The auto-payout daily gauges (B1-01zzp). Used only on 'worker'; called once per render(). */
  readonly collectAutoPayout?: () => Promise<AutoPayoutDailySnapshot>;
  /** The review overdue gauge (B2-05o). Used only on 'worker'; called once per render(). */
  readonly collectReviewOverdue?: () => Promise<ReviewOverdueSnapshot>;
  /** The water level gauge (B2-09j). Used only on 'worker'; called once per render(). */
  readonly collectWaterLow?: () => Promise<WaterLowSnapshot>;
  /** The agent trace missing gauge (B3-08za). Used only on 'worker'; called once per render(). */
  readonly collectAgentTraceMissing?: () => Promise<AgentTraceMissingSnapshot>;
  /** The stale W gauge (B2-09ze). Used only on 'worker'; called once per render(). */
  readonly collectWaterStale?: () => Promise<WaterStaleSnapshot>;
  /** The 24 hours without a transfer gauge (B2-09zr). Used only on 'worker'; once per render(). */
  readonly collectUnsentOver24h?: () => Promise<UnsentOver24hSnapshot>;
  /** The transfer jobs sent again (B2-09zr). Used only on 'worker'; called once per render(). */
  readonly collectTransferResent?: () => Promise<TransferResentSnapshot>;
  /** The open post-credit diffs gauge (B2-02v). Used only on 'worker'; called once per render(). */
  readonly collectCreditPostcheck?: () => Promise<CreditPostcheckSnapshot>;
  /** The channel recon diff gauge (B2-09zn). Used only on 'worker'; called once per render(). */
  readonly collectChannelMismatch?: () => Promise<ChannelMismatchSnapshot>;
  /** The two latest-bill gauges (B2-09zn). Used only on 'worker'; called once per render(). */
  readonly collectSettleBillMismatch?: () => Promise<SettleBillMismatchSnapshot>;
  /** The payout failure gauges (B2-09zj). Used only on 'worker'; called once per render(). */
  readonly collectWithdrawalFail?: () => Promise<WithdrawalFailSnapshot>;
  /** The workbench daily row lag gauge (B1-34q). Used only on 'worker'; called once per render(). */
  readonly collectDashboardDayLag?: () => Promise<DashboardDayLagSnapshot>;
  /** couli_taobao_search_total (B1-04zy). Used only on 'api', never 'worker'; once per render(). */
  readonly collectTaobaoSearch?: () => TaobaoSearchMetricsSnapshot;
}

/** One series of couli_taobao_search_total; union's counter hands these over (no import of union). */
export interface TaobaoSearchMetricSample {
  readonly source: string;
  readonly outcome: string;
  readonly value: number;
}

/** Every series of couli_taobao_search_total counted so far in this process. */
export type TaobaoSearchMetricsSnapshot = readonly TaobaoSearchMetricSample[];

export interface MetricsRegistry {
  /** Content-Type of render()'s text (Prometheus text exposition format). */
  readonly contentType: string;
  /** Every registered metric in the Prometheus text exposition format. */
  render(): Promise<string>;
}

/** Prometheus text exposition format 0.0.4. */
const CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

interface Family {
  readonly name: string;
  readonly help: string;
  readonly type: 'gauge' | 'counter';
  readonly samples: readonly { readonly labels?: Record<string, string>; readonly value: number }[];
}

/** The five business gauges: snapshot key → metric name, help text and its one label. */
const BUSINESS_GAUGES: Readonly<
  Record<keyof WorkerMetricsSnapshot, { name: string; help: string; label: string }>
> = {
  queueFailed: {
    name: 'couli_queue_failed_jobs',
    help: 'Jobs in state failed, per queue (dead letter queues included).',
    label: 'queue',
  },
  deadLetters: {
    name: 'couli_queue_dead_letters',
    help: 'Jobs waiting in a dead letter queue (state created or retry).',
    label: 'queue',
  },
  backlog: {
    name: 'couli_queue_backlog_jobs',
    help: 'Jobs in state created that are due (start_after at or before now), per business queue.',
    label: 'queue',
  },
  oldestDueEvtAgeSeconds: {
    name: 'couli_evt_oldest_due_created_age_seconds',
    help: 'Age in seconds of the oldest due created job of each evt.* queue; 0 when none.',
    label: 'queue',
  },
  syncWatermarkLagSeconds: {
    name: 'couli_sync_watermark_lag_seconds',
    help: 'Seconds between now and the oldest sync cursor of each platform.',
    label: 'platform',
  },
};

const BUSINESS_KEYS = Object.keys(BUSINESS_GAUGES) as (keyof WorkerMetricsSnapshot)[];

/** The rescan position gauge (B1-01zzr): a scan position, not a watermark; no alert reads it. */
const RESCAN_POSITION_GAUGE = {
  name: 'couli_sync_rescan_position_seconds',
  help: 'Seconds between now and the oldest rescan cursor (query_kind rescan) of each app_id, platform and query_kind; a scan position, not a watermark.',
} as const;

/** The fund gauge with one label (reason): open order_sync_pending rows (BR-FUND-02). */
const PENDING_GAUGE = {
  name: 'couli_order_sync_pending_open',
  help: 'Open order_sync_pending rows per reason (UNMAPPED_STATUS: status code outside the map).',
  label: 'reason',
} as const;

type ScalarFundKey = Exclude<keyof FundMetricsSnapshot, 'orderSyncPendingOpen'>;

/** The four unlabelled fund gauges: snapshot key → metric name and help text. */
const SCALAR_FUND_GAUGES: Readonly<Record<ScalarFundKey, { name: string; help: string }>> = {
  billJobsFailed: {
    name: 'couli_settle_bill_jobs_failed',
    help: 'Monthly bill generation jobs (settle_jobs job bill) in status failed.',
  },
  partialBatches: {
    name: 'couli_settle_batches_partial',
    help: 'Settlement batches in status PARTIAL.',
  },
  beneficiariesHeldOver30Days: {
    name: 'couli_beneficiary_held_over_30d',
    help: 'Beneficiary shares still held 30 days or more after their first held event.',
  },
  payingNeedsManual: {
    name: 'couli_withdrawals_paying_needs_manual',
    help: 'Withdrawals in status PAYING whose result is unknown and needs a person (needs_manual).',
  },
};

const SCALAR_FUND_KEYS = Object.keys(SCALAR_FUND_GAUGES) as ScalarFundKey[];

/** The two auto-payout daily gauges (B1-01zzp), both labelled app_id so the rules divide them. */
const AUTO_PAYOUT_GAUGES: Readonly<
  Record<keyof AutoPayoutDailySnapshot, { name: string; help: string }>
> = {
  totalFen: {
    name: 'couli_auto_payout_daily_total_fen',
    help: 'Sum of amount_fen of auto-reviewed withdrawals not REJECTED or FAILED, reviewed in the current +08:00 day, per app_id.',
  },
  capFen: {
    name: 'couli_auto_payout_daily_cap_fen',
    help: 'The withdraw.auto_payout.platform_daily_max_fen B2-11c executes with (its default when absent or malformed), per app_id with a cap row or a nonzero total.',
  },
};

const AUTO_PAYOUT_KEYS = Object.keys(AUTO_PAYOUT_GAUGES) as (keyof AutoPayoutDailySnapshot)[];

const AUTO_PAYOUT_LABEL = 'app_id';

/** The Taobao search counter (B1-04zy): reasons stay out of the labels (warn log only). */
const TAOBAO_SEARCH_COUNTER = {
  name: 'couli_taobao_search_total',
  help: 'Taobao search attempts per source and outcome (fallback: the official attempt handed over to dataoke).',
} as const;

/** The empty reply counter (B1-01zzv, BR-AI-01): unlabelled, agent's process-local total. */
const AGENT_REPLY_EMPTY_COUNTER = {
  name: 'couli_agent_reply_empty_total',
  help: 'Agent runs ended by stop or limit without any text, card or suggestions, answered with the empty reply fallback.',
} as const;

function escapeHelp(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
}

function escapeLabelValue(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function formatValue(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return '+Inf';
  if (value === -Infinity) return '-Inf';
  return String(value);
}

function renderFamily(family: Family): string {
  let out = `# HELP ${family.name} ${escapeHelp(family.help)}\n# TYPE ${family.name} ${family.type}\n`;
  for (const sample of family.samples) {
    const pairs = Object.entries(sample.labels ?? {}).map(
      ([key, value]) => `${key}="${escapeLabelValue(value)}"`,
    );
    const labels = pairs.length === 0 ? '' : `{${pairs.join(',')}}`;
    out += `${family.name}${labels} ${formatValue(sample.value)}\n`;
  }
  return out;
}

/** B1-08zh: has a sample from the start, or increase() misses the first count. */
function pddServiceFeeFamily(): Family {
  return {
    name: 'couli_pdd_service_fee_missing_total',
    help: 'Pinduoduo reports without the service fee on orders that already have an estimate.',
    type: 'counter',
    samples: [{ value: pddServiceFeeMissingTotal() }],
  };
}

/** B1-08zy: taobao always present (0 until counted); pdd only after its first count (D10-1051). */
function serviceFeeMissingFamily(): Family {
  return {
    name: 'couli_service_fee_missing_total',
    help: 'Reports without the service fee on orders that already have an estimate, by platform.',
    type: 'counter',
    samples: serviceFeeMissingSamples().map(({ platform, value }) => ({
      labels: { platform },
      value,
    })),
  };
}

/** The process-level metrics, under the names the standard Node.js client exports. */
function processFamilies(): Family[] {
  const cpu = process.cpuUsage();
  const user = cpu.user / 1e6;
  const system = cpu.system / 1e6;
  const memory = process.memoryUsage();
  return [
    {
      name: 'process_cpu_user_seconds_total',
      help: 'Total user CPU time spent in seconds.',
      type: 'counter',
      samples: [{ value: user }],
    },
    {
      name: 'process_cpu_system_seconds_total',
      help: 'Total system CPU time spent in seconds.',
      type: 'counter',
      samples: [{ value: system }],
    },
    {
      name: 'process_cpu_seconds_total',
      help: 'Total user and system CPU time spent in seconds.',
      type: 'counter',
      samples: [{ value: user + system }],
    },
    {
      name: 'process_resident_memory_bytes',
      help: 'Resident memory size in bytes.',
      type: 'gauge',
      samples: [{ value: memory.rss }],
    },
    {
      name: 'process_start_time_seconds',
      help: 'Start time of the process since unix epoch in seconds.',
      type: 'gauge',
      // The process's own start instant (not a business clock reading).
      samples: [{ value: Math.round(performance.timeOrigin / 1000) }],
    },
    {
      name: 'nodejs_heap_size_total_bytes',
      help: 'Process heap size from Node.js in bytes.',
      type: 'gauge',
      samples: [{ value: memory.heapTotal }],
    },
    {
      name: 'nodejs_heap_size_used_bytes',
      help: 'Process heap size used from Node.js in bytes.',
      type: 'gauge',
      samples: [{ value: memory.heapUsed }],
    },
  ];
}

function businessFamilies(snapshot: WorkerCollection): Family[] {
  const gauges = BUSINESS_KEYS.map((key) => {
    const { name, help, label } = BUSINESS_GAUGES[key];
    // Only this snapshot's series: one that disappeared does not keep its previous value.
    const samples = Object.entries(snapshot[key]).map(([value, sample]) => ({
      labels: { [label]: value },
      value: sample,
    }));
    return { name, help, type: 'gauge' as const, samples };
  });
  // Only this snapshot's rescan groups: none (or a bare snapshot without them) has no series.
  const rescan = snapshot.rescanPositionSeconds ?? [];
  const rescanPosition: Family = {
    name: RESCAN_POSITION_GAUGE.name,
    help: RESCAN_POSITION_GAUGE.help,
    type: 'gauge',
    samples: rescan.map(({ appId, platform, queryKind, seconds }) => ({
      labels: { app_id: appId, platform, query_kind: queryKind },
      value: seconds,
    })),
  };
  return [...gauges, rescanPosition];
}

function fundFamilies(snapshot: FundMetricsSnapshot): Family[] {
  // Only this snapshot's reasons: one without open rows has no series (not a stale or made-up 0).
  const pending: Family = {
    name: PENDING_GAUGE.name,
    help: PENDING_GAUGE.help,
    type: 'gauge',
    samples: Object.entries(snapshot.orderSyncPendingOpen).map(([reason, value]) => ({
      labels: { [PENDING_GAUGE.label]: reason },
      value,
    })),
  };
  // The scalar gauges are always exported, 0 included (the rules compare with > 0).
  const scalars = SCALAR_FUND_KEYS.map((key) => ({
    name: SCALAR_FUND_GAUGES[key].name,
    help: SCALAR_FUND_GAUGES[key].help,
    type: 'gauge' as const,
    samples: [{ value: snapshot[key] }],
  }));
  return [pending, ...scalars];
}

function autoPayoutFamilies(snapshot: AutoPayoutDailySnapshot): Family[] {
  // Only this snapshot's app_ids: one that disappeared does not keep its previous value.
  return AUTO_PAYOUT_KEYS.map((key) => ({
    name: AUTO_PAYOUT_GAUGES[key].name,
    help: AUTO_PAYOUT_GAUGES[key].help,
    type: 'gauge' as const,
    samples: Object.entries(snapshot[key]).map(([appId, value]) => ({
      labels: { [AUTO_PAYOUT_LABEL]: appId },
      value,
    })),
  }));
}

/** The water level gauge (B2-09j): only this snapshot's app_ids, an app without a conclusion has none. */
function waterLowFamilies(snapshot: WaterLowSnapshot): Family[] {
  return [
    {
      name: WATER_LOW_GAUGE.name,
      help: WATER_LOW_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.waterLow).map(([appId, value]) => ({
        labels: { [WATER_LOW_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The agent trace missing gauge (B3-08za): only this snapshot's app_ids, none made up as 0. */
function agentTraceMissingFamilies(snapshot: AgentTraceMissingSnapshot): Family[] {
  return [
    {
      name: AGENT_TRACE_MISSING_GAUGE.name,
      help: AGENT_TRACE_MISSING_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.missingRuns).map(([appId, value]) => ({
        labels: { [AGENT_TRACE_MISSING_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The stale W gauge (B2-09ze): only this snapshot's app_ids, an app without waiting withdrawals has none. */
function waterStaleFamilies(snapshot: WaterStaleSnapshot): Family[] {
  return [
    {
      name: WATER_STALE_GAUGE.name,
      help: WATER_STALE_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.waterStale).map(([appId, value]) => ({
        labels: { [WATER_STALE_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The 24 hours without a transfer gauge (B2-09zr): only this snapshot's app_ids, none made up. */
function unsentOver24hFamilies(snapshot: UnsentOver24hSnapshot): Family[] {
  return [
    {
      name: UNSENT_OVER_24H_GAUGE.name,
      help: UNSENT_OVER_24H_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.over24h).map(([appId, value]) => ({
        labels: { [UNSENT_OVER_24H_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The transfer jobs sent again (B2-09zr): one sample per job of this snapshot, never summed up. */
function transferResentFamilies(snapshot: TransferResentSnapshot): Family[] {
  const { name, help, appLabel, jobLabel } = TRANSFER_RESENT_GAUGE;
  return [
    {
      name,
      help,
      type: 'gauge',
      samples: Object.entries(snapshot.jobs).map(([jobId, job]) => ({
        labels: { [appLabel]: job.appId, [jobLabel]: jobId },
        value: job.createdAtSeconds,
      })),
    },
  ];
}

/** The open post-credit diffs gauge (B2-02v): only this snapshot's app_ids, an app without any has none. */
function creditPostcheckFamilies(snapshot: CreditPostcheckSnapshot): Family[] {
  return [
    {
      name: CREDIT_POSTCHECK_GAUGE.name,
      help: CREDIT_POSTCHECK_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.open).map(([appId, value]) => ({
        labels: { [CREDIT_POSTCHECK_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The channel recon diff gauge (B2-09zn): only this snapshot's app_ids, an app without any has none. */
function channelMismatchFamilies(snapshot: ChannelMismatchSnapshot): Family[] {
  return [
    {
      name: CHANNEL_MISMATCH_GAUGE.name,
      help: CHANNEL_MISMATCH_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.open).map(([appId, value]) => ({
        labels: { [CHANNEL_MISMATCH_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/**
 * The two latest-bill gauges (B2-09zn): both from the same entry of the same snapshot, so an app has
 * both samples or neither; 0 is kept, an app without a value has none.
 */
function settleBillMismatchFamilies(snapshot: SettleBillMismatchSnapshot): Family[] {
  const bills = Object.entries(snapshot.bills);
  const label = SETTLE_BILL_MISMATCH_GAUGES.label;
  return [
    {
      name: SETTLE_BILL_MISMATCH_GAUGES.amountMismatch.name,
      help: SETTLE_BILL_MISMATCH_GAUGES.amountMismatch.help,
      type: 'gauge',
      samples: bills.map(([appId, bill]) => ({
        labels: { [label]: appId },
        value: bill.amountMismatch,
      })),
    },
    {
      name: SETTLE_BILL_MISMATCH_GAUGES.generatedAt.name,
      help: SETTLE_BILL_MISMATCH_GAUGES.generatedAt.help,
      type: 'gauge',
      samples: bills.map(([appId, bill]) => ({
        labels: { [label]: appId },
        value: bill.generatedAtSeconds,
      })),
    },
  ];
}

const WITHDRAWAL_FAIL_KEYS = Object.keys(
  WITHDRAWAL_FAIL_GAUGES,
) as (keyof WithdrawalFailSnapshot)[];

/** The payout failure gauges (B2-09zj): only this snapshot's app_ids, none made up as 0. */
function withdrawalFailFamilies(snapshot: WithdrawalFailSnapshot): Family[] {
  return WITHDRAWAL_FAIL_KEYS.map((key) => ({
    name: WITHDRAWAL_FAIL_GAUGES[key].name,
    help: WITHDRAWAL_FAIL_GAUGES[key].help,
    type: 'gauge' as const,
    samples: Object.entries(snapshot[key]).map(([appId, value]) => ({
      labels: { [WITHDRAWAL_FAIL_LABEL]: appId },
      value,
    })),
  }));
}

/** The workbench daily row lag gauge (B1-34q): only this snapshot's app_ids, none made up. */
function dashboardDayLagFamilies(snapshot: DashboardDayLagSnapshot): Family[] {
  return [
    {
      name: DASHBOARD_DAY_LAG_GAUGE.name,
      help: DASHBOARD_DAY_LAG_GAUGE.help,
      type: 'gauge',
      samples: Object.entries(snapshot.lagDays).map(([appId, value]) => ({
        labels: { [DASHBOARD_DAY_LAG_GAUGE.label]: appId },
        value,
      })),
    },
  ];
}

/** The review overdue gauge (B2-05o): always exported, 0 included (the rule compares with > 0). */
function reviewOverdueFamilies(snapshot: ReviewOverdueSnapshot): Family[] {
  return [
    {
      name: REVIEW_OVERDUE_GAUGE.name,
      help: REVIEW_OVERDUE_GAUGE.help,
      type: 'gauge',
      samples: [{ value: snapshot.reviewOverdue }],
    },
  ];
}

function agentReplyEmptyFamilies(total: number): Family[] {
  return [
    {
      name: AGENT_REPLY_EMPTY_COUNTER.name,
      help: AGENT_REPLY_EMPTY_COUNTER.help,
      type: 'counter',
      samples: [{ value: total }],
    },
  ];
}

function taobaoSearchFamilies(snapshot: TaobaoSearchMetricsSnapshot): Family[] {
  return [
    {
      name: TAOBAO_SEARCH_COUNTER.name,
      help: TAOBAO_SEARCH_COUNTER.help,
      type: 'counter',
      samples: snapshot.map(({ source, outcome, value }) => ({
        labels: { source, outcome },
        value,
      })),
    },
  ];
}

export function createMetricsRegistry(options: MetricsRegistryOptions): MetricsRegistry {
  const worker = options.entry === 'worker';
  const collect = worker ? options.collect : undefined;
  const collectFund = worker ? options.collectFund : undefined;
  const collectAutoPayout = worker ? options.collectAutoPayout : undefined;
  const collectReviewOverdue = worker ? options.collectReviewOverdue : undefined;
  const collectWaterLow = worker ? options.collectWaterLow : undefined;
  const collectAgentTraceMissing = worker ? options.collectAgentTraceMissing : undefined;
  const collectWaterStale = worker ? options.collectWaterStale : undefined;
  const collectUnsentOver24h = worker ? options.collectUnsentOver24h : undefined;
  const collectTransferResent = worker ? options.collectTransferResent : undefined;
  const collectCreditPostcheck = worker ? options.collectCreditPostcheck : undefined;
  const collectChannelMismatch = worker ? options.collectChannelMismatch : undefined;
  const collectSettleBillMismatch = worker ? options.collectSettleBillMismatch : undefined;
  const collectWithdrawalFail = worker ? options.collectWithdrawalFail : undefined;
  const collectDashboardDayLag = worker ? options.collectDashboardDayLag : undefined;
  const collectTaobaoSearch = options.entry === 'api' ? options.collectTaobaoSearch : undefined;
  const collectAgentReplyEmpty =
    options.entry === 'stream' ? options.collectAgentReplyEmpty : undefined;
  return {
    contentType: CONTENT_TYPE,
    async render() {
      // Business, fund, auto-payout and review overdue values first, then the process values of
      // the same scrape. Any collection rejecting (or throwing synchronously) rejects the whole
      // render.
      const [
        business,
        fund,
        autoPayout,
        reviewOverdue,
        waterLow,
        agentTraceMissing,
        waterStale,
        unsentOver24h,
        transferResent,
        creditPostcheck,
        channelMismatch,
        settleBillMismatch,
        withdrawalFail,
        dashboardDayLag,
      ] = await Promise.all([
        collect === undefined ? [] : collect().then(businessFamilies),
        collectFund === undefined ? [] : collectFund().then(fundFamilies),
        collectAutoPayout === undefined
          ? []
          : Promise.resolve().then(collectAutoPayout).then(autoPayoutFamilies),
        collectReviewOverdue === undefined
          ? []
          : Promise.resolve().then(collectReviewOverdue).then(reviewOverdueFamilies),
        collectWaterLow === undefined
          ? []
          : Promise.resolve().then(collectWaterLow).then(waterLowFamilies),
        collectAgentTraceMissing === undefined
          ? []
          : Promise.resolve().then(collectAgentTraceMissing).then(agentTraceMissingFamilies),
        collectWaterStale === undefined
          ? []
          : Promise.resolve().then(collectWaterStale).then(waterStaleFamilies),
        collectUnsentOver24h === undefined
          ? []
          : Promise.resolve().then(collectUnsentOver24h).then(unsentOver24hFamilies),
        collectTransferResent === undefined
          ? []
          : Promise.resolve().then(collectTransferResent).then(transferResentFamilies),
        collectCreditPostcheck === undefined
          ? []
          : Promise.resolve().then(collectCreditPostcheck).then(creditPostcheckFamilies),
        collectChannelMismatch === undefined
          ? []
          : Promise.resolve().then(collectChannelMismatch).then(channelMismatchFamilies),
        collectSettleBillMismatch === undefined
          ? []
          : Promise.resolve().then(collectSettleBillMismatch).then(settleBillMismatchFamilies),
        collectWithdrawalFail === undefined
          ? []
          : Promise.resolve().then(collectWithdrawalFail).then(withdrawalFailFamilies),
        collectDashboardDayLag === undefined
          ? []
          : Promise.resolve().then(collectDashboardDayLag).then(dashboardDayLagFamilies),
      ]);
      const taobaoSearch =
        collectTaobaoSearch === undefined ? [] : taobaoSearchFamilies(collectTaobaoSearch());
      const agentReplyEmpty =
        collectAgentReplyEmpty === undefined
          ? []
          : agentReplyEmptyFamilies(collectAgentReplyEmpty());
      return [
        ...business,
        ...fund,
        ...autoPayout,
        ...reviewOverdue,
        ...waterLow,
        ...agentTraceMissing,
        ...waterStale,
        ...unsentOver24h,
        ...transferResent,
        ...creditPostcheck,
        ...channelMismatch,
        ...settleBillMismatch,
        ...withdrawalFail,
        ...dashboardDayLag,
        ...taobaoSearch,
        ...agentReplyEmpty,
        pddServiceFeeFamily(),
        serviceFeeMissingFamily(),
        ...processFamilies(),
      ]
        .map(renderFamily)
        .join('');
    },
  };
}
