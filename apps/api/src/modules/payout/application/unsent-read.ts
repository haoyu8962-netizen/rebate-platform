// B2-09zr: payout's two read-only ports behind the worker's gauges of withdrawals that were never sent
// (BR-WDR-13, BR-WDR-24; D10-4623, D10-4625).
// - readPayoutUnsentOver24h: per app, the withdrawals the recovery scan's overdue alert is about
//   (query-recovery.ts: the same condition and the same ESCALATED_AFTER_MS, boundary included).
// - readPayoutTransferResent: every `transfer` job still in pgboss.job that the scan sent again. One
//   row is one send: a retry keeps its row, the copy of an exhausted job is in payout.dead. There is
//   no time window here: how long a send alerts is in couli-fund.yaml only. pg-boss deletes the rows
//   some days after they end, so this is not a history.
//
// A job is EXECUTE's own when it was created less than RESENT_MIN_GAP_MS after the execution of its
// singleton key `<withdrawal_id>:<seq>`, otherwise it was sent again. The execution's time is the
// `at` of the withdrawal's seq-th 'paying' batch item by (at, id); without that item, executed_at
// when seq is still the current execute_seq (W9 clears executed_at and keeps execute_seq). Both the
// withdrawal and its items must be of the app_id in the job's payload. With neither time (no such
// withdrawal in that app, a key of another form, a seq ahead, missing history) the job counts as sent
// again: an alert too many rather than one missing. The withdrawal's present status is not looked at.
//
// Reads on the handle they are given; "now" is the injected Clock only. No cache here and no
// transaction of their own. A failed read rejects with its own error, it is never turned into 0 or
// into an empty answer (the scrape fails visibly).
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import { PAYOUT_QUEUE, PAYOUT_TRANSFER_JOB } from '../jobs/transfer-job.ts';
import { instant } from './payout-landing.ts';
import { countUnsentByApp, ESCALATED_AFTER_MS, RESENT_MIN_GAP_MS } from './query-recovery.ts';

export interface PayoutUnsentOver24h {
  /** app_id → withdrawals; an app without any has no key. */
  readonly over24h: Readonly<Record<string, number>>;
}

export interface PayoutTransferResent {
  /** pg-boss job id → payload app and Unix seconds of creation. */
  readonly jobs: Readonly<
    Record<string, { readonly appId: string; readonly createdAtSeconds: number }>
  >;
}

/** `<withdrawal_id>:<seq>` as EXECUTE and the scan write it; nine digits always fit an integer. */
const TRANSFER_KEY =
  '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]{0,8}$';

export async function readPayoutUnsentOver24h(
  db: Kysely<DB>,
  clock: Clock,
): Promise<PayoutUnsentOver24h> {
  const now = clock.now();
  const rows = await countUnsentByApp(db, instant(now, now.getTime() - ESCALATED_AFTER_MS));
  return { over24h: Object.fromEntries(rows.map((row) => [row.app_id, Number(row.unsent)])) };
}

/** `clock` is not needed: a job is judged by its own two times, whenever it is read. */
export async function readPayoutTransferResent(
  db: Kysely<DB>,
  clock: Clock,
): Promise<PayoutTransferResent> {
  void clock;
  // The casts are inside CASE, so a key of another form is null here and never a failed cast. The
  // gap is compared in PostgreSQL and the seconds come as text: created_on has microseconds.
  const { rows } = await sql<{ id: string; app_id: string | null; created_seconds: string }>`
    WITH sent AS MATERIALIZED (
      SELECT j.id, j.created_on, j.data->'payload'->>'app_id' AS app_id,
        CASE WHEN j.singleton_key ~ ${TRANSFER_KEY}
          THEN split_part(j.singleton_key, ':', 1)::uuid END AS withdrawal_id,
        CASE WHEN j.singleton_key ~ ${TRANSFER_KEY}
          THEN split_part(j.singleton_key, ':', 2)::integer END AS seq
      FROM pgboss.job j
      WHERE j.name = ${PAYOUT_QUEUE} AND j.data->>'name' = ${PAYOUT_TRANSFER_JOB}
    ), judged AS (
      SELECT s.id, s.app_id, s.created_on,
        COALESCE(item.at, CASE WHEN w.execute_seq = s.seq THEN w.executed_at END) AS executed_at
      FROM sent s
      LEFT JOIN app.withdrawals w ON w.id = s.withdrawal_id AND w.app_id = s.app_id
      LEFT JOIN LATERAL (
        SELECT p.at FROM (
          SELECT i.at, row_number() OVER (ORDER BY i.at, i.id) AS n
          FROM app.payout_batch_items i
          WHERE i.withdrawal_id = s.withdrawal_id AND i.app_id = s.app_id
            AND i.result = 'paying'
        ) p
        WHERE p.n = s.seq
      ) item ON true
    )
    SELECT id::text AS id, app_id, extract(epoch FROM created_on)::text AS created_seconds
    FROM judged
    WHERE executed_at IS NULL
      OR created_on - executed_at
        >= ${RESENT_MIN_GAP_MS}::double precision * interval '1 millisecond'
  `.execute(db);
  return {
    jobs: Object.fromEntries(
      rows.map((row) => {
        if (row.app_id === null || row.app_id === '') {
          throw new Error(`payout transfer job ${row.id} has no app_id in its payload`);
        }
        return [row.id, { appId: row.app_id, createdAtSeconds: Number(row.created_seconds) }];
      }),
    ),
  };
}
