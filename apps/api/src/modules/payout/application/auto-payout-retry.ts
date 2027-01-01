// B2-11i (规划/08 BR-WDR-30 细则「EXECUTE 未通过」): withdrawals judged automatic whose EXECUTE was
// refused, or that W9 returned before any transfer, are executed again once the reason has cleared.
// One run scans the candidates by reviewed_at and handles each in its own transaction:
//   locks    users row → ledger.lockBalances → the withdrawal row (BR-WDR-07 order, as the decision).
//   re-read  still due (domain/auto-retry.ts autoRetryDue) and without a transfer attempt, else
//            nothing (BR-WDR-14: a withdrawal has at most one transfer).
//   ① withdraw.auto_payout.enabled off → execute_blocked auto_disabled; ② the live blacklist hits →
//            blacklist_hit. Neither is retryable: a person takes over, also after the switch is back.
//   ③ payout.enabled off, payout.queue_paused on, or the channel off / paused → nothing is written
//            and no batch is made.
//   ④ executeBatch as 'system:auto_payout' judges everything else (member blocks, watermark).
//            PAYING drops execute_blocked; otherwise the new reason is stored when it changed.
// The decision ①–⑬ is not judged again and ⑦ ⑨ are not counted twice (reviewed_at is unchanged).
// Each withdrawal is judged at the time its own locks are held, not at the start of the round.
// `limit` bounds the transactions of a run. The candidates take turns: a run that leaves some
// unhandled remembers where it stopped and the next one goes on from there; after the last one it
// starts again from the oldest review. So rows that stay blocked never keep the others out, and each
// one whose turn it is gets every check above, whatever the row before it met. The place and
// the 5 minutes are each worker process's own (BR-WDR-30: one worker is deployed, two only while a
// release switches over): after a restart the turns start from the oldest again, which only checks
// some rows once more.
// One run at a time in the whole deployment: a session-level advisory lock, on a connection of its
// own, is held for the run; a process that does not get it does nothing until its next tick.
// Rule tests: test/spec/payout/auto-payout-retry/**.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`.
import type { DB } from '@couli/db';
import { sql, type Transaction } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import { autoRetryDue, executeBlockedOf } from '../domain/auto-retry.ts';
import { waitingAutoPayoutRow } from '../infra/admin-withdrawals-store.ts';
import { createPayoutAttemptsStore } from '../infra/payout-attempts-store.ts';
import type { AutoPayoutOptions } from './auto-payout.ts';
import {
  PAYOUT_EXECUTE_CONFIG_KEYS,
  PAYOUT_EXECUTE_DEFAULTS,
  SYSTEM_AUTO_PAYOUT,
  parsePayoutSwitch,
  readPayoutSetting,
} from './payout-execute.ts';

/** BR-WDR-30: a round every 5 minutes. */
export const AUTO_PAYOUT_RETRY_INTERVAL_MS = 300_000;
const DEFAULT_LIMIT = 100;
const RUN_LOCK = 'payout.auto_payout_retry';
const AUTO_ENABLED = 'withdraw.auto_payout.enabled';
const AUTO_DISABLED = 'auto_disabled';
const BLACKLIST_HIT = 'blacklist_hit';

export interface AutoPayoutRetryOptions extends Pick<
  AutoPayoutOptions,
  'db' | 'logger' | 'config' | 'ledger' | 'lockUsersForUpdate' | 'blacklist' | 'execute'
> {
  /** Withdrawals handled per run (default 100). */
  readonly limit?: number;
  /** Read again under each withdrawal's locks; without it the run's `now` holds for all of them. */
  readonly clock?: Clock;
}

export interface AutoPayoutRetryResult {
  /** Candidates handled in a transaction of their own. */
  scanned: number;
  paying: number;
  /** Handled and still waiting for the system. */
  waiting: number;
  /** Handed to a person by this run. */
  manual: number;
  failed: number;
}

export interface AutoPayoutRetry {
  run(now: Date): Promise<AutoPayoutRetryResult>;
}

type Outcome = 'paying' | 'waiting' | 'manual' | 'skipped';

interface Target {
  readonly id: string;
  readonly app_id: string;
  readonly user_id: string;
}

/** Where a run stopped. The time is PostgreSQL's own text: a Date would lose its microseconds. */
interface Place {
  readonly reviewed_at: string;
  readonly id: string;
}

function nothingDone(): AutoPayoutRetryResult {
  return { scanned: 0, paying: 0, waiting: 0, manual: 0, failed: 0 };
}

type ChannelName = keyof typeof PAYOUT_EXECUTE_DEFAULTS.channelEnabled;

function isChannel(value: string): value is ChannelName {
  return Object.hasOwn(PAYOUT_EXECUTE_DEFAULTS.channelEnabled, value);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

const COLUMNS = [
  'id',
  'app_id',
  'user_id',
  'status',
  'review_mode',
  'reviewed_at',
  'blocked_reason',
  'hold_reason',
  'hold_at',
  'auto_decision',
  'payee_hmac',
  'payout_method',
  'payout_channel',
] as const;

export function createAutoPayoutRetry(options: AutoPayoutRetryOptions): AutoPayoutRetry {
  const { db, logger, config, ledger } = options;
  const limit = options.limit ?? DEFAULT_LIMIT;
  const attempts = createPayoutAttemptsStore();
  let stoppedAt: Place | null = null;

  function setting(
    trx: Transaction<DB>,
    appId: string,
    key: string,
    fallback: boolean,
  ): Promise<boolean> {
    return readPayoutSetting({ config, logger }, trx, appId, key, parsePayoutSwitch, fallback);
  }

  /** ③: the switches EXECUTE needs; closed ones would only leave an empty batch behind. */
  async function open(trx: Transaction<DB>, appId: string, channel: string): Promise<boolean> {
    const keys = PAYOUT_EXECUTE_CONFIG_KEYS;
    const defaults = PAYOUT_EXECUTE_DEFAULTS;
    if (!isChannel(channel)) return false;
    return (
      (await setting(trx, appId, keys.enabled, defaults.enabled)) &&
      !(await setting(trx, appId, keys.queuePaused, defaults.queuePaused)) &&
      (await setting(trx, appId, keys.channelEnabled(channel), defaults.channelEnabled[channel])) &&
      !(await setting(trx, appId, keys.channelPaused(channel), defaults.channelPaused))
    );
  }

  async function retryOne(
    trx: Transaction<DB>,
    target: Target,
    roundStart: Date,
  ): Promise<Outcome> {
    const { id, app_id: appId, user_id: userId } = target;
    const selection = { appId, userIds: [userId] };
    await options.lockUsersForUpdate(trx, selection);
    await ledger.lockBalances(trx, selection);
    const row = await trx
      .withSchema('app')
      .selectFrom('withdrawals')
      .select(COLUMNS)
      .where('app_id', '=', appId)
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (row === undefined) return 'skipped';
    const now = options.clock?.now() ?? roundStart;
    const recorded = executeBlockedOf(row.auto_decision);
    if (!autoRetryDue({ ...row, execute_blocked: recorded }, now)) return 'skipped';
    if (await attempts.hasTransfer(trx, { appId, withdrawalId: id })) return 'skipped';

    async function store(reason: string | null): Promise<void> {
      if (reason === recorded) return;
      const value =
        reason === null
          ? sql<DB['withdrawals']['auto_decision']>`auto_decision - 'execute_blocked'`
          : sql<
              DB['withdrawals']['auto_decision']
            >`auto_decision || jsonb_build_object('execute_blocked', ${reason}::text)`;
      await trx
        .withSchema('app')
        .updateTable('withdrawals')
        .set({ auto_decision: value, updated_at: now })
        .where('app_id', '=', appId)
        .where('id', '=', id)
        .execute();
    }

    if (!(await setting(trx, appId, AUTO_ENABLED, false))) {
      await store(AUTO_DISABLED);
      return 'manual';
    }
    const hit = await options.blacklist.hit(trx, {
      appId,
      userId,
      payeeHmac: row.payee_hmac,
      payoutMethod: row.payout_method,
    });
    if (hit) {
      await store(BLACKLIST_HIT);
      return 'manual';
    }
    if (!(await open(trx, appId, row.payout_channel))) return 'waiting';
    const executed = await options.execute.executeBatch(trx, {
      appId,
      members: [id],
      executorId: SYSTEM_AUTO_PAYOUT,
      now,
    });
    if (executed.kind !== 'rejected' && executed.paying.includes(id)) {
      await store(null);
      return 'paying';
    }
    const reason =
      executed.kind === 'rejected'
        ? executed.reason
        : (executed.left.find((item) => item.id === id)?.reason ?? 'not_approved');
    await store(reason);
    return autoRetryDue({ ...row, execute_blocked: reason }, now) ? 'waiting' : 'manual';
  }

  /** The due candidates, oldest review first; only those after `place` when it is given. */
  async function candidates(now: Date, place: Place | null): Promise<readonly (Target & Place)[]> {
    const rows = await db
      .withSchema('app')
      .selectFrom('withdrawals')
      .select(COLUMNS)
      .select(sql<string>`reviewed_at::text`.as('reviewed_at_text'))
      .where(waitingAutoPayoutRow)
      // Never executed again (BR-WDR-14); left out here so that they use none of the limit.
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('payout_attempts')
              .select('payout_attempts.id')
              .whereRef('payout_attempts.withdrawal_id', '=', 'withdrawals.id')
              .where('payout_attempts.kind', '=', 'transfer'),
          ),
        ),
      )
      .$if(place !== null, (query) =>
        query.where(
          sql<boolean>`(reviewed_at, id) > (${place?.reviewed_at}::timestamptz, ${place?.id}::uuid)`,
        ),
      )
      .orderBy('reviewed_at')
      .orderBy('id')
      .execute();
    // autoRetryDue leaves out a daily_cap return before its day.
    return rows
      .filter((row) =>
        autoRetryDue({ ...row, execute_blocked: executeBlockedOf(row.auto_decision) }, now),
      )
      .map((row) => ({
        id: row.id,
        app_id: row.app_id,
        user_id: row.user_id,
        reviewed_at: row.reviewed_at_text,
      }));
  }

  async function round(now: Date): Promise<AutoPayoutRetryResult> {
    const result = nothingDone();
    let queue = await candidates(now, stoppedAt);
    if (queue.length === 0 && stoppedAt !== null) queue = await candidates(now, null);
    const turn = queue.slice(0, limit);
    for (const target of turn) {
      result.scanned += 1;
      try {
        const outcome = await db.transaction().execute((trx) => retryOne(trx, target, now));
        if (outcome !== 'skipped') result[outcome] += 1;
      } catch (error: unknown) {
        // One withdrawal's failure rolls back its own transaction only; its next turn tries again.
        result.failed += 1;
        logger.warn(
          {
            app_id: target.app_id,
            withdrawal_id: target.id,
            error_name: errorName(error),
          },
          'auto_payout_retry_item_failed',
        );
      }
    }
    stoppedAt = queue.length > turn.length ? (turn.at(-1) ?? null) : null;
    return result;
  }

  return {
    run: (now) =>
      db.connection().execute(async (connection) => {
        const { rows } = await sql<{
          locked: boolean;
        }>`SELECT pg_try_advisory_lock(hashtextextended(${RUN_LOCK}, 0)) AS locked`.execute(
          connection,
        );
        if (rows[0]?.locked !== true) return nothingDone();
        try {
          return await round(now);
        } finally {
          await sql`SELECT pg_advisory_unlock(hashtextextended(${RUN_LOCK}, 0))`.execute(
            connection,
          );
        }
      }),
  };
}

export interface AutoPayoutRetryWorker {
  stop(): Promise<void>;
}

/** The worker's timer: one round at once, then every 5 minutes, never two at a time. */
export function startAutoPayoutRetryWorker(options: {
  readonly autoRetry: AutoPayoutRetry;
  readonly clock: Clock;
  readonly logger: AutoPayoutOptions['logger'];
}): AutoPayoutRetryWorker {
  const { autoRetry, clock, logger } = options;
  let running = false;
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  const round = async (): Promise<void> => {
    try {
      const result = await autoRetry.run(clock.now());
      logger.info?.({ ...result }, 'auto_payout_retry_done');
    } catch (error: unknown) {
      logger.warn({ error_name: errorName(error) }, 'auto_payout_retry_failed');
    } finally {
      running = false;
    }
  };
  // Only a round that starts replaces inFlight: a skipped one leaves it on the running round.
  const tick = (): void => {
    if (running || stopped) return;
    running = true;
    inFlight = round();
  };
  tick();
  const interval = setInterval(tick, AUTO_PAYOUT_RETRY_INTERVAL_MS);
  interval.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(interval);
      await inFlight;
    },
  };
}
