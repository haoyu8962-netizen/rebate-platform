// Admission of PUT /v1/me/payout-account's bank-card requests (payout-bank-card.ts「Connections」;
// 规划/02 §18 并发固定做法, as linking's getBindingAdmission).
//
// Such a request takes a second connection beside its claim's for its short transactions. The
// limit is derived from the pool: its size less the union binding submissions' BIND_CONCURRENCY,
// less one connection kept for those short transactions.
//
// A request over the limit waits without a connection, first come first served; a full queue or an
// expired wait is refused (42901 + Retry-After) before the claim opens: no key record, no token
// judged, no quota or vendor call, so the same key and token can be sent again.
import { poolMaxOf, type DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { BIND_CONCURRENCY, createBoundedQueue } from '../../linking/index.ts';
import type { RootLogger } from '../../platform/index.ts';
import type { BankCardAdmission } from './payout-bank-card.ts';

/** Requests waiting for a slot, without a connection. */
const QUEUE_CAPACITY = 16;
/** Longest wait for a slot before the request is refused. */
const WAIT_MS = 2000;

/** Bank-card requests that may hold their claim at once on a pool of `poolMax` connections. */
export function bankCardConcurrency(poolMax: number): number {
  return Math.max(1, poolMax - BIND_CONCURRENCY - 1);
}

/** The one queue of the process, created with the service; `db` is the pool the claims use. */
export function createBankCardAdmission(options: {
  readonly db: Kysely<DB>;
  readonly logger: RootLogger;
}): BankCardAdmission {
  const queue = createBoundedQueue({
    // A handle of unknown size (none in the process entries): one at a time.
    concurrency: bankCardConcurrency(poolMaxOf(options.db) ?? 0),
    queueCapacity: QUEUE_CAPACITY,
    waitMs: WAIT_MS,
  });
  return Object.freeze({
    async run<T>(work: () => Promise<T>) {
      const admitted = await queue.run(work);
      if (admitted.kind !== 'completed') {
        options.logger.warn(
          { reason: admitted.kind },
          'payout_account_bank_card_admission_refused',
        );
      }
      return admitted;
    },
  });
}
