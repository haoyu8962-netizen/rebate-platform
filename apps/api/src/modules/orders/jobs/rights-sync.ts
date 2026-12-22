// B1-04zza: the 'rights.window' / 'punish.window' jobs on the order-sync queue (application/
// rights-sync.ts has the scheduler and the writer).
// - Payload checks as jobs/order-sync.ts (OrderSyncPayloadError); the window account must be the
//   queryable one and site auth available, else the job ends without fetching or moving a cursor.
// - rights.window: every page of listRefunds (timeBasis update, purpose order_sync), each refund
//   through the writer as type RIGHTS, platform_rights_no = refund_id, deduction = refund_fen,
//   occurred_at = refund_created_at (absent: the Clock). rights_status PROCESSING / SUCCEEDED /
//   FAILED as is, CLOSED_NO_CHARGE → FAILED (counted), null → nothing written (counted). The
//   stream's cursor moves once, after every page.
//   A row the adapter refused (RefundPage.rejected; BR-CALC-26) goes to deps.rejectedRows when its
//   order number can be read: an open pending record on an order of ours, nothing otherwise. Such a row
//   is not given to the writer, whatever its status (BR-FUND-06 细则「维权行只有金额读不懂」①～④ 的维权记录
//   另单做). A failed record is thrown before the cursor moves. A mark not added because the record's
//   detail is full is counted apart (rejected_full, not in rejected_pending) and warned.
// - punish.window: every page of listPunishments; no cursor. By punish_status (B1-04zzab: 08
//   BR-FUND-22 决-06 实测前 A, BR-FUND-02; 规划/12 §1.3 处罚表; D10-2335 (c3), D10-2412):
//   · '0' (frozen) → the writer as type PUNISH, status SUCCEEDED, platform_rights_no =
//     punishment_id, occurred_at = the Clock, violation_type passed on as is in the writer's extras
//     (B2-04zze, for settlement's reason_sub). Field absent (null) → the same, counted apart
//     (missing_punish_status) for the field check of 规划/09 V-48.
//   · '1' (unfrozen) → never the writer (no order_rights row, no R6 / R8, no ledger entry; an earlier
//     PUNISH clawback stays): an UNFREEZE_SIGNAL pending record (deps.pending), counted
//     (unfreeze_signal) and one warn per window. Any other value → the same with UNMAPPED_STATUS
//     (raw_status as delivered), counted (unmapped_punish_status), its own warn. No order column is
//     touched on either path. Without deps.pending such rows are still not given to the writer
//     (logged and counted only). A failed pending write is thrown: the window stops there, the
//     queue retries it (the open record of a key is one, order_sync_pending_open_key).
//   · A row of our slots the adapter refused (PunishPage.rejected: settle_month, order number or status
//     it cannot take; BR-FUND-02) → deps.rejectedPunishRows as rights.window's refused rows (marks
//     'punish.window …'): an UNMAPPED_STATUS open record, whether or not the order is stored yet (unlike
//     rights.window's); never the writer, no amount. A failed record is thrown like a failed pending
//     write; without the port such a row fails the window (it is not dropped unseen).
// - not_found (an order of someone else's slot) is counted only; logs never carry order numbers.
import type { Clock, ReceivedJob } from '../../platform/index.ts';
import {
  isRegisteredPlatform,
  type PunishPage,
  type RegisteredPlatform,
  type RejectedPunishRow,
  type UnionRefund,
} from '../../union/index.ts';
import { parseInstantMs } from '../domain/sync-window.ts';
import type {
  PunishSyncWindow,
  RightsCursorStore,
  RightsSyncItem,
  RightsSyncRegistry,
  RightsSyncTarget,
  RightsSyncWindow,
  RightsSyncWriteResult,
  RightsSyncWriter,
} from '../application/rights-sync.ts';
import {
  punishStatusKind,
  type PunishPendingPort,
  type PunishPendingReason,
} from '../application/punish-pending.ts';
import type { RightsRowOutcome, RightsRowPendingPort } from '../application/rights-row-pending.ts';
import type { SyncAccessPort, SyncLogger } from '../application/sync-ports.ts';
import { OrderSyncPayloadError } from './order-sync.ts';

export interface RightsSyncHandlerDeps {
  /** occurred_at of punishments and of refunds without a creation time. */
  readonly clock: Clock;
  readonly access: SyncAccessPort;
  readonly cursors: Pick<RightsCursorStore, 'advance'>;
  readonly registry: RightsSyncRegistry;
  readonly writer: RightsSyncWriter;
  readonly logger?: SyncLogger;
  /**
   * B1-04zzab (BR-FUND-22 决-06 实测前 A, D10-2412): where punish.window puts a row reported unfrozen
   * (punish_status '1') or with a status other than '0' / '1', instead of the writer. Absent (an
   * assembly without it) → such a row is still never given to the writer; it is logged and counted only.
   */
  readonly pending?: PunishPendingPort;
  /** Where rights.window puts the refund rows the adapter refused. Absent: such a row fails the window. */
  readonly rejectedRows?: RightsRowPendingPort;
  /**
   * Where punish.window puts the punishment rows of our slots the adapter refused. Absent: such a
   * row fails the window.
   */
  readonly rejectedPunishRows?: RightsRowPendingPort;
}

interface WindowFields {
  readonly platform: RegisteredPlatform;
  readonly account: string;
  readonly window_start: string;
  readonly window_end: string;
  readonly attempt: number;
}

/** Counters only: logs never carry order numbers, refund ids or amounts. */
interface WindowCounts {
  pages: number;
  count: number;
  applied: number;
  duplicate: number;
  not_applicable: number;
  not_found: number;
  closed_no_charge: number;
  unknown_status: number;
}

function newCounts(): WindowCounts {
  return {
    pages: 0,
    count: 0,
    applied: 0,
    duplicate: 0,
    not_applicable: 0,
    not_found: 0,
    closed_no_charge: 0,
    unknown_status: 0,
  };
}

interface ParsedWindow {
  readonly app_id: string;
  readonly platform: RegisteredPlatform;
  readonly union_account_id: string;
  readonly query_kind: string;
  readonly scene: string;
  readonly window_start: string;
  readonly window_end: string;
}

/** The payload checks of jobs/order-sync.ts; `kind` and `scenes` are what this job accepts. */
function parseWindow(
  payload: ReceivedJob['payload'],
  kind: 'rights' | 'punish',
  scenes: readonly string[],
): ParsedWindow {
  const str = (key: string): string => {
    const v = payload[key];
    if (typeof v !== 'string' || v === '') throw new OrderSyncPayloadError(`invalid ${key}`);
    return v;
  };
  const platform = str('platform');
  if (!isRegisteredPlatform(platform)) throw new OrderSyncPayloadError('invalid platform');
  if (str('query_kind') !== kind) throw new OrderSyncPayloadError('invalid query_kind');
  const scene = str('scene');
  if (!scenes.includes(scene)) throw new OrderSyncPayloadError('invalid scene');
  const windowStart = str('window_start');
  const windowEnd = str('window_end');
  let start: number;
  let end: number;
  try {
    start = parseInstantMs(windowStart, 'window_start');
    end = parseInstantMs(windowEnd, 'window_end');
  } catch (error) {
    throw new OrderSyncPayloadError((error as Error).message);
  }
  if (end <= start) throw new OrderSyncPayloadError('empty window');
  return {
    app_id: str('app_id'),
    platform,
    union_account_id: str('union_account_id'),
    query_kind: kind,
    scene,
    window_start: windowStart,
    window_end: windowEnd,
  };
}

function parseRightsWindow(payload: ReceivedJob['payload']): RightsSyncWindow {
  const win = parseWindow(payload, 'rights', ['-', 'rescan']);
  return { ...win, query_kind: 'rights', scene: win.scene === 'rescan' ? 'rescan' : '-' };
}

function parsePunishWindow(payload: ReceivedJob['payload']): PunishSyncWindow {
  return { ...parseWindow(payload, 'punish', ['-']), query_kind: 'punish', scene: '-' };
}

function fieldsOf(win: ParsedWindow, job: ReceivedJob): WindowFields {
  return {
    platform: win.platform,
    account: win.union_account_id,
    window_start: win.window_start,
    window_end: win.window_end,
    attempt: job.attempt,
  };
}

/**
 * D10-36: only the account whose credentials the adapter holds may be fetched; BR-ID-24 ④: a job
 * queued before site auth lapsed is taken off without fetching. Retrying cannot change either.
 */
async function windowOpen(
  win: ParsedWindow,
  fields: WindowFields,
  deps: RightsSyncHandlerDeps,
  event: string,
): Promise<boolean> {
  if (deps.access.queryableAccount !== undefined) {
    const queryable = await deps.access.queryableAccount(win.platform);
    if (queryable !== win.union_account_id) {
      deps.logger?.error(
        {
          ...fields,
          reason: queryable === null ? 'no_queryable_account' : 'not_queryable_account',
        },
        `${event}_account_mismatch`,
      );
      return false;
    }
  }
  if (!(await deps.access.siteAuthAvailable(win))) {
    deps.logger?.info(fields, `${event}_paused_site_auth`);
    return false;
  }
  return true;
}

function tally(counts: WindowCounts, result: RightsSyncWriteResult): void {
  counts[result.kind] += 1;
}

function targetOf(win: ParsedWindow, orderId: string): RightsSyncTarget {
  return { app_id: win.app_id, platform: win.platform, sub_order_id: orderId };
}

/**
 * D10-645 ②: the union's normalized state as rights.record takes it. CLOSED_NO_CHARGE (ended
 * without charging us) is recorded as FAILED; anything else (missing, unknown) is null and never
 * taken as a success.
 */
function rightsStatusOf(
  refund: UnionRefund,
  counts: WindowCounts,
): RightsSyncItem['status'] | null {
  switch (refund.rights_status) {
    case 'PROCESSING':
    case 'SUCCEEDED':
    case 'FAILED':
      return refund.rights_status;
    case 'CLOSED_NO_CHARGE':
      counts.closed_no_charge += 1;
      return 'FAILED';
    default:
      counts.unknown_status += 1;
      return null;
  }
}

/** Every page of the window in order, the next page asked with the previous page's cursor. */
async function eachPage<P extends { readonly nextCursor: string | null }>(
  fetch: (cursor: string | undefined) => Promise<P>,
  onPage: (page: P) => Promise<void>,
): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const page = await fetch(cursor);
    await onPage(page);
    if (page.nextCursor === null) return;
    if (page.nextCursor === cursor) throw new Error('orders: rights page cursor did not move');
    cursor = page.nextCursor;
  }
}

function logDone(
  deps: RightsSyncHandlerDeps,
  fields: WindowFields,
  counts: WindowCounts,
  extra: Readonly<Record<string, unknown>>,
  event: string,
): void {
  deps.logger?.info({ ...fields, ...counts, ...extra }, `${event}_done`);
  if (counts.unknown_status > 0) {
    // Not taken as a success and not written: someone has to look at the unknown codes.
    deps.logger?.warn(
      { ...fields, unknown_status: counts.unknown_status },
      `${event}_unknown_status`,
    );
  }
}

/** Counters of the refused rows, in the window-end line only when there was one. */
type RejectedCounts = Record<RightsRowOutcome | 'unreadable', number>;

function newRejectedCounts(): RejectedCounts {
  return { pending: 0, full: 0, handled: 0, not_ours: 0, unreadable: 0 };
}

/**
 * Each refused row of a page to the pending port (`port`: rejectedRows or rejectedPunishRows); without
 * an order number it is only counted. No port and a refused row: `unwired` is thrown.
 */
async function recordRejected(
  win: ParsedWindow,
  rows: readonly RejectedPunishRow[],
  counts: RejectedCounts,
  port: RightsRowPendingPort | undefined,
  unwired: string,
  detectedAt: () => Date,
): Promise<void> {
  for (const row of rows) {
    if (port === undefined) throw new Error(unwired);
    if (row.order_id === null) {
      counts.unreadable += 1;
      continue;
    }
    const outcome = await port.record({
      ...targetOf(win, row.order_id),
      raw_payload_id: row.raw_payload_id,
      detail: row.detail,
      row_hash: row.row_hash,
      ...(row.raw_status === undefined ? {} : { raw_status: row.raw_status }),
      detected_at: detectedAt(),
    });
    counts[outcome] += 1;
  }
}

function rejectedFields(counts: RejectedCounts): Readonly<Record<string, number>> {
  const total = counts.pending + counts.full + counts.handled + counts.not_ours + counts.unreadable;
  if (total === 0) return {};
  return {
    rejected: total,
    rejected_pending: counts.pending,
    rejected_handled: counts.handled,
    rejected_not_ours: counts.not_ours,
    rejected_unreadable: counts.unreadable,
    ...(counts.full === 0 ? {} : { rejected_full: counts.full }),
  };
}

/**
 * A refused row of ours whose mark was not added (the open record's detail is full): the record is
 * open, but a person reading it does not see this row. One warn per window, counts only.
 */
function warnRejectedFull(
  deps: RightsSyncHandlerDeps,
  fields: WindowFields,
  counts: RejectedCounts,
  event: string,
): void {
  if (counts.full === 0) return;
  deps.logger?.warn({ ...fields, rejected_full: counts.full }, `${event}_rejected_detail_full`);
}

/** rights.window: every page of listRefunds, each refund to the writer; the cursor moves once. */
export async function handleRightsWindow(
  job: ReceivedJob,
  deps: RightsSyncHandlerDeps,
): Promise<void> {
  const win = parseRightsWindow(job.payload);
  const fields = fieldsOf(win, job);
  const event = 'order_rights_sync_window';
  if (!(await windowOpen(win, fields, deps, event))) return;
  const adapter = deps.registry.get(win.platform);
  // money r1 S2 ①: an adapter that declares no refund source as configured has none.
  const listRefunds = adapter.rightsSources?.refunds === false ? undefined : adapter.listRefunds;
  if (listRefunds === undefined) {
    deps.logger?.error(fields, `${event}_no_source`);
    return;
  }
  const ctx = {
    appId: win.app_id,
    requestId: `order-sync:${job.id}:${job.attempt}`,
    purpose: 'order_sync' as const,
    rowErrors: 'collect' as const,
  };
  const range = { from: win.window_start, to: win.window_end };
  const counts = newCounts();
  const rejected = newRejectedCounts();
  await eachPage(
    (cursor) =>
      listRefunds.call(
        adapter,
        range,
        ctx,
        cursor === undefined ? { timeBasis: 'update' } : { timeBasis: 'update', cursor },
      ),
    async (page) => {
      counts.pages += 1;
      for (const refund of page.items) {
        counts.count += 1;
        const status = rightsStatusOf(refund, counts);
        if (status === null) continue;
        const result = await deps.writer.write(
          targetOf(win, refund.order_id),
          {
            type: 'RIGHTS',
            status,
            amount_fen: null,
            deduction_commission_fen: refund.refund_fen,
            occurred_at: refund.refund_created_at ?? deps.clock.now(),
            platform_rights_no: refund.refund_id,
          },
          // B2-04zzs (BR-TEXT-05 ①): the adapter's earning_time, for settlement's order reason.
          { earning_at: refund.earning_at ?? null },
        );
        tally(counts, result);
      }
      await recordRejected(
        win,
        page.rejected ?? [],
        rejected,
        deps.rejectedRows,
        'order_rights_rejected_unwired',
        () => deps.clock.now(),
      );
    },
  );
  const advanced = await deps.cursors.advance(win);
  logDone(deps, fields, counts, { scene: win.scene, advanced, ...rejectedFields(rejected) }, event);
  warnRejectedFull(deps, fields, rejected, event);
}

/** The punish window's own counters (B1-04zzab), in its window-end line even when 0. */
interface PunishCounts {
  unfreeze_signal: number;
  unmapped_punish_status: number;
  missing_punish_status: number;
}

/**
 * A punish window that stopped part way (a page fetch, the writer or a pending write threw): which
 * kind of signal failed to be recorded (that one is not in the counts), if it was a pending write.
 */
interface WindowStop {
  readonly failed: PunishPendingReason | null;
}

/**
 * One warn per window and kind of signal, with the count only (no order number, no amount). The
 * counts are of the signals handled: recorded by deps.pending (or, without it, passed). On a window
 * that stopped part way (stop given) a kind warns when some of it was handled or its pending write
 * threw (money r2 S1: the first signal of a kind failing must still alert; a retry may see it
 * changed), with window_complete false and not_recorded 1 on the kind whose pending write threw
 * (0 otherwise); the error itself is the caller's to rethrow.
 */
function warnSignals(
  deps: RightsSyncHandlerDeps,
  fields: WindowFields,
  counts: PunishCounts,
  event: string,
  stop?: WindowStop,
): void {
  const recorded = deps.pending !== undefined;
  const failed = (kind: PunishPendingReason) => stop !== undefined && stop.failed === kind;
  const stopped = (kind: PunishPendingReason) =>
    stop === undefined ? {} : { window_complete: false, not_recorded: failed(kind) ? 1 : 0 };
  if (counts.unfreeze_signal > 0 || failed('UNFREEZE_SIGNAL')) {
    deps.logger?.warn(
      {
        ...fields,
        unfreeze_signal: counts.unfreeze_signal,
        recorded,
        ...stopped('UNFREEZE_SIGNAL'),
      },
      `${event}_unfreeze_signal`,
    );
  }
  if (counts.unmapped_punish_status > 0 || failed('UNMAPPED_STATUS')) {
    deps.logger?.warn(
      {
        ...fields,
        unmapped_punish_status: counts.unmapped_punish_status,
        recorded,
        ...stopped('UNMAPPED_STATUS'),
      },
      `${event}_unmapped_punish_status`,
    );
  }
}

/**
 * punish.window: every page of listPunishments; '0' and a missing punish_status as PUNISH /
 * SUCCEEDED, '1' and other values to the pending port only; no cursor.
 */
export async function handlePunishWindow(
  job: ReceivedJob,
  deps: RightsSyncHandlerDeps,
): Promise<void> {
  const win = parsePunishWindow(job.payload);
  const fields = fieldsOf(win, job);
  const event = 'order_punish_sync_window';
  if (!(await windowOpen(win, fields, deps, event))) return;
  const adapter = deps.registry.get(win.platform);
  const listPunishments =
    adapter.rightsSources?.punishments === false ? undefined : adapter.listPunishments;
  if (listPunishments === undefined) {
    deps.logger?.error(fields, `${event}_no_source`);
    return;
  }
  const ctx = {
    appId: win.app_id,
    requestId: `order-sync:${job.id}:${job.attempt}`,
    purpose: 'order_sync' as const,
    rowErrors: 'collect' as const,
  };
  const range = { from: win.window_start, to: win.window_end };
  // D10-645 ③: a punishment has no time of its own; it is recorded at the sync instant.
  const syncedAt = deps.clock.now();
  const counts = newCounts();
  const signals: PunishCounts = {
    unfreeze_signal: 0,
    unmapped_punish_status: 0,
    missing_punish_status: 0,
  };
  // B1-04zzab: set when a pending write throws, for the warns of a window that stopped part way.
  const stop: { failed: PunishPendingReason | null } = { failed: null };
  const rejected = newRejectedCounts();
  try {
    await eachPage(
      (cursor) => listPunishments.call(adapter, range, ctx, cursor === undefined ? {} : { cursor }),
      async (page: PunishPage) => {
        counts.pages += 1;
        for (const punishment of page.items) {
          counts.count += 1;
          const raw = punishment.punish_status ?? null;
          const kind = punishStatusKind(raw);
          if (raw !== null && kind !== 'punish') {
            // BR-FUND-22 决-06 实测前 A / BR-FUND-02: not a punishment; evidence only, never the writer.
            try {
              await deps.pending?.record({
                app_id: win.app_id,
                platform: win.platform,
                sub_order_id: punishment.order_id,
                reason: kind,
                raw_status: raw,
                detected_at: syncedAt,
              });
            } catch (error) {
              stop.failed = kind;
              throw error;
            }
            // Counted once handled (recorded, or passed without deps.pending), never before.
            if (kind === 'UNFREEZE_SIGNAL') signals.unfreeze_signal += 1;
            else signals.unmapped_punish_status += 1;
            continue;
          }
          if (raw === null) signals.missing_punish_status += 1;
          const result = await deps.writer.write(
            targetOf(win, punishment.order_id),
            {
              type: 'PUNISH',
              status: 'SUCCEEDED',
              amount_fen: null,
              deduction_commission_fen: punishment.deduction_fen,
              occurred_at: syncedAt,
              platform_rights_no: punishment.punishment_id,
            },
            // B2-04zze (D10-862): the violation text as delivered, for settlement's reason_sub.
            { violation_type: punishment.violation_type ?? null },
          );
          tally(counts, result);
        }
        await recordRejected(
          win,
          page.rejected ?? [],
          rejected,
          deps.rejectedPunishRows,
          'order_punish_rejected_unwired',
          () => syncedAt,
        );
      },
    );
  } catch (error) {
    // BR-FUND-22 决-06 实测前 A / BR-FUND-02: signals already recorded, and the one whose pending
    // write threw, are alerted even when the window does not finish (a retry may no longer see
    // them); no window-end line; the error as is.
    warnSignals(deps, fields, signals, event, stop);
    throw error;
  }
  logDone(deps, fields, counts, { ...signals, ...rejectedFields(rejected) }, event);
  warnSignals(deps, fields, signals, event);
  warnRejectedFull(deps, fields, rejected, event);
}
