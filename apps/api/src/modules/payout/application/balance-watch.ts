import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { PayoutChannel } from '../infra/channels/payout-channel.ts';
import type { QueryRecoveryLogger } from './query-recovery.ts';

export interface BalanceWatchOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: QueryRecoveryLogger;
  readonly channel: Pick<PayoutChannel, 'availableBalance'>;
  readonly appIds: (db: Kysely<DB>) => Promise<readonly string[]>;
}

export function startBalanceWatch(options: BalanceWatchOptions): { stop(): Promise<void> } {
  void options;
  throw new Error('NotImplemented: startBalanceWatch');
}
