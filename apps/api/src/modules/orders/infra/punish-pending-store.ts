// B1-04zzab: the order_sync_pending write of the punish window's pending recorder
// (application/punish-pending.ts) and of the rights and punish windows' refused rows
// (application/rights-row-pending.ts), which share one open record per key. Not the order sync's
// writePending / upsertPending (pipeline-store.ts): their 「同键冲突只刷新 detected_at、不改 raw_status / detail」 and their repeat
// judgement stay as they are for their callers. Every function here runs in the recorder's
// transaction, after the sub-order's advisory lock (infra/order-lock.ts).
import type { DB } from '@couli/db';
import { sql, type Transaction } from 'kysely';
import type { PendingReason } from './pipeline-store.ts';

type Trx = Transaction<DB>;

/**
 * Our order of (app, platform, sub_order_id), or null: order_keys read with the app in the
 * predicate, so another app's order_id / attr_at is never read into this app's write (the lock
 * stays on the global sub-order key, taken by the caller).
 */
export async function readOwnOrderId(
  trx: Trx,
  appId: string,
  platform: string,
  subOrderId: string,
): Promise<string | null> {
  const row = await trx
    .withSchema('app')
    .selectFrom('order_keys')
    .select('order_id')
    .where('platform', '=', platform)
    .where('sub_order_id', '=', subOrderId)
    .where('app_id', '=', appId)
    .executeTakeFirst();
  return row?.order_id ?? null;
}

/** At most this many characters of a delivered punish_status go into a detail mark. */
export const PUNISH_MARK_VALUE_MAX = 64;
/** Marks are not appended once the open record's detail is this long (no unbounded growth). */
export const PUNISH_DETAIL_MAX = 2000;
/** Between marks (and after a detail another writer left) in one open record's detail. */
export const PUNISH_MARK_SEPARATOR = '; ';
const MARK_PREFIX = 'punish.window punish_status=';

/**
 * The detail mark of one punish signal: `punish.window punish_status=<value>`, the value cut to
 * PUNISH_MARK_VALUE_MAX code points and escaped so that it never holds the separator (every UTF-16
 * unit outside [0-9A-Za-z_.-] as %uXXXX; lossless, never throws on a lone surrogate).
 */
export function punishMark(rawStatus: string): string {
  return `${MARK_PREFIX}${markValue(rawStatus)}`;
}

/** At most PUNISH_MARK_VALUE_MAX code points of a delivered status. */
export function cutStatus(rawStatus: string): string {
  return Array.from(rawStatus).slice(0, PUNISH_MARK_VALUE_MAX).join('');
}

/** A delivered status as a mark holds it: cut, then escaped (punishMark). */
export function markValue(rawStatus: string): string {
  const cut = cutStatus(rawStatus);
  let escaped = '';
  for (let i = 0; i < cut.length; i += 1) {
    const ch = cut.charAt(i);
    escaped += /[0-9A-Za-z_.-]/.test(ch)
      ? ch
      : `%u${cut.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return escaped;
}

export interface PunishPendingInput {
  readonly app_id: string;
  readonly platform: string;
  readonly sub_order_id: string;
  /** readOwnOrderId's result. */
  readonly order_id: string | null;
  readonly reason: Extract<PendingReason, 'UNFREEZE_SIGNAL' | 'UNMAPPED_STATUS'>;
  /** punish_status as delivered. */
  readonly raw_status: string;
  readonly detected_at: Date;
}

/** One signal of a window for an open record, its detail given as a mark without the separator. */
export interface MarkedPendingInput extends Omit<PunishPendingInput, 'raw_status'> {
  readonly raw_status: string | null;
  readonly raw_payload_id: bigint | null;
  readonly mark: string;
  /** An open record without a raw_status takes this one (a refused row may have left it without). */
  readonly fill_raw_status?: boolean;
}

/** A punish signal: raw_status as delivered, its mark punishMark(raw_status), no archive row. */
export async function upsertPunishPending(trx: Trx, input: PunishPendingInput): Promise<void> {
  await upsertMarkedPending(trx, {
    ...input,
    raw_payload_id: null,
    mark: punishMark(input.raw_status),
  });
}

/**
 * Whether a person already closed a record of this key that holds `mark` (as one of its parts).
 * Read under the sub-order lock, which every writer of these marks takes.
 */
export async function hasClosedMark(
  trx: Trx,
  input: Pick<MarkedPendingInput, 'app_id' | 'platform' | 'sub_order_id' | 'reason' | 'mark'>,
): Promise<boolean> {
  const row = await trx
    .withSchema('app')
    .selectFrom('order_sync_pending')
    .select('id')
    .where('app_id', '=', input.app_id)
    .where('platform', '=', input.platform)
    .where('sub_order_id', '=', input.sub_order_id)
    .where('reason', '=', input.reason)
    .where('status', '<>', 'open')
    .where(
      sql<boolean>`${input.mark} = any(string_to_array(order_sync_pending.detail, ${PUNISH_MARK_SEPARATOR}))`,
    )
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * One INSERT … ON CONFLICT on order_sync_pending_open_key (no read before it). A new open record:
 * raw_status and raw_payload_id as given, detail = the mark, created_at = detected_at (the Clock).
 * The open record of the key already there (left by these windows, or by the order sync's own
 * UNMAPPED_STATUS) — in the one statement:
 * - raw_status, raw_payload_id, created_at, status: as they are (with fill_raw_status, a null
 *   raw_status takes this one's);
 * - order_id: kept when set, else ours (null stays null);
 * - detected_at: the later of the stored one and this one (a slower window does not move it back);
 * - detail: this signal's mark appended (separator PUNISH_MARK_SEPARATOR) unless the detail already
 *   holds that mark as one of its parts (a repeat adds nothing), or is PUNISH_DETAIL_MAX long; a
 *   null detail becomes the mark.
 * Returns whether the open record now holds the mark (false: the detail was full, nothing added).
 */
export async function upsertMarkedPending(trx: Trx, input: MarkedPendingInput): Promise<boolean> {
  const row = await trx
    .withSchema('app')
    .insertInto('order_sync_pending')
    .values({
      app_id: input.app_id,
      platform: input.platform,
      sub_order_id: input.sub_order_id,
      order_id: input.order_id,
      reason: input.reason,
      raw_status: input.raw_status,
      raw_payload_id: input.raw_payload_id,
      detail: input.mark,
      detected_at: input.detected_at,
      status: 'open',
      created_at: input.detected_at,
    })
    .onConflict((oc) =>
      oc
        .columns(['app_id', 'platform', 'sub_order_id', 'reason'])
        .where('status', '=', sql.lit('open'))
        .doUpdateSet({
          detected_at: sql<Date>`greatest(order_sync_pending.detected_at, excluded.detected_at)`,
          ...(input.fill_raw_status === true
            ? {
                raw_status: sql<
                  string | null
                >`coalesce(order_sync_pending.raw_status, excluded.raw_status)`,
              }
            : {}),
          order_id: sql<string | null>`coalesce(order_sync_pending.order_id, excluded.order_id)`,
          detail: sql<string>`case
            when order_sync_pending.detail is null then excluded.detail
            when excluded.detail = any(string_to_array(order_sync_pending.detail, ${PUNISH_MARK_SEPARATOR})) then order_sync_pending.detail
            when length(order_sync_pending.detail) >= ${PUNISH_DETAIL_MAX} then order_sync_pending.detail
            else order_sync_pending.detail || ${PUNISH_MARK_SEPARATOR} || excluded.detail
          end`,
        }),
    )
    .returning('detail')
    .executeTakeFirst();
  // ON CONFLICT … DO UPDATE returns the row in either case; nothing back is not taken as full.
  if (row === undefined) return true;
  return (row.detail ?? '').split(PUNISH_MARK_SEPARATOR).includes(input.mark);
}
