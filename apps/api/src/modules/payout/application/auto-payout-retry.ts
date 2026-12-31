import type { Clock } from '../../platform/index.ts';
import type { AutoPayoutOptions } from './auto-payout.ts';

export type AutoPayoutRetryOptions = Pick<
  AutoPayoutOptions,
  'db' | 'logger' | 'config' | 'ledger' | 'lockUsersForUpdate' | 'blacklist' | 'execute'
> & { limit?: number };

export interface AutoPayoutRetry {
  run(now: Date): Promise<{
    scanned: number;
    paying: number;
    waiting: number;
    manual: number;
    failed: number;
  }>;
}

export function createAutoPayoutRetry(options: AutoPayoutRetryOptions): AutoPayoutRetry {
  void options;
  throw new Error('NotImplemented: createAutoPayoutRetry');
}

export function startAutoPayoutRetryWorker(options: {
  autoRetry: AutoPayoutRetry;
  clock: Clock;
  logger: AutoPayoutOptions['logger'];
}): { stop(): Promise<void> } {
  void options;
  throw new Error('NotImplemented: startAutoPayoutRetryWorker');
}
