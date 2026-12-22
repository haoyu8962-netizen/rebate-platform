// Refund rows the union adapter refused (a required field missing or not an amount), kept for a person
// (08 BR-CALC-26, BR-FUND-06: such a row goes to the pending table with an alert, never read as 0).
// The punish window's refused rows of our slots (a settle_month, order number or status the adapter
// cannot take; BR-FUND-02: a signal outside the mapping goes to the pending table with an alert) take
// the same path, with their own recorder (window 'punish.window', the prefix of their marks): never a
// punishment, never a clawback, never an amount.
// - rights.window: only a row of a sub-order this app holds (order_keys, app_id in the predicate). Another
//   company's order, another app's, or one not stored yet leaves nothing here (the adapter's warning
//   stays); the daily rescan brings the row back once the order is stored.
// - punish.window（BR-FUND-02 细则「违规行字段读不懂」）：本 App 还没入库的单同样留待处理，不丢弃；order_id 留空
//   （别的 App 的订单也不读进来，同 punish-pending.ts），订单入库后同一行再来时补上。别家推广位的行适配器不交来。
// - Nothing else is written: no order_rights, no clawback, no order column. A later good row of the
//   same refund goes through the rights writer as usual and leaves the record to the person.
//   BR-FUND-06 细则「维权行只有金额读不懂」分批实现：这里只做进待处理与告警；照状态写维权记录（①～④）另单做，
//   所以说明里也不写「已暂停入账」。
// - reason UNMAPPED_STATUS, with the cause in detail. No reason of the CHECK names a refused refund
//   row, and the ones closer in name are closed by the system: ORDER_ROW_INVALID by the next good order
//   row, AMOUNT_PARSE_FAILED (and the other snapshot reasons) by the snapshot retry, and
//   CLAWBACK_NO_COMMISSION by a later clawback. UNMAPPED_STATUS is closed by a person only, has an
//   alert rule on its open records, and already takes the punish window's unreadable status.
// - One open record per sub-order (order_sync_pending_open_key); another bad row, or a record another
//   source left open, gets this row's mark appended to its detail (infra/punish-pending-store.ts).
//   The mark holds the row's content hash: once a person closed a record holding it, the same content
//   opens no new one (the window and the 60-day rescan deliver it again and again); changed content does.
// - A punishment row's status is kept (BR-FUND-02: the pending record holds the raw code), cut to
//   PUNISH_MARK_VALUE_MAX characters: in raw_status of a new record or of an open one that has none, and in
//   the mark, so that a row joining an open record with another code leaves its own too.
// - A failed write is thrown: the window's cursor does not move and the queue retries it.
// - A sub-order number the database cannot store (NUL) or that cannot be an order key is not looked
//   up and takes no lock: not_ours (the adapter already reads a NUL number as unreadable). Of
//   punish.window's rows one that cannot be an order key is kept all the same, without lock or order.
// - Once the open record's detail is full (PUNISH_DETAIL_MAX) the mark is not appended: 'full', which
//   the window counts and warns apart from 'pending'.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { RegisteredPlatform } from '../../union/index.ts';
import { lockOrderKey } from '../infra/order-lock.ts';
import {
  cutStatus,
  hasClosedMark,
  markValue,
  readOwnOrderId,
  upsertMarkedPending,
} from '../infra/punish-pending-store.ts';
import { isOrderKeyable } from './row-quarantine.ts';

/** One refused refund or punishment row whose sub-order number can be read. */
export interface RightsRowSignal {
  readonly app_id: string;
  readonly platform: RegisteredPlatform;
  readonly sub_order_id: string;
  readonly raw_payload_id: string | null;
  /** RejectedRefundRow.detail: reason and field name, never a value of the row. */
  readonly detail: string;
  readonly row_hash: string;
  /** RejectedPunishRow.raw_status: the status as delivered; absent when the row has none. */
  readonly raw_status?: string;
  readonly detected_at: Date;
}

/**
 * pending: on an open record; full: the open record's detail was full, the mark not added;
 * handled: a person closed this content before; not_ours: not written (punish.window: only a number
 * the database cannot store).
 */
export type RightsRowOutcome = 'pending' | 'full' | 'handled' | 'not_ours';

/** The job whose refused rows a recorder keeps: the first word of their marks. */
export type RightsRowWindow = 'rights.window' | 'punish.window';

export interface RightsRowPendingPort {
  record(signal: RightsRowSignal): Promise<RightsRowOutcome>;
}

/**
 * The production port over app.order_sync_pending: one transaction per row, sub-order lock first.
 * `window` (default 'rights.window') starts every mark this recorder writes.
 */
export function createRightsRowPendingRecorder(deps: {
  readonly db: Kysely<DB>;
  readonly window?: RightsRowWindow;
}): RightsRowPendingPort {
  const prefix: RightsRowWindow = deps.window ?? 'rights.window';
  /** 没有本 App 订单的行也留待处理：只有违规窗。 */
  const keepsUnstored = prefix === 'punish.window';
  return {
    async record(signal) {
      const { app_id, platform, sub_order_id } = signal;
      if (sub_order_id.includes('\u0000')) return 'not_ours';
      const keyable = isOrderKeyable(platform, sub_order_id);
      if (!keyable && !keepsUnstored) return 'not_ours';
      return deps.db.transaction().execute(async (trx) => {
        let orderId: string | null = null;
        if (keyable) {
          await lockOrderKey(trx, platform, sub_order_id);
          orderId = await readOwnOrderId(trx, app_id, platform, sub_order_id);
        }
        if (orderId === null && !keepsUnstored) return 'not_ours';
        const rawStatus = signal.raw_status ?? null;
        const status = rawStatus === null ? '' : ` punish_status=${markValue(rawStatus)}`;
        const key = {
          app_id,
          platform,
          sub_order_id,
          reason: 'UNMAPPED_STATUS' as const,
          mark: `${prefix} ${signal.detail}${status} row=${signal.row_hash}`,
        };
        if (await hasClosedMark(trx, key)) return 'handled';
        const marked = await upsertMarkedPending(trx, {
          ...key,
          order_id: orderId,
          raw_status: rawStatus === null ? null : cutStatus(rawStatus),
          fill_raw_status: true,
          raw_payload_id: signal.raw_payload_id === null ? null : BigInt(signal.raw_payload_id),
          detected_at: signal.detected_at,
        });
        return marked ? 'pending' : 'full';
      });
    },
  };
}
