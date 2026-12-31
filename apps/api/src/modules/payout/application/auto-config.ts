// B2-11d: the BR-WDR-30 开启前置检查 over the stored configuration: reads the four
// payout.auto_enable_check.* keys through the config port (the caller's appId and handle; a
// missing row is unset and does not pass) and the days the daily channel reconciliation
// (BR-WDR-23) has run through from the reconciliation port, then judges them with
// checkAutoPayoutEnable. The days are a fact, never a configuration key (编排裁定 D10-392); until
// the daily reconciliation lands the default port answers 0 (fail-closed).
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';

import {
  checkAutoPayoutEnable,
  type AutoPayoutEnableCheck,
  type AutoPayoutEnableKey,
} from '../domain/auto-config.ts';
import type { PayoutConfigPort } from './withdraw-rules.ts';

/** The daily channel reconciliation's record (BR-WDR-23). */
export interface ReconPassedDaysPort {
  /** Consecutive days, up to the latest one, that the daily reconciliation has run through. */
  passedDays(appId: string, handle: Kysely<DB>): Promise<number>;
}

const REQUIRED_KEYS: readonly AutoPayoutEnableKey[] = [
  'payout.auto_enable_check.limits_supported',
  'payout.auto_enable_check.status_codes_supported',
];
const REFERENCE_KEYS: readonly AutoPayoutEnableKey[] = [
  'payout.auto_enable_check.bill_out_biz_no_supported',
  'payout.auto_enable_check.recon_required_days',
];

export interface AutoPayoutEnableOptions {
  readonly config: PayoutConfigPort;
  readonly recon: ReconPassedDaysPort;
}

/**
 * The two required items must be readable. The reference items never stop the owner from enabling
 * (BR-WDR-30): one that cannot be read is listed as not passed. `handle` is not a transaction,
 * which a failed statement would abort.
 */
export async function readAutoPayoutEnableCheck(
  appId: string,
  handle: Kysely<DB>,
  options: AutoPayoutEnableOptions,
): Promise<AutoPayoutEnableCheck> {
  const values = new Map<string, unknown>();
  const read = async (key: AutoPayoutEnableKey): Promise<void> => {
    const row = await options.config.configValue(appId, key, handle);
    if (row !== null) values.set(key, row.value);
  };
  for (const key of REQUIRED_KEYS) await read(key);
  for (const key of REFERENCE_KEYS) await read(key).catch(() => undefined);
  const days = await options.recon.passedDays(appId, handle).catch(() => 0);
  return checkAutoPayoutEnable(values, days);
}

/** The port until the daily reconciliation (BR-WDR-23) lands: always 0 days. */
export function createDefaultReconPassedDays(): ReconPassedDaysPort {
  return { passedDays: () => Promise.resolve(0) };
}
