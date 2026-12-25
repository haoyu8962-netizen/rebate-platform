// The worker's two gauges of payouts that were never sent (B2-09zr; BR-WDR-13, BR-WDR-24; D10-4623),
// from payout's read-only ports, wired by entry.ts (platform imports no business module):
// - couli_payout_unsent_over_24h: withdrawals executed 24 hours ago or more without a transfer
//   attempt, one sample per app_id;
// - couli_payout_transfer_resent_timestamp_seconds: one sample per transfer job that was sent again
//   (app_id, job_id), its creation time in Unix seconds. One per job and not a sum per app: a second
//   job of the same app must be an alert of its own.
// Only the worker exports them; couli-fund.yaml alerts on them. An app or a job without a value has no
// sample: it is never 0.
import type { Clock } from '../clock/index.ts';
import { cacheCollector } from './cache.ts';

/** One scrape's withdrawals without a transfer attempt. */
export interface UnsentOver24hSnapshot {
  /** app_id → withdrawals; an app without any has no key. */
  readonly over24h: Readonly<Record<string, number>>;
}

/** One scrape's transfer jobs that were sent again. */
export interface TransferResentSnapshot {
  /** job id → its app and creation time in Unix seconds (fraction kept). */
  readonly jobs: Readonly<
    Record<string, { readonly appId: string; readonly createdAtSeconds: number }>
  >;
}

/** The 24 hours without a transfer gauge and its label. */
export const UNSENT_OVER_24H_GAUGE = {
  name: 'couli_payout_unsent_over_24h',
  help: 'Withdrawals in PAYING without needs_manual, executed 24 hours ago or more and without any transfer attempt, per app_id; no sample for an app without any (BR-WDR-13).',
  label: 'app_id',
} as const;

/** The gauge of the transfer jobs sent again and its two labels. */
export const TRANSFER_RESENT_GAUGE = {
  name: 'couli_payout_transfer_resent_timestamp_seconds',
  help: 'Creation time in Unix seconds of each transfer job that was sent again for a withdrawal without a transfer attempt, per app_id and job_id, while the queue keeps the job (BR-WDR-13).',
  appLabel: 'app_id',
  jobLabel: 'job_id',
} as const;

/** Default freshness of a cached snapshot: 5 minutes (规划/02 §13 common granularity). */
const DEFAULT_TTL_MS = 300_000;

/**
 * The worker's collection cached for 5 minutes by default: never a rejected snapshot, so a failed
 * read fails the scrape and the next scrape reads again; an expired snapshot never stands in for it.
 */
export function cacheUnsentOver24hCollector(
  collect: () => Promise<UnsentOver24hSnapshot>,
  clock: Clock,
  ttlMs = DEFAULT_TTL_MS,
): () => Promise<UnsentOver24hSnapshot> {
  return cacheCollector(collect, clock, ttlMs);
}

/** The jobs sent again, cached the same way as cacheUnsentOver24hCollector. */
export function cacheTransferResentCollector(
  collect: () => Promise<TransferResentSnapshot>,
  clock: Clock,
  ttlMs = DEFAULT_TTL_MS,
): () => Promise<TransferResentSnapshot> {
  return cacheCollector(collect, clock, ttlMs);
}
