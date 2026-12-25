// B2-06e: crash recovery of the query chain (规划/08 BR-WDR-14; 规划/12 §5.4). scan(handle, now)
// looks at every app's withdrawals in PAYING with needs_manual = false that have a kind=transfer
// attempt (any result; T = the earliest one's `at`):
//   manualDue(schedule, T, now) → CAS needs_manual = true (row_version + 1, on attemptsDb: only
//     couli_payout may write it), logger.warn({ withdrawal_id, out_biz_no, point },
//     'payout_needs_manual'), no job; counted in `manual`.
//   otherwise n = the first point with T + queryPointOffsetSeconds(n) > now and
//     queue.send('payout', 'query', { withdrawal_id, execute_seq, app_id, point: n },
//       { trx, singletonKey: `${withdrawal_id}:${execute_seq}:query:${n}`,
//         delaySeconds: min(T + offset(n), T + manual_after) − now })
//     a send that returns null (a queued or active job of that key already exists) is not
//     counted; one that returns an id is counted in `enqueued`.
// The same scan re-sends what never reached a transfer (BR-WDR-13): a withdrawal in PAYING with
// needs_manual = false, no transfer attempt of any result, executed at least STRANDED_AFTER_MS ago
// and without a queued, waiting or active `transfer`, `review` or `release` job of its current
// execute_seq gets EXECUTE's own `transfer` job again, while its app has payout.enabled on and
// payout.queue_paused off:
//     queue.send('payout', 'transfer', { withdrawal_id, execute_seq, app_id },
//       { trx, singletonKey: `${withdrawal_id}:${execute_seq}` })
// and the alert logger.warn({ withdrawal_id, out_biz_no, execute_seq, bill_check },
// 'payout_transfer_recovered'), every time it is sent and however often, once the job's transaction
// has committed; before the commit there is one line logger.info({ withdrawal_id, out_biz_no,
// execute_seq }, 'payout_transfer_recovery_enqueued'), which is not an alert. How often a withdrawal
// was sent again is read from pgboss.job, not from these lines: each committed send is a row of its
// own under the key above, EXECUTE's created at executed_at and this scan's STRANDED_AFTER_MS or
// more later. bill_check is '账单未核' in each of these alerts: until the reconciliation keeps
// every bill line, the absence of a recon_channel row does not count as checked (BR-WDR-13).
// Those of them (sent again or not: a switch closed, a job still there, on a bill) that have been
// without an attempt for ESCALATED_AFTER_MS since EXECUTE are in one more alert a scan,
// logger.warn({ count, withdrawal_ids, bill_check }, 'payout_transfer_recovery_overdue'): a person
// looks into them. One the scan selected as that old but could not judge under its row lock is in the
// same alert under unconfirmed_count / unconfirmed_withdrawal_ids (there only when there is one); one
// found with an attempt or in another state under the lock is not in it.
// Nothing on the withdrawal changes, needs_manual included (W10 judges by the first transfer
// attempt): the job goes through ① ② ③ (worker review, release) as after EXECUTE. It is not a retry
// of a transfer: ④ commits the attempt before ⑤ calls the channel, so in a database that lost no
// write a withdrawal without an attempt was never sent, and one with an attempt only gets the query
// above. A database restored from a backup is aligned with the bills before this process starts.
// A withdrawal whose out_biz_no is already on a channel bill (any recon_channel row of it, whatever
// its status) is not re-sent even without an attempt on record. It only gets the alert
// logger.warn({ withdrawal_id, out_biz_no, bill_check }, 'payout_transfer_recovery_billed'), one a
// scan, also while a job of it is still there or a switch is closed.
// The two switches are read as the review and the release read them (transfer-gates.ts readSwitch,
// straight from PG), under the row lock and right before the job is sent; a key without a row has
// its registered default there and here, one with a malformed value counts as closed here
// (logger.warn({ app_id, config_key }, 'payout_transfer_recovery_switch_unrecognized')). Closed:
// no job, no W9, nothing written, one line logger.info({ withdrawal_id, out_biz_no },
// 'payout_transfer_recovery_switched_off').
// Everything is judged again under the withdrawal's row lock, which the payout jobs, the review and
// every state change hold: a held row is waited for, then read as its holder left it.
// Withdrawals in other states, with needs_manual = true, or without a transfer attempt but executed
// more recently or still queued are not touched. Returns { scanned (the withdrawals examined, of
// both kinds), enqueued (both kinds), manual }. The process start and the hourly call are wired by
// B2-06f. payout.enabled / payout.queue_paused do not matter to the queries and needs_manual above
// (BR-WDR-17), only to the `transfer` job sent again.
// One withdrawal's failure does not stop the others: it is one warn line (withdrawal_id and the
// error's name), and the first failure is rethrown after all of them, so the round still fails. The
// two kinds are listed apart in the same way: a list that cannot be read is one warn line
// (logger.warn({ part, error_name }, 'payout_recovery_read_failed')) and the other kind goes on.
import type { DB } from '@couli/db';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { JobQueue } from '../../platform/index.ts';
import { readPayoutChannelConfig } from './judgement.ts';
import { manualDue, nextQueryDueMs, nextQueryPoint, type QuerySchedule } from './query-schedule.ts';
import { instant } from './payout-landing.ts';
import { readSwitch, SWITCH_DEFAULTS } from './transfer-gates.ts';
import type { PayoutConfigPort } from './withdraw-rules.ts';
import { createPayoutAttemptsStore } from '../infra/payout-attempts-store.ts';
import {
  PAYOUT_QUERY_JOB,
  PAYOUT_QUEUE,
  PAYOUT_REVIEW_QUEUE,
  PAYOUT_TRANSFER_JOB,
  type QueryJobPayload,
  type TransferJobPayload,
} from '../jobs/transfer-job.ts';
import { markNeedsManual } from './query-manual.ts';

/**
 * How long after EXECUTE a withdrawal without a transfer attempt is left to its own jobs: the same
 * two hours the daily ledger check's heal gives a run and the queue's retries
 * (ledger/application/daily-check-schedule-heal.ts). One job's retries wait 310 s in all.
 */
const STRANDED_AFTER_MS = 2 * 3_600_000;

/**
 * A `transfer` job created at least this long after its execution is one this scan sent, not
 * EXECUTE's own (unsent-read.ts): EXECUTE's is created with executed_at, the scan's STRANDED_AFTER_MS
 * or more later. Half of it, because created_on is the database's time and executed_at the
 * application's: this leaves room for the two clocks to differ either way.
 */
export const RESENT_MIN_GAP_MS = STRANDED_AFTER_MS / 2;

/**
 * From this long after EXECUTE on, a withdrawal without an attempt is in the round's one alert and
 * in the worker's gauge (unsent-read.ts).
 */
export const ESCALATED_AFTER_MS = 24 * 3_600_000;

/** What the alerts say about the channel's bills (the file header). */
const BILL_CHECK = '账单未核';

export interface QueryRecoveryLogger {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface QueryRecoveryOptions {
  /** couli_payout handle: withdrawals.needs_manual. */
  readonly attemptsDb: Kysely<DB>;
  /** content's configuration reader (payout.query_schedule), direct PG. */
  readonly config: PayoutConfigPort;
  readonly queue: JobQueue;
  readonly logger: QueryRecoveryLogger;
}

export interface QueryRecoveryResult {
  readonly scanned: number;
  readonly enqueued: number;
  readonly manual: number;
}

export interface QueryRecovery {
  /** `handle`: the business handle the withdrawals are read and the jobs are enqueued with. */
  scan(handle: Kysely<DB>, now: Date): Promise<QueryRecoveryResult>;
}

interface PayingRow {
  readonly id: string;
  readonly app_id: string;
  readonly execute_seq: number;
  readonly row_version: number;
  readonly out_biz_no: string;
  readonly first_transfer_at: Date;
}

interface StrandedRow {
  readonly id: string;
  readonly app_id: string;
  readonly executed_at: Date | null;
}

/** EXECUTE was ESCALATED_AFTER_MS ago or earlier. */
function escalated(executedAt: Date | null, now: Date): boolean {
  return executedAt !== null && now.getTime() - executedAt.getTime() >= ESCALATED_AFTER_MS;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * A queued (also delayed), waiting for a retry or active job of this execution: `transfer`
 * (EXECUTE's, or this scan's), `review`, or the `release` the review sends back.
 */
async function hasLiveJob(trx: Transaction<DB>, id: string, executeSeq: number): Promise<boolean> {
  const key = `${id}:${executeSeq}`;
  const { rows } = await sql`
    SELECT 1 FROM pgboss.job
    WHERE name IN (${PAYOUT_QUEUE}, ${PAYOUT_REVIEW_QUEUE})
      AND singleton_key IN (${key}, ${`${key}:review`}, ${`${key}:release`})
      AND state IN ('created', 'retry', 'active')
    LIMIT 1`.execute(trx);
  return rows.length > 0;
}

/** The withdrawal's out_biz_no is on a channel bill, in any status (couli_payout has SELECT). */
async function onChannelBill(
  trx: Transaction<DB>,
  row: { readonly app_id: string; readonly out_biz_no: string },
): Promise<boolean> {
  const found = await trx
    .withSchema('app')
    .selectFrom('recon_channel')
    .select('id')
    .where('app_id', '=', row.app_id)
    .where('out_biz_no', '=', row.out_biz_no)
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * PAYING, not needs_manual, executed at or before `cutoff`, without a transfer attempt: the one
 * condition of the scan and of countUnsentByApp; each selects what it needs.
 */
function unsentWithdrawals(db: Kysely<DB>, cutoff: Date) {
  return db
    .withSchema('app')
    .selectFrom('withdrawals as w')
    .where('w.status', '=', 'PAYING')
    .where('w.needs_manual', '=', false)
    .where('w.executed_at', '<=', cutoff)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('payout_attempts as a')
            .select('a.id')
            .whereRef('a.app_id', '=', 'w.app_id')
            .whereRef('a.withdrawal_id', '=', 'w.id')
            .where('a.kind', '=', 'transfer'),
        ),
      ),
    );
}

/** How many of them each app has, for the worker's gauge (unsent-read.ts); an app without any has no row. */
export async function countUnsentByApp(
  db: Kysely<DB>,
  cutoff: Date,
): Promise<readonly { readonly app_id: string; readonly unsent: string }[]> {
  return unsentWithdrawals(db, cutoff)
    .select((eb) => ['w.app_id', eb.fn.countAll<string>().as('unsent')])
    .groupBy('w.app_id')
    .execute();
}

export function createQueryRecovery(options: QueryRecoveryOptions): QueryRecovery {
  const { attemptsDb, config, queue, logger } = options;
  const attempts = createPayoutAttemptsStore();
  const configLogger = {
    warn: (fields: Record<string, unknown>, message?: string) => logger.warn(fields, message ?? ''),
  } as unknown as Pick<Logger, 'warn'>;

  /** PAYING, not needs_manual, with a transfer attempt; T = the earliest transfer attempt's `at`. */
  async function candidates(app: Kysely<DB>): Promise<PayingRow[]> {
    const rows = await app
      .selectFrom('withdrawals as w')
      .innerJoin(
        (eb) =>
          eb
            .selectFrom('payout_attempts as a')
            .select(['a.app_id', 'a.withdrawal_id'])
            .select((inner) => inner.fn.min('a.at').as('first_transfer_at'))
            .where('a.kind', '=', 'transfer')
            .groupBy(['a.app_id', 'a.withdrawal_id'])
            .as('t'),
        (join) => join.onRef('t.app_id', '=', 'w.app_id').onRef('t.withdrawal_id', '=', 'w.id'),
      )
      .select([
        'w.id',
        'w.app_id',
        'w.execute_seq',
        'w.row_version',
        'w.out_biz_no',
        't.first_transfer_at',
      ])
      .where('w.status', '=', 'PAYING')
      .where('w.needs_manual', '=', false)
      .orderBy('w.app_id')
      .orderBy('w.id')
      .execute();
    return rows as PayingRow[];
  }

  /** The withdrawals to send again, before each is judged under its row lock. */
  async function stranded(handle: Kysely<DB>, cutoff: Date): Promise<StrandedRow[]> {
    return unsentWithdrawals(handle, cutoff)
      .select(['w.id', 'w.app_id', 'w.executed_at'])
      .orderBy('w.app_id')
      .orderBy('w.id')
      .execute();
  }

  /** readSwitch's warning of a malformed value, named for what this scan does with it. */
  const switchLogger: QueryRecoveryLogger = {
    info: (fields, message) => logger.info(fields, message),
    warn: (fields) => logger.warn(fields, 'payout_transfer_recovery_switch_unrecognized'),
  };

  /** One switch: its registered default without a row, `closed` with a malformed value. */
  async function switchValue(
    trx: Transaction<DB>,
    appId: string,
    key: string,
    absent: boolean,
    closed: boolean,
  ): Promise<boolean> {
    if ((await config.configValue(appId, key, trx)) === null) return absent;
    return readSwitch(config, switchLogger, trx, appId, key, closed);
  }

  /** payout.enabled on and payout.queue_paused off. */
  async function switchesOpen(trx: Transaction<DB>, appId: string): Promise<boolean> {
    const { enabled, queuePaused } = SWITCH_DEFAULTS;
    return (
      (await switchValue(trx, appId, 'payout.enabled', enabled, false)) &&
      !(await switchValue(trx, appId, 'payout.queue_paused', queuePaused, true))
    );
  }

  /**
   * EXECUTE's `transfer` job again for one stranded withdrawal, on one transaction: the row lock
   * first, then each condition read anew under it. True when a job was enqueued and committed; only
   * then the alert. `judged` gets the id once state and attempts were read under the lock: whether it
   * has been without an attempt for ESCALATED_AFTER_MS.
   */
  async function resend(
    handle: Kysely<DB>,
    found: StrandedRow,
    cutoff: Date,
    now: Date,
    judged: Map<string, boolean>,
  ): Promise<boolean> {
    let queued: { id: string; out_biz_no: string; execute_seq: number } | null = null;
    const once = async (trx: Transaction<DB>) => {
      const row = await trx
        .withSchema('app')
        .selectFrom('withdrawals')
        .select(['id', 'app_id', 'execute_seq', 'out_biz_no', 'executed_at'])
        .where('app_id', '=', found.app_id)
        .where('id', '=', found.id)
        .where('status', '=', 'PAYING')
        .where('needs_manual', '=', false)
        .where('executed_at', '<=', cutoff)
        .forNoKeyUpdate()
        .executeTakeFirst();
      const unsent =
        row !== undefined &&
        !(await attempts.hasTransfer(trx, { appId: row.app_id, withdrawalId: row.id }));
      judged.set(found.id, unsent && escalated(row.executed_at, now));
      if (!unsent) return null;
      // Before the jobs and the switches: a person looks into a billed one whatever they say.
      if (await onChannelBill(trx, row)) {
        logger.warn(
          { withdrawal_id: row.id, out_biz_no: row.out_biz_no, bill_check: BILL_CHECK },
          'payout_transfer_recovery_billed',
        );
        return null;
      }
      if (await hasLiveJob(trx, row.id, row.execute_seq)) return null;
      if (!(await switchesOpen(trx, row.app_id))) {
        logger.info(
          { withdrawal_id: row.id, out_biz_no: row.out_biz_no },
          'payout_transfer_recovery_switched_off',
        );
        return null;
      }
      const payload: TransferJobPayload = {
        withdrawal_id: row.id,
        execute_seq: row.execute_seq,
        app_id: row.app_id,
      };
      const id = await queue.send(
        PAYOUT_QUEUE,
        PAYOUT_TRANSFER_JOB,
        { ...payload },
        { trx, singletonKey: `${row.id}:${row.execute_seq}` },
      );
      if (id === null) return null;
      queued = row;
      // Before the commit, so a process that ends between the commit and the alert leaves a line.
      logger.info(
        { withdrawal_id: row.id, out_biz_no: row.out_biz_no, execute_seq: row.execute_seq },
        'payout_transfer_recovery_enqueued',
      );
      return queued;
    };
    const sent = await handle
      .transaction()
      .execute(once)
      .catch((error: unknown) => {
        // Enqueued, then the transaction failed: whether it was committed is not known here.
        if (queued !== null) {
          logger.warn(
            {
              withdrawal_id: queued.id,
              out_biz_no: queued.out_biz_no,
              execute_seq: queued.execute_seq,
              bill_check: BILL_CHECK,
            },
            'payout_transfer_recovery_unconfirmed',
          );
        }
        throw error;
      });
    if (sent === null) return false;
    logger.warn(
      {
        withdrawal_id: sent.id,
        out_biz_no: sent.out_biz_no,
        execute_seq: sent.execute_seq,
        bill_check: BILL_CHECK,
      },
      'payout_transfer_recovered',
    );
    return true;
  }

  return {
    async scan(handle, now) {
      const app = handle.withSchema('app');
      const schedules = new Map<string, QuerySchedule>();
      let enqueued = 0;
      let manual = 0;
      const failures: unknown[] = [];
      /** The withdrawals of one kind; a failure is logged and kept, and the other kind goes on. */
      const list = async <T>(
        part: 'query' | 'transfer',
        read: () => Promise<T[]>,
      ): Promise<T[]> => {
        try {
          return await read();
        } catch (error: unknown) {
          failures.push(error);
          logger.warn({ part, error_name: errorName(error) }, 'payout_recovery_read_failed');
          return [];
        }
      };
      /** One withdrawal's step; its failure is logged and kept, and the next one goes on. */
      const each = async (withdrawalId: string, step: () => Promise<void>): Promise<void> => {
        try {
          await step();
        } catch (error: unknown) {
          failures.push(error);
          logger.warn(
            { withdrawal_id: withdrawalId, error_name: errorName(error) },
            'payout_recovery_withdrawal_failed',
          );
        }
      };
      const recoverQuery = async (row: PayingRow): Promise<void> => {
        let schedule = schedules.get(row.app_id);
        if (schedule === undefined) {
          schedule = (await readPayoutChannelConfig(row.app_id, handle, config, configLogger))
            .querySchedule;
          schedules.set(row.app_id, schedule);
        }
        const t = row.first_transfer_at;
        const point = nextQueryPoint(schedule, t, now);
        if (manualDue(schedule, t, now)) {
          const marked = await markNeedsManual(attemptsDb, row, point, now, logger);
          if (marked) manual += 1;
          return;
        }
        const dueMs = nextQueryDueMs(schedule, t, point);
        const delaySeconds = Math.max(0, Math.ceil((dueMs - now.getTime()) / 1000));
        const payload: QueryJobPayload = {
          withdrawal_id: row.id,
          execute_seq: row.execute_seq,
          app_id: row.app_id,
          point,
        };
        const id = await handle
          .transaction()
          .execute((trx) =>
            queue.send(
              PAYOUT_QUEUE,
              PAYOUT_QUERY_JOB,
              { ...payload },
              { trx, singletonKey: `${row.id}:${row.execute_seq}:query:${point}`, delaySeconds },
            ),
          );
        if (id !== null) {
          enqueued += 1;
          logger.info(
            {
              withdrawal_id: row.id,
              out_biz_no: row.out_biz_no,
              point,
              delay_seconds: delaySeconds,
            },
            'payout_query_recovered',
          );
        }
      };
      const rows = await list('query', () => candidates(app));
      for (const row of rows) await each(row.id, () => recoverQuery(row));
      const cutoff = instant(now, now.getTime() - STRANDED_AFTER_MS);
      const unsent = await list('transfer', () => stranded(handle, cutoff));
      const judged = new Map<string, boolean>();
      for (const found of unsent) {
        await each(found.id, async () => {
          if (await resend(handle, found, cutoff, now, judged)) enqueued += 1;
        });
      }
      const overdue = unsent.filter(({ id }) => judged.get(id) === true).map(({ id }) => id);
      const unconfirmed = unsent
        .filter(({ id, executed_at }) => !judged.has(id) && escalated(executed_at, now))
        .map(({ id }) => id);
      if (overdue.length > 0 || unconfirmed.length > 0) {
        logger.warn(
          {
            count: overdue.length,
            withdrawal_ids: overdue,
            ...(unconfirmed.length > 0 && {
              unconfirmed_count: unconfirmed.length,
              unconfirmed_withdrawal_ids: unconfirmed,
            }),
            bill_check: BILL_CHECK,
          },
          'payout_transfer_recovery_overdue',
        );
      }
      if (failures.length > 0) throw failures[0];
      const result = { scanned: rows.length + unsent.length, enqueued, manual };
      logger.info(result, 'payout_query_recovery_scan');
      return result;
    },
  };
}
