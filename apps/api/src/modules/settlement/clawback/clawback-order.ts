// B2-04s: post-credit clawback orchestration (BR-FUND-01 R8 / R9 / R9b; BR-FUND-08; BR-FUND-10;
// BR-CALC-09). The contract below is what the rule tests (test/spec/settlement/clawback/**) pin.
//
// apply(trx, command): one reverse event on one CREDITED sub-order, on the caller's transaction
// (never opens, commits or rolls back one). In order:
//   1. pg_advisory_xact_lock(order_key) through orders' lockOrderKey, then re-read the order; a
//      rebate_status other than CREDITED → { outcome: 'skipped', reason: 'not_credited' } and
//      nothing is written (a replay of an R8 event lands here).
//   2. rights_event_id (BR-FUND-08): ref rights → `R{orderRightsId}`; ref platform →
//      `P{orders.row_version}` as re-read under the lock (the row_version written by the sync
//      update that carried the platform status change); ref commission →
//      `C{orders.commission_version}` as re-read.
//      B2-04zzl: ref blacklist → `B{reconDiffId}` (the confirmed difference of BR-ATTR-26).
//   3. N_new (BR-FUND-08, @couli/domain selectClawbackCommission): the full causes
//      PLATFORM_INVALID, INVALID_AFTER_SETTLE, REFUND_AFTER_SETTLE, PUNISH and
//      BLACKLIST_CONFIRMED → 0; otherwise
//      ① command.newCommissionFen, ② booked_n_fen − command.rightsDeductFen (below 0 → 0),
//      ③ neither → WAIT_COMMISSION (S12): no voucher, no rebate transition; the order_rights row
//      of a rights ref → status WAIT_COMMISSION and orders.rights_pending recomputed in the same
//      transaction; deps.pending.open(reason CLAWBACK_NO_COMMISSION); one warn log line carrying
//      an `alert` field and app_id; result { outcome: 'wait_commission' }.
//   4. cause COMMISSION is a reverse event only when the plan is R8 (N_new positive part 0, or
//      booked_base_fen > 0 and B_new 0); any other result → skipped 'not_reverse', nothing written
//      (left to R10 / BR-FUND-09).
//   5. users rows (gate.lockUsers, ascending) → ledger.lockBalances → gate.readStates after the
//      locks (B2-04m lock flow); beneficiary nets and the platform net from ledger getOrderNets;
//      the plan from @couli/domain planCommissionAdjustment({ event: 'clawback', … }) with the
//      snapshot reserve_bp and ratios (B_new = N_new per BR-CALC-02).
//   6. vouchers (voucher_kind CLAWBACK, ledger_type CLAWBACK, sub_type per the table below):
//      per beneficiary with delta < 0 `{order_key}:{user_id}:{role}:CLAWBACK:{rights_event_id}`
//      (USER_BALANCE.available debit / UNION_RECEIVABLE credit; available may go negative,
//      frozen is never touched; a beneficiary in deletion processing / done → BAD_DEBT debit
//      instead, same key, beneficiary columns kept); platform difference ≠ 0
//      `{order_key}:PLATFORM:CLAWBACK:{rights_event_id}` (DECREASE / INCREASE templates).
//      A stored uniq_key is a duplicate, never a second clawback.
//   7. unfinished obligations (beneficiary_credits): R8 → voided (closed_by R8, voucher_id null);
//      R9 → a beneficiary whose remaining amount went to the platform → forfeited (closed_by R9)
//      plus a forfeited beneficiary event; others kept open. B2-04zzb (BR-FUND-04 ⑫「都关联实际履约的
//      凭证」): a forfeited row's voucher_id is the platform voucher of step 6 (the stored one on a
//      duplicate uniq_key); platform difference 0 → no platform voucher, voucher_id null and
//      closed_ref (the rights_event_id) is the reference.
//   8. pending settle_adjustments of this order → voided_by_clawback (decided_at = Clock now).
//   9. booked_base_fen = B_new and booked_n_fen = N_new positive part together, rebate_status
//      through the generated order-rebate transition() with a CAS on (rebate_status, row_version);
//      a rebate history row; R8 also writes orders.reason, R9 writes diff_reason_code PART_REFUND
//      and leaves orders.reason unchanged. B1-09v: a record's sub-reason chosen by hand (reasonSub
//      .manual) is written instead of the mapping, with reason_sub_manual, when R8's reason is
//      PUNISH. B2-04zze: R8 writes orders.reason_sub in the same CAS
//      (rebate/domain/reason-sub.ts; an unmapped Taobao violation text → PUNISH_ORDER and one warn
//      order_reason_sub_unmapped with platform and raw text only).
//  10. R8 and R9 publish order.clawed_back on the same transaction (B2-04lb, D10-474 ③): order_id,
//      order_key, rights_event_id, transition, reason (R8: the R8 reason; R9: the R9 sub_type —
//      RIGHTS / PART_REFUND, D10-817 ②), beneficiaries [{ user_id, role,
//      clawback_fen (decimal string) }] for the beneficiaries clawed back from their balance.
//  11. (B2-04l, BR-FUND-06「等联盟回传新佣金后按 R7/R9 处理并关闭」) after an R8 / R9: the WAIT_COMMISSION
//      order_rights rows this event answers are closed as SUCCEEDED (a rights ref: that row; a
//      platform / commission ref: every WAIT_COMMISSION row of the order), orders.rights_pending is
//      recomputed with a CAS, and when no WAIT_COMMISSION row is left the sub-order's open
//      CLAWBACK_NO_COMMISSION pending rows are resolved through deps.pending.resolve (orders' port;
//      settlement never writes order_sync_pending itself).
//
// | cause                | R8 history event                       | R9 history event | sub_type        | R8 reason       |
// | PLATFORM_INVALID     | PLATFORM_INVALID                       | —                | FULL            | REFUND          |
// | INVALID_AFTER_SETTLE | INVALID_AFTER_SETTLE                   | —                | FULL            | REFUND          |
// | REFUND_AFTER_SETTLE  | REFUND_AFTER_SETTLE                    | —                | FULL            | REFUND          |
// | PUNISH               | PUNISH                                 | —                | PUNISH          | PUNISH          |
// | BLACKLIST_CONFIRMED  | BLACKLIST_CONFIRMED                    | —                | FULL            | BLACKLIST       |
// | RIGHTS               | RIGHTS_FULL                            | RIGHTS_PARTIAL   | RIGHTS          | RIGHTS          |
// | PARTIAL_REFUND       | COMMISSION_POSITIVE_ZERO / BASE_ZERO   | PARTIAL_REFUND   | FULL / PART_REFUND | COMMISSION_ZERO |
// | COMMISSION           | COMMISSION_POSITIVE_ZERO / BASE_ZERO   | — (not_reverse)  | FULL            | COMMISSION_ZERO |
//
// onUpdated(trx, change, source): orders' sync hook (OrderUpdateDeps['rebate']['onUpdated'])
// for a CREDITED order, on the sync transaction, after orders wrote its columns:
//   - not CREDITED → skipped 'not_credited';
//   - source.event PLATFORM_INVALID (or to_status INVALID) → apply cause INVALID_AFTER_SETTLE
//     when change.from_status is SETTLED (P7), else PLATFORM_INVALID (P6); ref platform;
//   - source.event PLATFORM_PUNISH (P8) → apply cause PUNISH, ref platform;
//   - source.event PLATFORM_RIGHTS → skipped 'not_reverse': the status signal carries no rights
//     record; the rights success entry is settlement's rights.record (B2-04l), which orders calls
//     with the record and which calls apply with ref rights `R{order_rights.id}`;
//   - refunded_quantity increased in this sync, or an order_rights row exists for the order → R9
//     (BR-FUND-01「R9 与 R9b 的判定」), never R9b: N_new per step 3; with the settlement record
//     unchanged and no deduction that is ③ WAIT_COMMISSION (an existing order_rights row →
//     WAIT_COMMISSION). 待编排裁定: change carries no refunded_quantity, so how the increase is
//     detected (orders.refunded_quantity re-read under the lock against
//     refunded_quantity_at_credit, or a new change field) is left to the implementation.
//     B2-04zi: when this sync wrote a new settlement record that decides the amount (settlements
//     newDecidingSeq), N_new is that settlement amount (BR-FUND-08 ①); an amount above the booked
//     pair is a positive difference: nothing written, warn settle_adjust_positive_pending;
//   - otherwise (B2-04zi) a new deciding settlement record → R10 / BR-FUND-09 (settleDiff below):
//     R8 through apply (cause COMMISSION); the negative route posts SETTLE_ADJUST immediately and
//     publishes order.settle_adjusted on the same transaction (B2-04zzd); the
//     positive route writes nothing and warns settle_adjust_positive_pending (the candidate is
//     FU-SETTLE-ADJ-POSITIVE); an equal pair is no action. No R9b diff for an estimate changed by
//     the same sync;
//   - otherwise settlement record unchanged and est_commission_fen changed → R9b: archive only
//     (no voucher, booked pair unchanged); when the estimate's base (BR-CALC-02, snapshot
//     reserve_bp) differs from booked_base_fen and settle.estimate_change_diff.enabled is not off,
//     register one recon diff (ledger registerReconDiff, type estimate_changed_after_credit,
//     ref_id naming the order_key, expected_fen = booked_base_fen, actual_fen = that base,
//     diff_fen = actual − expected) once per sub-order and estimate value, and log one warn line
//     carrying an `alert` field, app_id and the order; result 'estimate_archived'.
// platform jd whose effective commission goes from > 0 to 0 (BR-FUND-08, 口径待 规划/09): R8 full
// clawback as for any platform, plus one open recon diff naming the order_key for manual review
// (编排裁定 D10-313: type union_mismatch, resolution.reason_code = 'COMMISSION_ZERO').
// B2-04zzf (D10-870, replaces the B2-04s reading): a refunded_quantity increase is read under the
// lock as orders.refunded_quantity > COALESCE(refunded_quantity_r9_baseline,
// refunded_quantity_at_credit, 0). The baseline is the refunded_quantity of the last funds decision
// on the refund count; settlement clawback is its only writer: every casClawbackOrder (R8 / R9 /
// R10) moves it in the same statement, and when this sync judged an increase but wrote no voucher
// (R9 positive skip, no change, jd switch off → whatever route followed) one baseline-only CAS on
// the sync transaction moves it. Waiting for the union commission (BR-FUND-08 ③) does not move it,
// so the next settlement record still goes to R9 and closes the pending row. refunded_quantity_at_credit
// stays the credit-time snapshot (growth invite reward, BR-TEXT-03). R9b writes no rebate history row.
// Amounts only through @couli/money; time only from the injected Clock.
import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import {
  buildVouchers,
  chinaMonth,
  orderKey,
  planCommissionAdjustment,
  selectClawbackCommission,
  transitionBeneficiaryCredit,
  transitionOrderRebate,
  transitionSettleAdjustment,
  type AdjustmentBeneficiary,
  type AdjustmentBeneficiaryResult,
  type AdjustmentPlan,
  type BuildVoucherParams,
  type BuiltVoucher,
  type CreditBeneficiaryState,
  type OrderRebateEvent,
} from '@couli/domain';
import { applyReserve, subFen } from '@couli/money';
import type { Transaction } from 'kysely';
import {
  getOrderNets,
  registerReconDiff,
  type Ledger,
  type PostingEntry,
  type PostingVoucher,
} from '../../ledger/index.ts';
import {
  lockOrderKey,
  resolveClawbackNoCommissionPending,
  type ClawbackPendingResolveInput,
  type OrderStatusSource,
  type OrderUpdateChange,
} from '../../orders/index.ts';
import type { Clock, EventBus, RootLogger } from '../../platform/index.ts';
import type {
  BeneficiaryEventInput,
  BeneficiaryGate,
  CreditRole,
  CreditSnapshot,
  CreditSnapshotSelection,
} from '../credit/index.ts';
import { readLatestSettleSeq, readOrderLocator } from '../credit/credit-store.ts';
import {
  insertRebateHistory,
  readRebateOrder,
  type OrderRow,
} from '../rebate/infra/rebate-store.ts';
import { isForfeitedShare } from '../reads/pending-earnings-rules.ts';
import {
  closeWaitingRights,
  hasWaitingRights,
  hasWaitingRightsBefore,
  type ManualReasonSub,
} from '../rights/rights-store.ts';
import { createSettlementRecords } from '../settlements/index.ts';
import {
  REASON_SUB_UNMAPPED_ALERT,
  reasonSubWithReason,
  type ReasonSubContext,
  type ReasonSubMaps,
} from '../rebate/domain/reason-sub.ts';
import { defaultReasonSubMaps } from '../rebate/infra/reason-sub-table.ts';
import {
  WHOLE_REFUND_REASON,
  answeredRightsReasonOf,
  remainingQuantityZero,
  type RightsReasonDecision,
} from '../rebate/domain/rights-reason.ts';
import {
  casClawbackOrder,
  casRefundBaseline,
  casRightsPending,
  closeObligation,
  computeRightsPending,
  hasOrderRights,
  insertDeferredObligation,
  markRightsWaitCommission,
  readOpenObligations,
  voidPendingCandidates,
  type BeneficiaryCreditRow,
} from './clawback-store.ts';
import { settleDirection } from './settle-direction.ts';

/** The reverse event behind one clawback (BR-FUND-08 细则「sub_type 与订单原因码」). */
export type ClawbackCause =
  | 'PLATFORM_INVALID'
  | 'INVALID_AFTER_SETTLE'
  | 'REFUND_AFTER_SETTLE'
  | 'PUNISH'
  | 'BLACKLIST_CONFIRMED'
  | 'RIGHTS'
  | 'PARTIAL_REFUND'
  | 'COMMISSION';

/** Where the rights_event_id of the uniq_keys comes from (BR-FUND-08). */
export type ClawbackEventRef =
  | { readonly kind: 'rights'; readonly orderRightsId: string }
  | { readonly kind: 'platform' }
  | { readonly kind: 'commission' }
  | { readonly kind: 'blacklist'; readonly reconDiffId: string };

export interface ClawbackCommand {
  readonly appId: string;
  readonly orderId: string;
  readonly cause: ClawbackCause;
  readonly ref: ClawbackEventRef;
  /** ① the union's new effective commission brought by this event (raw, may be ≤ 0); or null. */
  readonly newCommissionFen: bigint | null;
  /** ② the commission to deduct given by the order_rights record; or null. */
  readonly rightsDeductFen: bigint | null;
  /**
   * B2-04zze: what the caller knows of the cause for the reason_sub written with the R8 reason
   * (violation text, platform status before the sync); the record type follows from the cause.
   * B1-09v: `manual`, the sub-reason chosen by hand that the record carries (value null is 「无」):
   * written as is with orders.reason_sub_manual when R8's reason is PUNISH, instead of the
   * automatic mapping; ignored under any other reason.
   */
  readonly reasonSub?: ReasonSubContext & { readonly manual?: ManualReasonSub | undefined };
  /**
   * B2-04zzs (BR-TEXT-05 ①, BR-FUND-08 细则「sub_type 与订单原因码」): the order reason an R8 of cause
   * RIGHTS / COMMISSION / PARTIAL_REFUND writes (orders.reason and the order.clawed_back reason)
   * instead of the cause's own (table above); its REFUND sub-reason rides in reasonSub.refundSub.
   * The cause still decides N_new, the history event, sub_type and the uniq_keys; R9 ignores it.
   */
  readonly r8Reason?: 'REFUND' | 'RIGHTS' | undefined;
}

/** One order_sync_pending entry (orders owns the table; written only through deps.pending). */
export interface ClawbackPendingInput {
  readonly appId: string;
  readonly orderId: string;
  readonly platform: string;
  readonly subOrderId: string;
  readonly reason: 'CLAWBACK_NO_COMMISSION';
  readonly detail: string | null;
}

export interface ClawbackDependencies {
  readonly clock: Clock;
  readonly logger: Pick<RootLogger, 'info' | 'warn' | 'error'>;
  readonly ledger: Pick<Ledger, 'openUserAccount' | 'lockBalances' | 'post'>;
  readonly gate: BeneficiaryGate;
  /** commission readCommissionSnapshot (current commission_version). */
  readSnapshot(
    trx: Transaction<DB>,
    input: CreditSnapshotSelection,
  ): Promise<CreditSnapshot | null>;
  /** Writer of commission_split_beneficiary_events (same port as B2-04m). */
  appendBeneficiaryEvent(trx: Transaction<DB>, input: BeneficiaryEventInput): Promise<void>;
  /**
   * orders' CLAWBACK_NO_COMMISSION pending port (orders createClawbackPendingPort). resolve closes the
   * sub-order's open rows; when it is not injected, orders' exported resolveClawbackNoCommissionPending
   * is used (still orders' code, same transaction).
   */
  readonly pending: {
    open(trx: Transaction<DB>, input: ClawbackPendingInput): Promise<void>;
    resolve?(trx: Transaction<DB>, input: ClawbackPendingResolveInput): Promise<void>;
  };
  /** settle.estimate_change_diff.enabled (default on; false / 'false' / 'off' turn it off). */
  readonly config: {
    get(appId: string, key: string): Promise<unknown>;
  };
  /**
   * The same configuration read on the caller's transaction, so the read never waits for a second
   * pool connection; production always gives it (without it `config` is read).
   */
  readonly configOn?: (trx: Transaction<DB>) => ClawbackDependencies['config'];
  readonly events: Pick<EventBus, 'publish'>;
  /**
   * B2-04zk (BR-CALC-15, BR-CALC-27; FU-CREDITED-AMOUNT-ROWS): commission's estimates port. After
   * an R9 whose N_new came from a rights deduction (no order column moved, so the sync never moved
   * the version), refresh writes the rows of the version this CAS just moved, valued on N_new.
   * Optional like pending.resolve: the production assembly always injects it; without it the
   * version and the rows stay where they were (the behaviour before B2-04zk).
   */
  readonly estimates?: {
    refresh(
      trx: Transaction<DB>,
      input: { readonly appId: string; readonly orderId: string; readonly attrAt: Date },
      value?: { readonly commissionFen: bigint },
    ): Promise<void>;
  };
  /**
   * B2-04zze: the sub-reason tables (specs/reason-sub-map/); absent → the process' tables, read
   * once when the orchestrator is built.
   */
  readonly reasonSubMaps?: ReasonSubMaps;
}

export type ClawbackSkipReason = 'not_credited' | 'not_reverse';

export type ClawbackResult =
  | {
      readonly outcome: 'clawed_back';
      readonly transition: 'R8' | 'R9';
      readonly orderKey: string;
      readonly rightsEventId: string;
      readonly bookedBaseFen: bigint;
      readonly bookedNFen: bigint;
    }
  | {
      /** B2-04lb: R10 SETTLE_ADJUST answering a WAIT_COMMISSION rights record. */
      readonly outcome: 'settle_adjusted';
      readonly transition: 'R10';
      readonly orderKey: string;
      readonly rightsEventId: string;
      readonly bookedBaseFen: bigint;
      readonly bookedNFen: bigint;
    }
  | {
      /** Recalculated with nothing to write (e.g. a replayed R9 event). */
      readonly outcome: 'no_change';
      readonly orderKey: string;
      readonly rightsEventId: string;
    }
  | {
      readonly outcome: 'wait_commission';
      readonly orderKey: string;
      readonly rightsEventId: string;
    }
  | {
      /** R9b. registered: a recon diff was registered (or already existed for this estimate). */
      readonly outcome: 'estimate_archived';
      readonly orderKey: string;
      readonly reconDiff: 'registered' | 'none' | 'disabled';
    }
  | { readonly outcome: 'skipped'; readonly reason: ClawbackSkipReason };

/**
 * B2-04zza (BR-FUND-08 细则 D10-474 ②, D10-781): whether a settlement plan answering a
 * WAIT_COMMISSION rights record leaves it waiting. Only the positive route does (its candidate is
 * FU-SETTLE-ADJ-POSITIVE); a negative route — obligations forfeited, opened as deferred, or kept
 * with a recomputed pending amount included — is R10 SETTLE_ADJUST and closes the record.
 */
export function answeredRightsWaits(plan: Pick<AdjustmentPlan, 'route'>): boolean {
  return plan.route === 'approval';
}

export interface ClawbackOrder {
  apply(trx: Transaction<DB>, command: ClawbackCommand): Promise<ClawbackResult>;
  onUpdated(
    trx: Transaction<DB>,
    change: OrderUpdateChange,
    source: OrderStatusSource,
  ): Promise<ClawbackResult>;
}

const FROM_STATUS = 'CREDITED';
const BIZ_TYPE = 'ORDER_CLAWBACK';
const ADJUST_BIZ_TYPE = 'ORDER_SETTLE_ADJUST';
const ALERT_ADJUST_HELD = 'rights_settle_adjust_unsupported';
const ALERT_ADJUST_POSITIVE = 'settle_adjust_positive_pending';
const OPERATOR = 'system';
const DIFF_SWITCH = 'settle.estimate_change_diff.enabled';
const FULL_CAUSES: readonly ClawbackCause[] = [
  'PLATFORM_INVALID',
  'INVALID_AFTER_SETTLE',
  'REFUND_AFTER_SETTLE',
  'PUNISH',
  'BLACKLIST_CONFIRMED',
];
/** B2-04zzs: the causes whose R8 reason the caller may decide (r8Reason). */
const REASON_CAUSES: readonly ClawbackCause[] = ['RIGHTS', 'COMMISSION', 'PARTIAL_REFUND'];
const ALERT_WAIT = 'clawback_wait_commission';
const ALERT_ESTIMATE = 'estimate_changed_after_credit';
const ALERT_JD_ZERO = 'clawback_jd_commission_zero';
/** B1-08zi：京东已退件数超过入账定格、开关关时只告警。 */
const ALERT_JD_REFUND_R9_OFF = 'jd_refunded_quantity_r9_disabled';
/** B1-08zi（D10-814 ⑥）：京东已退件数驱动 R9 的开关，content 配置项（boolean，默认关）。 */
const JD_REFUND_R9_SWITCH = 'orders.jd.refunded_quantity_r9_enabled';

/** A snapshot beneficiary no longer in app.users: treated as deleted (same as B2-04m). */
const MISSING_USER: CreditBeneficiaryState = Object.freeze({
  risk_state: 'normal',
  deletion_status: 'done',
  is_minor: false,
});

type SubType = 'FULL' | 'PUNISH' | 'RIGHTS' | 'PART_REFUND';

interface CauseRules {
  readonly r8Event: (nPositive: bigint) => OrderRebateEvent;
  readonly r9Event: OrderRebateEvent | null;
  readonly r8SubType: SubType;
  readonly r9SubType: SubType | null;
  readonly r8Reason: string;
}

const zeroEvent = (nPositive: bigint): OrderRebateEvent =>
  nPositive === 0n ? 'COMMISSION_POSITIVE_ZERO' : 'BASE_ZERO';

/** BR-FUND-08 细则「sub_type 与订单原因码」; the table in the file header. */
function rulesOf(cause: ClawbackCause): CauseRules {
  switch (cause) {
    case 'PLATFORM_INVALID':
    case 'INVALID_AFTER_SETTLE':
    case 'REFUND_AFTER_SETTLE':
      return {
        r8Event: () => cause,
        r9Event: null,
        r8SubType: 'FULL',
        r9SubType: null,
        r8Reason: 'REFUND',
      };
    case 'PUNISH':
      return {
        r8Event: () => 'PUNISH',
        r9Event: null,
        r8SubType: 'PUNISH',
        r9SubType: null,
        r8Reason: 'PUNISH',
      };
    case 'BLACKLIST_CONFIRMED':
      return {
        r8Event: () => 'BLACKLIST_CONFIRMED',
        r9Event: null,
        r8SubType: 'FULL',
        r9SubType: null,
        r8Reason: 'BLACKLIST',
      };
    case 'RIGHTS':
      return {
        r8Event: () => 'RIGHTS_FULL',
        r9Event: 'RIGHTS_PARTIAL',
        r8SubType: 'RIGHTS',
        r9SubType: 'RIGHTS',
        r8Reason: 'RIGHTS',
      };
    case 'PARTIAL_REFUND':
      return {
        r8Event: zeroEvent,
        r9Event: 'PARTIAL_REFUND',
        r8SubType: 'FULL',
        r9SubType: 'PART_REFUND',
        r8Reason: 'COMMISSION_ZERO',
      };
    case 'COMMISSION':
      return {
        r8Event: zeroEvent,
        r9Event: null,
        r8SubType: 'FULL',
        r9SubType: null,
        r8Reason: 'COMMISSION_ZERO',
      };
    default:
      throw new TypeError('settlement clawback: unknown cause');
  }
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`settlement clawback: ${name} must be a nonempty string`);
  }
  return value;
}

function optionalFen(value: unknown, name: string): bigint | null {
  if (value === null) return null;
  if (typeof value !== 'bigint') {
    throw new TypeError(`settlement clawback: ${name} must be a bigint or null`);
  }
  return value;
}

function checkCommand(command: ClawbackCommand): void {
  text(command.appId, 'appId');
  text(command.orderId, 'orderId');
  rulesOf(command.cause);
  const ref = command.ref as ClawbackEventRef | undefined;
  if (ref === undefined || ref === null) throw new TypeError('settlement clawback: ref missing');
  if (ref.kind === 'rights') text(ref.orderRightsId, 'ref.orderRightsId');
  else if (ref.kind === 'blacklist') text(ref.reconDiffId, 'ref.reconDiffId');
  else if (ref.kind !== 'platform' && ref.kind !== 'commission') {
    throw new TypeError('settlement clawback: unknown ref kind');
  }
  optionalFen(command.newCommissionFen, 'newCommissionFen');
  optionalFen(command.rightsDeductFen, 'rightsDeductFen');
  if (command.r8Reason !== undefined) {
    if (command.r8Reason !== 'REFUND' && command.r8Reason !== 'RIGHTS') {
      throw new TypeError('settlement clawback: unknown r8Reason');
    }
    if (!REASON_CAUSES.includes(command.cause)) {
      throw new TypeError(`settlement clawback: ${command.cause} takes no r8Reason`);
    }
  }
  if (command.rightsDeductFen !== null && command.rightsDeductFen < 0n) {
    throw new TypeError('settlement clawback: rightsDeductFen must be nonnegative');
  }
}

/** BR-FUND-08 rights_event_id, from the order row re-read under the lock. */
function rightsEventIdOf(ref: ClawbackEventRef, order: OrderRow): string {
  switch (ref.kind) {
    case 'rights':
      return `R${ref.orderRightsId}`;
    case 'platform':
      return `P${String(order.row_version)}`;
    case 'commission':
      return `C${String(order.commission_version)}`;
    case 'blacklist':
      return `B${ref.reconDiffId}`;
  }
}

function positive(fen: bigint): bigint {
  return fen > 0n ? fen : 0n;
}

/** settle.estimate_change_diff.enabled: on unless false / 'false' / 'off'. */
function switchedOff(value: unknown): boolean {
  if (value === false) return true;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === 'false' || v === 'off';
  }
  return false;
}

function identity(userId: string, role: string): string {
  return JSON.stringify([userId, role]);
}

/** B2-04zzs: a reason decision as the command's r8Reason (and its REFUND sub-reason). */
export function reasonFields(
  decision: RightsReasonDecision,
): Pick<ClawbackCommand, 'r8Reason' | 'reasonSub'> {
  return decision.reason === 'REFUND'
    ? { r8Reason: 'REFUND', reasonSub: { refundSub: decision.refundSub } }
    : { r8Reason: 'RIGHTS' };
}

/** B2-04zze: the rights record type a cause stands for, for the REFUND sub-reason. */
function subContextOf(command: ClawbackCommand): ReasonSubContext {
  const cause = command.cause;
  const rightsType =
    cause === 'INVALID_AFTER_SETTLE' || cause === 'REFUND_AFTER_SETTLE' ? cause : undefined;
  return {
    ...(rightsType === undefined ? {} : { rightsType }),
    ...command.reasonSub,
  };
}

export function createClawbackOrder(deps: ClawbackDependencies): ClawbackOrder {
  const { clock, logger, ledger, gate, events } = deps;
  const configOn = (trx: Transaction<DB>) => deps.configOn?.(trx) ?? deps.config;
  const settlements = createSettlementRecords({ clock });
  const reasonSubMaps = deps.reasonSubMaps ?? defaultReasonSubMaps();

  interface Locked {
    readonly order: OrderRow;
    readonly key: string;
  }

  /** order_key advisory lock (re-entrant within the sync transaction), then re-read the order. */
  async function lockAndRead(
    trx: Transaction<DB>,
    appId: string,
    orderId: string,
  ): Promise<Locked> {
    const locator = await readOrderLocator(trx, appId, orderId);
    if (locator === undefined) throw new Error('settlement clawback: order not found for app');
    await lockOrderKey(trx, locator.platform, locator.sub_order_id);
    const order = await readRebateOrder(trx, { appId, orderId, attrAt: locator.attr_at });
    if (order === undefined) throw new Error('settlement clawback: order not found for app');
    return { order, key: orderKey(locator.platform, locator.sub_order_id) };
  }

  async function readSnapshotOf(trx: Transaction<DB>, order: OrderRow): Promise<CreditSnapshot> {
    const snapshot = await deps.readSnapshot(trx, {
      appId: order.app_id,
      orderId: order.order_id,
      commissionVersion: order.commission_version,
    });
    if (snapshot === null) throw new Error('settlement clawback: order has no commission snapshot');
    return snapshot;
  }

  function bookedOf(order: OrderRow): { base: bigint; n: bigint } {
    if (order.booked_base_fen === null || order.booked_n_fen === null) {
      throw new Error('settlement clawback: CREDITED order without booked pair');
    }
    return { base: order.booked_base_fen, n: order.booked_n_fen };
  }

  /** BR-FUND-08 ③ (S12): no voucher, no rebate transition; rights → WAIT_COMMISSION; pending. */
  async function waitCommission(
    trx: Transaction<DB>,
    command: ClawbackCommand,
    order: OrderRow,
    key: string,
    rightsEventId: string,
  ): Promise<ClawbackResult> {
    const now = clock.now();
    const rightsId = command.ref.kind === 'rights' ? command.ref.orderRightsId : null;
    await markRightsWaitCommission(trx, order.app_id, order.order_id, rightsId, now);
    const pending = await computeRightsPending(trx, order.app_id, order.order_id);
    if (pending !== order.rights_pending) {
      const ok = await casRightsPending(trx, order, pending, now);
      if (!ok) throw new Error('settlement clawback: rights_pending CAS matched no row');
    }
    await deps.pending.open(trx, {
      appId: order.app_id,
      orderId: order.order_id,
      platform: order.platform,
      subOrderId: order.sub_order_id,
      reason: 'CLAWBACK_NO_COMMISSION',
      detail: `cause=${command.cause};rights_event_id=${rightsEventId}`,
    });
    logger.warn(
      {
        alert: ALERT_WAIT,
        app_id: order.app_id,
        order_id: order.order_id,
        order_key: key,
        rights_event_id: rightsEventId,
      },
      'clawback waits for the union commission (no new commission, no deduction)',
    );
    return { outcome: 'wait_commission', orderKey: key, rightsEventId };
  }

  function beneficiariesOf(
    snapshot: CreditSnapshot,
    states: ReadonlyMap<string, CreditBeneficiaryState>,
    nets: ReadonlyMap<string, bigint>,
    obligations: ReadonlyMap<string, BeneficiaryCreditRow>,
  ): AdjustmentBeneficiary[] {
    return snapshot.beneficiaries.map((b) => {
      const id = identity(b.userId, b.role);
      const obligation = obligations.get(id) ?? null;
      const current = states.get(b.userId) ?? MISSING_USER;
      let status: AdjustmentBeneficiary['status'] = 'active';
      // D10-481 ②: the one judgement of a forfeited share.
      if (isForfeitedShare(b, snapshot.forfeitedEvents)) status = 'forfeited';
      else if (obligation !== null && obligation.kind !== 'deferred') status = 'held';
      return {
        user_id: b.userId,
        role: b.role,
        ratio_bp: BigInt(b.ratioBp),
        status,
        risk_state: current.risk_state,
        deletion_status: current.deletion_status,
        is_minor: current.is_minor,
        net_fen: nets.get(id) ?? 0n,
        obligation:
          obligation === null
            ? null
            : {
                beneficiary_credit_id: obligation.beneficiary_credit_id,
                kind: obligation.kind as 'first_credit' | 'reassign_credit' | 'deferred',
              },
      };
    });
  }

  function postingOf(
    appId: string,
    key: string,
    built: BuiltVoucher,
    beneficiary: { readonly userId: string; readonly role: CreditRole } | null,
    accounts: ReadonlyMap<string, string>,
    kind: 'CLAWBACK' | 'SETTLE_ADJUST' = 'CLAWBACK',
  ): PostingVoucher {
    const entries: PostingEntry[] = built.entries.map((entry) => {
      if (entry.account.owner_type === 'user') {
        const accountId = accounts.get(entry.account.owner_id);
        if (accountId === undefined) {
          throw new Error('settlement clawback: a clawed-back beneficiary has no locked balance');
        }
        return {
          account: { ownerType: 'user', accountId },
          sub_account: entry.sub_account ?? 'available',
          amount_fen: entry.amount_fen,
          ledger_type: entry.ledger_type,
          sub_type: entry.sub_type,
          income_type: null,
        };
      }
      return {
        account: { ownerType: 'platform', subject: entry.account.subject },
        sub_account: entry.sub_account ?? 'available',
        amount_fen: entry.amount_fen,
        ledger_type: entry.ledger_type,
        sub_type: entry.sub_type,
        income_type: null,
      };
    });
    return {
      appId,
      uniqKey: built.uniq_key,
      bizType: kind === 'CLAWBACK' ? BIZ_TYPE : ADJUST_BIZ_TYPE,
      bizId: key,
      operator: OPERATOR,
      memo: null,
      orderKey: key,
      beneficiaryUserId: beneficiary?.userId ?? null,
      role: beneficiary?.role ?? null,
      voucherKind: kind,
      entries,
    };
  }

  /**
   * B2-04zzb (BR-FUND-04 ⑫): posts the transaction's one platform voucher and returns its id — the
   * stored voucher's id when the uniq_key already exists (same app, same event: never a second one) —
   * so the obligations this transaction disposes of can reference it.
   */
  async function postPlatformVoucher(
    trx: Transaction<DB>,
    appId: string,
    key: string,
    built: readonly BuiltVoucher[],
    accounts: ReadonlyMap<string, string>,
    kind: 'CLAWBACK' | 'SETTLE_ADJUST',
  ): Promise<string> {
    const [voucher] = built;
    if (voucher === undefined || built.length !== 1) {
      throw new Error('settlement clawback: expected exactly one platform voucher');
    }
    const posted = await ledger.post(trx, postingOf(appId, key, voucher, null, accounts, kind));
    return posted.voucherId;
  }

  /** Step 6; returns the platform voucher's id, null when the platform difference is 0. */
  async function postVouchers(
    trx: Transaction<DB>,
    order: OrderRow,
    key: string,
    rightsEventId: string,
    subType: SubType,
    plan: AdjustmentPlan,
    accounts: ReadonlyMap<string, string>,
  ): Promise<string | null> {
    const base = { order_key: key, platform: order.platform, rights_event_id: rightsEventId };
    for (const b of plan.beneficiaries) {
      if (b.delta_fen === 0n) continue;
      if (b.delta_fen > 0n) {
        // A clawback never pays out (BR-CALC-09: positive differences are deferred or forfeited).
        throw new Error('settlement clawback: positive beneficiary delta in a clawback');
      }
      const template = `CLAWBACK:${subType}:${b.posting === 'bad_debt' ? 'BAD_DEBT' : 'USER'}`;
      const params: BuildVoucherParams = {
        ...base,
        user_id: b.user_id,
        role: b.role,
        clawback_fen: subFen(0n, b.delta_fen),
      };
      const beneficiary = { userId: b.user_id, role: b.role as CreditRole };
      for (const built of buildVouchers(template, params)) {
        await ledger.post(trx, postingOf(order.app_id, key, built, beneficiary, accounts));
      }
    }
    const delta = plan.platform_delta_fen;
    if (delta === 0n) return null;
    // platform_delta_fen = new − old: < 0 → DECREASE (debit COMMISSION_REVENUE), > 0 → INCREASE.
    const template = `CLAWBACK:${subType}:PLATFORM:${delta < 0n ? 'DECREASE' : 'INCREASE'}`;
    const params: BuildVoucherParams = {
      ...base,
      clawback_fen: delta < 0n ? subFen(0n, delta) : delta,
    };
    return postPlatformVoucher(
      trx,
      order.app_id,
      key,
      buildVouchers(template, params),
      accounts,
      'CLAWBACK',
    );
  }

  /**
   * BR-FUND-04 ⑫ on this transaction. platformVoucherId: the platform voucher this transaction wrote
   * (null when the platform difference was 0); a forfeited obligation references it (B2-04zzb), a
   * voided one (R8) never carries a voucher.
   */
  async function settleObligations(
    trx: Transaction<DB>,
    order: OrderRow,
    transition: 'R8' | 'R9' | 'R10',
    rightsEventId: string,
    rows: readonly AdjustmentBeneficiaryResult[],
    obligations: ReadonlyMap<string, BeneficiaryCreditRow>,
    platformVoucherId: string | null,
    now: Date,
  ): Promise<void> {
    for (const b of rows) {
      const action = b.obligation_action;
      if (action === null || action === 'keep') continue;
      if (action === 'open' && transition === 'R10') {
        // BR-FUND-04 ⑫: the negative route of BR-FUND-09 left this beneficiary's positive
        // difference pending and no obligation is open for it → a deferred one, opened by R10.
        await insertDeferredObligation(trx, {
          beneficiary_credit_id: randomUUID(),
          app_id: order.app_id,
          order_id: order.order_id,
          user_id: b.user_id,
          role: b.role as CreditRole,
          opened_ref: rightsEventId,
          split_ref: `commission_version:${String(order.commission_version)}`,
          opened_at: now,
        });
        continue;
      }
      if (action !== 'forfeited' && !(action === 'voided' && transition === 'R8')) {
        // 'done' never arises here, 'open' only on R10, 'voided' only on R8 (the schema allows a
        // voided obligation for R8 / R14 alone); refuse instead of guessing.
        throw new Error(`settlement clawback: unexpected obligation action ${action}`);
      }
      const row = obligations.get(identity(b.user_id, b.role));
      if (row === undefined) throw new Error('settlement clawback: obligation not found');
      const step = transitionBeneficiaryCredit('open', action === 'voided' ? 'VOID' : 'FORFEIT');
      if (!step.ok || step.noop || step.to !== action) {
        throw new Error('settlement clawback: illegal obligation transition');
      }
      const closed = await closeObligation(trx, {
        app_id: order.app_id,
        beneficiary_credit_id: row.beneficiary_credit_id,
        row_version: row.row_version,
        status: action,
        closed_by: transition,
        closed_ref: rightsEventId,
        voucher_id: action === 'forfeited' ? platformVoucherId : null,
        closed_at: now,
      });
      if (!closed) throw new Error('settlement clawback: obligation CAS matched no row');
      if (b.append_forfeited_event) {
        await deps.appendBeneficiaryEvent(trx, {
          appId: order.app_id,
          orderId: order.order_id,
          userId: b.user_id,
          role: b.role as CreditRole,
          status: 'forfeited',
          reason: b.forfeit_reason,
        });
      }
    }
  }

  async function voidCandidates(trx: Transaction<DB>, order: OrderRow, now: Date): Promise<void> {
    const step = transitionSettleAdjustment('pending', 'VOID_BY_CLAWBACK');
    if (!step.ok || step.to !== 'voided_by_clawback') {
      throw new Error('settlement clawback: illegal candidate transition');
    }
    await voidPendingCandidates(trx, order.app_id, order.order_id, now);
  }

  /** BR-FUND-08: jd's actual commission > 0 → 0, held for manual review (D10-313). */
  async function registerJdReview(
    trx: Transaction<DB>,
    order: OrderRow,
    key: string,
    rightsEventId: string,
    bookedN: bigint,
    nPositive: bigint,
  ): Promise<void> {
    const refId = `${key}#COMMISSION_ZERO#${rightsEventId}`;
    await registerReconDiff(
      trx,
      {
        appId: order.app_id,
        type: 'union_mismatch',
        source: 'R1',
        period: chinaMonth(clock.now()),
        refType: 'order',
        refId,
        expectedFen: bookedN,
        actualFen: nPositive,
        diffFen: subFen(nPositive, bookedN),
        dedupeKey: `union_mismatch:COMMISSION_ZERO:${key}:${rightsEventId}`,
        resolution: {
          reason_code: 'COMMISSION_ZERO',
          order_key: key,
          rights_event_id: rightsEventId,
        },
      },
      { clock },
    );
    logger.warn(
      {
        alert: ALERT_JD_ZERO,
        app_id: order.app_id,
        order_id: order.order_id,
        order_key: key,
        rights_event_id: rightsEventId,
      },
      'jd commission went to zero after credit: clawed back in full, recon diff for review',
    );
  }

  /** Step 11: WAIT_COMMISSION rows → SUCCEEDED, rights_pending, CLAWBACK_NO_COMMISSION pending. */
  async function closeAnsweredRights(
    trx: Transaction<DB>,
    ref: ClawbackEventRef,
    order: OrderRow,
    now: Date,
  ): Promise<void> {
    const rightsId = ref.kind === 'rights' ? ref.orderRightsId : null;
    await closeWaitingRights(trx, order.app_id, order.order_id, rightsId, now);
    const pending = await computeRightsPending(trx, order.app_id, order.order_id);
    const fresh = await readRebateOrder(trx, {
      appId: order.app_id,
      orderId: order.order_id,
      attrAt: order.attr_at,
    });
    if (fresh === undefined) throw new Error('settlement clawback: order not found for app');
    if (pending !== fresh.rights_pending) {
      const ok = await casRightsPending(trx, fresh, pending, now);
      if (!ok) throw new Error('settlement clawback: rights_pending CAS matched no row');
    }
    if (!(await hasWaitingRights(trx, order.app_id, order.order_id))) {
      const target: ClawbackPendingResolveInput = {
        appId: order.app_id,
        platform: order.platform,
        subOrderId: order.sub_order_id,
        at: now,
      };
      if (deps.pending.resolve !== undefined) await deps.pending.resolve(trx, target);
      else await resolveClawbackNoCommissionPending(trx, target);
    }
  }

  async function apply(trx: Transaction<DB>, command: ClawbackCommand): Promise<ClawbackResult> {
    checkCommand(command);
    const { appId, orderId, cause } = command;
    const rules = rulesOf(cause);
    // B2-04zzs: the R8 reason (the caller's, else the cause's); R9 keeps its sub_type as before.
    const r8Reason = command.r8Reason ?? rules.r8Reason;

    // 1. lock, re-read.
    const { order, key } = await lockAndRead(trx, appId, orderId);
    if (order.rebate_status !== FROM_STATUS) return { outcome: 'skipped', reason: 'not_credited' };
    const booked = bookedOf(order);

    // 2. rights_event_id.
    const rightsEventId = rightsEventIdOf(command.ref, order);

    // 3. N_new (BR-FUND-08 ① ② ③; full causes → 0).
    const selected = selectClawbackCommission({
      full_invalid: FULL_CAUSES.includes(cause),
      booked_n_fen: booked.n,
      settle_commission_fen: null,
      settlement_seq_changed: false,
      est_commission_fen: command.newCommissionFen,
      estimate_changed: command.newCommissionFen !== null,
      rights_deduct_fen: command.rightsDeductFen,
      adapter_estimate_fen: null,
    });
    if (selected.kind === 'wait_commission') {
      return waitCommission(trx, command, order, key, rightsEventId);
    }
    const nNew = selected.n_new_fen;
    const nPositive = positive(nNew);

    const snapshot = await readSnapshotOf(trx, order);
    const reserveBp = BigInt(snapshot.reserveBp);

    // 4. COMMISSION is a reverse event only when it is R8.
    if (cause === 'COMMISSION') {
      const { after_reserve_fen: baseNew } = applyReserve(nNew, reserveBp);
      const r8 = nPositive === 0n || (booked.base > 0n && baseNew === 0n);
      if (!r8) return { outcome: 'skipped', reason: 'not_reverse' };
    }

    // 5. users rows → balance rows → states after the locks; nets; plan.
    const userIds = [...new Set(snapshot.beneficiaries.map((b) => b.userId))].sort();
    const locked =
      userIds.length === 0 ? new Set<string>() : await gate.lockUsers(trx, { appId, userIds });
    const present = userIds.filter((id) => locked.has(id));
    for (const userId of present) {
      await ledger.openUserAccount(trx, { appId, userId });
    }
    const balances =
      present.length === 0 ? [] : await ledger.lockBalances(trx, { appId, userIds: present });
    const accounts = new Map(balances.map((row) => [row.user_id, row.account_id]));
    const states =
      present.length === 0
        ? new Map<string, CreditBeneficiaryState>()
        : await gate.readStates(trx, { appId, userIds: present });

    const stored = await getOrderNets(trx, { appId, orderKey: key });
    const nets = new Map(
      stored.beneficiaries.map((b) => [identity(b.beneficiary_user_id, b.role), b.net_fen]),
    );
    const obligations = new Map(
      (await readOpenObligations(trx, appId, orderId)).map((r) => [identity(r.user_id, r.role), r]),
    );
    const plan = planCommissionAdjustment({
      event: 'clawback',
      n_new_fen: nNew,
      reserve_bp: reserveBp,
      booked_base_fen: booked.base,
      booked_n_fen: booked.n,
      platform_net_fen: stored.platform_net_fen,
      beneficiaries: beneficiariesOf(snapshot, states, nets, obligations),
    });
    const now = clock.now();

    if (plan.transition === null) {
      // Nothing to write (e.g. a replayed R9); the clawback still voids pending candidates.
      if (plan.void_pending_candidates) await voidCandidates(trx, order, now);
      return { outcome: 'no_change', orderKey: key, rightsEventId };
    }
    if (plan.transition !== 'R8' && plan.transition !== 'R9') {
      throw new Error(`settlement clawback: unexpected plan transition ${plan.transition}`);
    }
    const transition = plan.transition;
    let event: OrderRebateEvent;
    let subType: SubType;
    if (transition === 'R8') {
      event = rules.r8Event(nPositive);
      subType = rules.r8SubType;
    } else {
      if (rules.r9Event === null || rules.r9SubType === null) {
        throw new Error(`settlement clawback: ${cause} cannot be R9`);
      }
      event = rules.r9Event;
      subType = rules.r9SubType;
    }
    const step = transitionOrderRebate(FROM_STATUS, event);
    if (!step.ok || step.id !== transition || step.to !== plan.rebate_status) {
      throw new Error(`settlement clawback: ${event} is not a legal ${transition}`);
    }

    // 6. vouchers (a stored uniq_key is a duplicate, never a second clawback).
    const platformVoucherId = await postVouchers(
      trx,
      order,
      key,
      rightsEventId,
      subType,
      plan,
      accounts,
    );

    // 7. obligations (a forfeit references the platform voucher of step 6); 8. candidates.
    await settleObligations(
      trx,
      order,
      transition,
      rightsEventId,
      plan.beneficiaries,
      obligations,
      platformVoucherId,
      now,
    );
    if (plan.void_pending_candidates) await voidCandidates(trx, order, now);

    // 9. booked pair + rebate_status in one CAS, then history.
    // B2-04zk (BR-CALC-15): an R9 valued on a rights deduction moves no order column, so the sync
    // never moved the version: move it here with the booked pair, then write its rows on N_new.
    const estimates = deps.estimates;
    const repriced = estimates !== undefined && transition === 'R9' && selected.source === 'rights';
    // B2-04zze: R8 writes the display sub-reason with its reason (R9 leaves both unchanged).
    // B1-09v: a choice made by hand under reason PUNISH replaces the mapping and sets the flag.
    const manual =
      transition === 'R8' && r8Reason === 'PUNISH' ? command.reasonSub?.manual : undefined;
    const sub =
      manual !== undefined
        ? ({ write: true, value: manual.value, unmapped: null } as const)
        : transition === 'R8'
          ? reasonSubWithReason(order, r8Reason, subContextOf(command), reasonSubMaps)
          : ({ write: false } as const);
    const written = await casClawbackOrder(trx, order, {
      to: step.to,
      booked_base_fen: plan.booked_after.booked_base_fen,
      booked_n_fen: plan.booked_after.booked_n_fen,
      ...(transition === 'R8' ? { reason: r8Reason } : { diff_reason_code: 'PART_REFUND' }),
      ...(sub.write ? { reason_sub: { value: sub.value } } : {}),
      ...(manual === undefined ? {} : { reason_sub_manual: true as const }),
      ...(repriced
        ? {
            commission_version: {
              from: order.commission_version,
              to: order.commission_version + 1,
            },
          }
        : {}),
      at: now,
    });
    if (!written) throw new Error('settlement clawback: order CAS matched no row');
    if (sub.write && sub.unmapped !== null) {
      // D10-862 ①: platform and raw text only (no order / rights number, user or amount).
      logger.warn(
        {
          alert: REASON_SUB_UNMAPPED_ALERT,
          platform: order.platform,
          violation_type: sub.unmapped.raw,
          reason_sub: 'PUNISH_ORDER',
        },
        'violation text outside the sub-reason table; fallback sub-reason written',
      );
    }
    if (repriced) {
      await estimates.refresh(
        trx,
        { appId, orderId, attrAt: order.attr_at },
        { commissionFen: nNew },
      );
    }
    await insertRebateHistory(
      trx,
      { app_id: appId, order_id: orderId },
      [{ from: FROM_STATUS, event, to: step.to }],
      'system',
      now,
    );

    if (
      transition === 'R8' &&
      order.platform === 'jd' &&
      (cause === 'COMMISSION' || cause === 'PARTIAL_REFUND') &&
      nPositive === 0n &&
      booked.n > 0n
    ) {
      await registerJdReview(trx, order, key, rightsEventId, booked.n, nPositive);
    }

    // 11. close the WAIT_COMMISSION rights rows this event answers (BR-FUND-06), same transaction.
    await closeAnsweredRights(trx, command.ref, order, now);

    // 10. order.clawed_back on the same transaction, R8 and R9 (D10-467 ② / D10-474 ③): the order
    // key and each beneficiary's clawback in integer fen as a decimal string (payload 暂定, identity
    // B1-12s to confirm). A beneficiary whose clawback went to BAD_DEBT is not listed.
    await events.publish(trx, {
      appId,
      name: 'order.clawed_back',
      payload: {
        order_id: orderId,
        order_key: key,
        rights_event_id: rightsEventId,
        transition,
        // D10-817 ②: R9 carries the cause's reason too, the R9 sub_type of the table above.
        reason: transition === 'R8' ? r8Reason : subType,
        beneficiaries: plan.beneficiaries
          .filter((b) => b.delta_fen < 0n && b.posting === 'user_available')
          .map((b) => ({
            user_id: b.user_id,
            role: b.role,
            clawback_fen: String(subFen(0n, b.delta_fen)),
          })),
      },
    });
    logger.info(
      {
        app_id: appId,
        order_id: orderId,
        transition,
        rights_event_id: rightsEventId,
        booked_base_fen: String(plan.booked_after.booked_base_fen),
      },
      'order clawed back',
    );
    return {
      outcome: 'clawed_back',
      transition,
      orderKey: key,
      rightsEventId,
      bookedBaseFen: plan.booked_after.booked_base_fen,
      bookedNFen: plan.booked_after.booked_n_fen,
    };
  }

  /** R9b: archive only; one recon diff per sub-order and estimate value behind the switch. */
  async function archiveEstimate(
    trx: Transaction<DB>,
    order: OrderRow,
    key: string,
    estimate: bigint | null,
  ): Promise<ClawbackResult> {
    const booked = bookedOf(order);
    if (estimate === null)
      return { outcome: 'estimate_archived', orderKey: key, reconDiff: 'none' };
    const snapshot = await readSnapshotOf(trx, order);
    const { after_reserve_fen: base } = applyReserve(estimate, BigInt(snapshot.reserveBp));
    if (base === booked.base) {
      return { outcome: 'estimate_archived', orderKey: key, reconDiff: 'none' };
    }
    if (switchedOff(await configOn(trx).get(order.app_id, DIFF_SWITCH))) {
      return { outcome: 'estimate_archived', orderKey: key, reconDiff: 'disabled' };
    }
    const refId = `${key}#EST#${String(estimate)}`;
    await registerReconDiff(
      trx,
      {
        appId: order.app_id,
        type: 'estimate_changed_after_credit',
        source: 'R1',
        period: chinaMonth(clock.now()),
        refType: 'order',
        refId,
        expectedFen: booked.base,
        actualFen: base,
        diffFen: subFen(base, booked.base),
        dedupeKey: `estimate_changed_after_credit:${key}:${String(estimate)}`,
        resolution: null,
      },
      { clock },
    );
    logger.warn(
      {
        alert: ALERT_ESTIMATE,
        app_id: order.app_id,
        order_id: order.order_id,
        order_key: key,
        expected_fen: String(booked.base),
        actual_fen: String(base),
      },
      'estimated commission changed after credit (R9b): recon diff registered',
    );
    return { outcome: 'estimate_archived', orderKey: key, reconDiff: 'registered' };
  }

  /** BR-FUND-09 ②: a positive difference is a candidate to approve; the sync writes nothing. */
  function warnPositive(order: OrderRow, key: string, seq: number): void {
    // TODO(规划/11 §4.2): 入账后结算正差的候选生成与批准 — blocked on FU-SETTLE-ADJ-POSITIVE（D10-755，归 funds）
    logger.warn(
      {
        alert: ALERT_ADJUST_POSITIVE,
        app_id: order.app_id,
        order_id: order.order_id,
        order_key: key,
        seq,
      },
      'settlement record above the booked pair after credit: positive difference not written',
    );
  }

  /**
   * The union's new settlement amount on a CREDITED order as BR-FUND-09 / R10 (BR-FUND-08「联盟新的
   * 结算记录带来的变化按 BR-FUND-09 与迁移 R10 处理」, BR-CALC-23 (a)); one core, two callers.
   *
   * Both: R8 (the new commission's positive part 0, or base > 0 → 0) goes through apply (cause
   * COMMISSION). Otherwise users rows → balance rows → states (B2-04m lock flow), the plan from
   * planCommissionAdjustment({ event: 'settlement' }), and on the negative (immediate) route, in
   * this transaction: SETTLE_ADJUST vouchers (sub_type SETTLE_DIFF, keys `…:ADJ:{seq}`; a
   * beneficiary in deletion processing / done → BAD_DEBT), the booked pair with a CAS, one rebate
   * history row SETTLE_NEGATIVE_DIFF; rebate_status stays CREDITED and order.clawed_back is not
   * published (not a reverse event).
   *
   * answersRights false — B2-04zi, the ordinary sync path (BR-FUND-01「R9 与 R9b 的判定」→ R10): the
   * negative route also settles the obligations the plan names (BR-FUND-04 ⑫): a banned / deleted
   * beneficiary's open obligation → forfeited (closed_by R10) plus the forfeited event, a pending
   * positive difference without an open obligation → a new deferred one (opened_by R10); an open
   * obligation that stays is not touched. The positive route writes nothing and warns
   * (settle_adjust_positive_pending); an equal pair is no action.
   *
   * answersRights true — B2-04lb (D10-474 ②; BR-FUND-06「等联盟回传新佣金后按 R7/R9 处理并关闭」): the
   * order's rights success waits for the union (WAIT_COMMISSION). The negative route is R10
   * SETTLE_ADJUST exactly as on the ordinary path (BR-FUND-08 细则「…按结算调整（R10 SETTLE_ADJUST）处理，
   * 并在同一事务关闭该待佣金维权记录」), obligations included (B2-04zza, D10-781): forfeited / a new
   * deferred one opened_by R10 / kept with its pending amount recomputed from the new booked pair;
   * in the same transaction the WAIT_COMMISSION rows close, rights_pending is recomputed and the
   * CLAWBACK_NO_COMMISSION pending rows resolve. Only a positive difference still leaves the rows
   * waiting with an alert (FU-SETTLE-ADJ-POSITIVE).
   */
  async function settleDiff(
    trx: Transaction<DB>,
    order: OrderRow,
    key: string,
    settleFen: bigint,
    answersRights: boolean,
  ): Promise<ClawbackResult> {
    const { app_id: appId, order_id: orderId } = order;
    const booked = bookedOf(order);
    const snapshot = await readSnapshotOf(trx, order);
    const reserveBp = BigInt(snapshot.reserveBp);
    if (settleDirection(settleFen, booked, reserveBp) === 'zero') {
      return apply(trx, {
        appId,
        orderId,
        cause: 'COMMISSION',
        ref: { kind: 'commission' },
        newCommissionFen: settleFen,
        rightsDeductFen: null,
        // B2-04zzs (BR-FUND-08 细则 full-rights row, D10-1133 ④): the waiting rights success answered
        // by 0 takes the rights reason (Taobao REFUND / AFTER_SETTLE, others RIGHTS), not COMMISSION_ZERO.
        ...(answersRights ? reasonFields(answeredRightsReasonOf(order.platform)) : {}),
      });
    }
    const seq = await readLatestSettleSeq(trx, appId, orderId);
    if (seq === null) throw new Error('settlement clawback: settlement record vanished');
    const rightsEventId = `S${String(seq)}`;

    const userIds = [...new Set(snapshot.beneficiaries.map((b) => b.userId))].sort();
    const locked =
      userIds.length === 0 ? new Set<string>() : await gate.lockUsers(trx, { appId, userIds });
    const present = userIds.filter((id) => locked.has(id));
    for (const userId of present) {
      await ledger.openUserAccount(trx, { appId, userId });
    }
    const balances =
      present.length === 0 ? [] : await ledger.lockBalances(trx, { appId, userIds: present });
    const accounts = new Map(balances.map((row) => [row.user_id, row.account_id]));
    const states =
      present.length === 0
        ? new Map<string, CreditBeneficiaryState>()
        : await gate.readStates(trx, { appId, userIds: present });
    const stored = await getOrderNets(trx, { appId, orderKey: key });
    const nets = new Map(
      stored.beneficiaries.map((b) => [identity(b.beneficiary_user_id, b.role), b.net_fen]),
    );
    const obligations = new Map(
      (await readOpenObligations(trx, appId, orderId)).map((r) => [identity(r.user_id, r.role), r]),
    );
    const plan = planCommissionAdjustment({
      event: 'settlement',
      n_new_fen: settleFen,
      reserve_bp: reserveBp,
      booked_base_fen: booked.base,
      booked_n_fen: booked.n,
      platform_net_fen: stored.platform_net_fen,
      beneficiaries: beneficiariesOf(snapshot, states, nets, obligations),
    });
    const now = clock.now();
    if (!answersRights && plan.route === 'approval') {
      warnPositive(order, key, seq);
      return { outcome: 'skipped', reason: 'not_reverse' };
    }
    // A settlement-event plan is null / R8 / R10 only (never R9); R8 left through apply above and an
    // unexpected one throws below. Every negative-route outcome is written as R10 (D10-781).
    const unsupported = answersRights && answeredRightsWaits(plan);
    if (unsupported) {
      // TODO(规划/11 §4.2): 入账后维权等待中的结算正差候选 — blocked on FU-SETTLE-ADJ-POSITIVE（D10-474 ② 只裁定负差 R10；D10-760 ② 维持不变）
      logger.warn(
        {
          alert: ALERT_ADJUST_HELD,
          app_id: appId,
          order_id: orderId,
          order_key: key,
          rights_event_id: rightsEventId,
        },
        'settlement record answering a waiting rights record needs a candidate; left waiting',
      );
      return { outcome: 'wait_commission', orderKey: key, rightsEventId };
    }
    if (plan.transition === null) {
      if (answersRights) await closeAnsweredRights(trx, { kind: 'commission' }, order, now);
      return { outcome: 'no_change', orderKey: key, rightsEventId };
    }
    if (plan.transition !== 'R10' || plan.route !== 'immediate') {
      // R8 left through apply above and the positive route returned: anything else is a plan this
      // path must not post.
      throw new Error(
        `settlement clawback: unexpected settlement plan ${plan.transition}/${plan.route}`,
      );
    }
    const step = transitionOrderRebate(FROM_STATUS, 'SETTLE_NEGATIVE_DIFF');
    if (!step.ok || step.id !== 'R10' || step.to !== FROM_STATUS) {
      throw new Error('settlement clawback: SETTLE_NEGATIVE_DIFF is not a legal R10');
    }

    const base = { order_key: key, platform: order.platform, seq: String(seq) };
    for (const b of plan.beneficiaries) {
      if (b.delta_fen === 0n) continue;
      if (b.delta_fen > 0n) {
        // The negative route never pays out: a positive difference stays pending (BR-CALC-09).
        throw new Error('settlement clawback: positive beneficiary delta on the negative route');
      }
      const template = `SETTLE_ADJUST:SETTLE_DIFF:${b.posting === 'bad_debt' ? 'BAD_DEBT' : 'USER:DECREASE'}`;
      const params: BuildVoucherParams = {
        ...base,
        user_id: b.user_id,
        role: b.role,
        adjust_fen: subFen(0n, b.delta_fen),
      };
      const beneficiary = { userId: b.user_id, role: b.role as CreditRole };
      for (const built of buildVouchers(template, params)) {
        await ledger.post(
          trx,
          postingOf(appId, key, built, beneficiary, accounts, 'SETTLE_ADJUST'),
        );
      }
    }
    const delta = plan.platform_delta_fen;
    let platformVoucherId: string | null = null;
    if (delta !== 0n) {
      const template = `SETTLE_ADJUST:SETTLE_DIFF:PLATFORM:${delta < 0n ? 'DECREASE' : 'INCREASE'}`;
      const params: BuildVoucherParams = {
        ...base,
        adjust_fen: delta < 0n ? subFen(0n, delta) : delta,
      };
      platformVoucherId = await postPlatformVoucher(
        trx,
        appId,
        key,
        buildVouchers(template, params),
        accounts,
        'SETTLE_ADJUST',
      );
    }

    // BR-FUND-04 ⑫: obligations whose share this adjustment disposed of, same transaction, in both
    // modes (forfeited / opened as deferred by R10 / kept, its pending amount following booked). A
    // forfeit references the `{order_key}:PLATFORM:ADJ:{seq}` voucher above (B2-04zzb); platform
    // difference 0 → voucher_id null, closed_ref `S{seq}` is the reference.
    await settleObligations(
      trx,
      order,
      'R10',
      rightsEventId,
      plan.beneficiaries,
      obligations,
      platformVoucherId,
      now,
    );

    const written = await casClawbackOrder(trx, order, {
      to: step.to,
      booked_base_fen: plan.booked_after.booked_base_fen,
      booked_n_fen: plan.booked_after.booked_n_fen,
      at: now,
    });
    if (!written) throw new Error('settlement clawback: order CAS matched no row');
    await insertRebateHistory(
      trx,
      { app_id: appId, order_id: orderId },
      [{ from: FROM_STATUS, event: 'SETTLE_NEGATIVE_DIFF', to: step.to }],
      'system',
      now,
    );
    if (answersRights) await closeAnsweredRights(trx, { kind: 'commission' }, order, now);
    // BR-FUND-09 细则「补差负向时发站内信并附原因」(D10-773 B, D10-817 ①): order.settle_adjusted on the
    // same transaction as the SETTLE_ADJUST vouchers; a publish failure rolls the whole sync back.
    // Every beneficiary with a non-zero difference is listed (a BAD_DEBT one as bucket bad_debt);
    // the platform difference never is; with no such row it is still published, beneficiaries [].
    await events.publish(trx, {
      appId,
      name: 'order.settle_adjusted',
      payload: {
        order_id: orderId,
        order_key: key,
        settle_seq: seq,
        sub_type: 'SETTLE_DIFF',
        beneficiaries: plan.beneficiaries
          .filter((b) => b.delta_fen !== 0n)
          .map((b) => ({
            user_id: b.user_id,
            role: b.role,
            adjust_fen: String(b.delta_fen),
            bucket: b.posting === 'bad_debt' ? 'bad_debt' : 'user_available',
          })),
      },
    });
    logger.info(
      {
        app_id: appId,
        order_id: orderId,
        transition: 'R10',
        rights_event_id: rightsEventId,
        booked_base_fen: String(plan.booked_after.booked_base_fen),
      },
      answersRights
        ? 'waiting rights answered by a new settlement record (R10)'
        : 'settlement record below the booked pair after credit (R10)',
    );
    return {
      outcome: 'settle_adjusted',
      transition: 'R10',
      orderKey: key,
      rightsEventId,
      bookedBaseFen: plan.booked_after.booked_base_fen,
      bookedNFen: plan.booked_after.booked_n_fen,
    };
  }

  async function onUpdated(
    trx: Transaction<DB>,
    change: OrderUpdateChange,
    source: OrderStatusSource,
  ): Promise<ClawbackResult> {
    const appId = text(change.app_id, 'change.app_id');
    const orderId = text(change.order_id, 'change.order_id');
    const { order, key } = await lockAndRead(trx, appId, orderId);
    if (order.rebate_status !== FROM_STATUS) return { outcome: 'skipped', reason: 'not_credited' };
    const base = { appId, orderId, newCommissionFen: null, rightsDeductFen: null } as const;

    if (source.event === 'PLATFORM_INVALID' || change.to_status === 'INVALID') {
      return apply(trx, {
        ...base,
        cause: change.from_status === 'SETTLED' ? 'INVALID_AFTER_SETTLE' : 'PLATFORM_INVALID',
        ref: { kind: 'platform' },
        reasonSub: { fromPlatformStatus: change.from_status },
      });
    }
    if (source.event === 'PLATFORM_PUNISH') {
      return apply(trx, { ...base, cause: 'PUNISH', ref: { kind: 'platform' } });
    }
    if (source.event === 'PLATFORM_RIGHTS') {
      // The rights success entry is rights.record (B2-04l): this status signal has no record.
      return { outcome: 'skipped', reason: 'not_reverse' };
    }

    // B2-04zzf (D10-870): an increase over the baseline that this sync answered without a voucher
    // (positive skip, no change, jd alert_only, R9b, …) moves the baseline alone, on this same
    // transaction, so a rollback downstream takes it back with the sync. A clawback / R10 write moved
    // it in its own CAS; waiting for the union commission leaves it.
    const result = await routeSync(trx, change, order, key);
    if (refundQuantityIncreased(order) && baselineOnlyAfter(result)) {
      const fresh = await readRebateOrder(trx, { appId, orderId, attrAt: order.attr_at });
      if (fresh === undefined) throw new Error('settlement clawback: order not found for app');
      const ok = await casRefundBaseline(
        trx,
        { ...fresh, rebate_status: FROM_STATUS },
        clock.now(),
      );
      if (!ok) throw new Error('settlement clawback: refund baseline CAS matched no row');
    }
    return result;
  }

  /** onUpdated after the status signals: rights answer, R9 / R10 / R9b (lock held, CREDITED). */
  async function routeSync(
    trx: Transaction<DB>,
    change: OrderUpdateChange,
    order: OrderRow,
    key: string,
  ): Promise<ClawbackResult> {
    const { app_id: appId, order_id: orderId } = order;
    const base = { appId, orderId, newCommissionFen: null, rightsDeductFen: null } as const;

    // B2-04lb (D10-474 ②): a new settlement record answering a WAIT_COMMISSION rights record.
    // B2-04zp (BR-FUND-09): only the record that decides the amount answers it. A later API record
    // beside a STATEMENT leaves orders.settle_commission_fen where it was: the union's new commission
    // has not arrived, so a rights record received after that STATEMENT keeps waiting.
    if (change.settle_commission_fen !== null && order.settle_commission_fen !== null) {
      const recordAt = await settlements.latestDecidingRecordAt(trx, { appId, orderId });
      if (recordAt !== null && (await hasWaitingRightsBefore(trx, appId, orderId, recordAt))) {
        return settleDiff(trx, order, key, order.settle_commission_fen, true);
      }
    }

    // B2-04zi (BR-FUND-01「R9 与 R9b 的判定」, BR-FUND-08 ①): a new settlement record is the one this
    // sync wrote on this transaction and that decides orders.settle_commission_fen (re-read under
    // the lock above). A replayed report writes none; beside a STATEMENT an API record decides none.
    const newSeq =
      order.settle_commission_fen === null
        ? null
        : settlements.newDecidingSeq(trx, { appId, orderId });
    const newSettleFen = newSeq === null ? null : order.settle_commission_fen;

    const estChanged = change.est_after !== change.est_before;
    // B1-08zi（D10-814 ⑥）：京东的已退件数增加挂开关 orders.jd.refunded_quantity_r9_enabled（默认关）；
    // 关时不作为 R9 触发、不动钱，只写告警，其余判定照常（如同未增加）。其他平台照旧。
    const refundRoute = refundQuantityRoute(
      order,
      order.platform === 'jd' && refundQuantityIncreased(order)
        ? jdRefundR9Enabled(await configOn(trx).get(order.app_id, JD_REFUND_R9_SWITCH))
        : false,
    );
    if (refundRoute === 'alert_only') {
      logger.warn(
        {
          alert: ALERT_JD_REFUND_R9_OFF,
          app_id: order.app_id,
          order_id: order.order_id,
          order_key: key,
          platform: order.platform,
          refunded_quantity: order.refunded_quantity,
          refunded_quantity_at_credit: order.refunded_quantity_at_credit,
          refunded_quantity_r9_baseline: order.refunded_quantity_r9_baseline,
        },
        'jd refunded quantity above the R9 baseline; R9 switch off, no clawback',
      );
    }
    const refundIncreased = refundRoute === 'r9';
    const settled = change.settle_commission_fen !== null;
    const r9 =
      refundIncreased ||
      ((estChanged || newSeq !== null) && (await hasOrderRights(trx, appId, orderId)));
    if (r9) {
      // BR-FUND-01「R9 与 R9b 的判定」: never R9b, and R9 before R10. With a settlement record only
      // a new seq is ① — then N_new is the new settlement amount; without a new seq the estimate
      // does not count and N_new comes from ② or ③.
      if (newSeq !== null && newSettleFen !== null) {
        const snapshot = await readSnapshotOf(trx, order);
        const direction = settleDirection(
          newSettleFen,
          bookedOf(order),
          BigInt(snapshot.reserveBp),
        );
        if (direction === 'up') {
          // D10-760 ①: a clawback never pays out and R9 opens no obligation: above the booked pair
          // the record is a positive difference, left to the BR-FUND-09 ② candidate like on the
          // R10 path; equal is no change, lower is clawed back as R9 below.
          warnPositive(order, key, newSeq);
          return { outcome: 'skipped', reason: 'not_reverse' };
        }
      }
      const result = await apply(trx, {
        ...base,
        cause: 'PARTIAL_REFUND',
        ref: { kind: 'commission' },
        newCommissionFen: newSettleFen ?? (settled ? null : change.est_after),
        // B2-04zzs (BR-CALC-15, BR-FUND-08 细则「整单退款」, D10-1169 ③): refunded to a remaining
        // quantity of 0 → an R8 writes REFUND with no sub-reason; a partial refund keeps COMMISSION_ZERO.
        ...(remainingQuantityZero(order) ? reasonFields(WHOLE_REFUND_REASON) : {}),
      });
      // B2-04zzf（money r1 S2，编排 D10-918 ②）：联盟的新结算记录到了、R9 结果无变化时，等联盟佣金这一状态
      // 已被回应：同一事务按 R9 扣回出口的口径关闭（WAIT_COMMISSION 维权、rights_pending、
      // CLAWBACK_NO_COMMISSION 待处理），基线由 onUpdated 照旧推进。没有新结算记录的无变化不关。
      if (closesWaitOnNoChange(result, newSeq)) {
        await closeAnsweredRights(trx, { kind: 'commission' }, order, clock.now());
      }
      return result;
    }
    // R10 (BR-FUND-09): no refund increase, no rights record, a new settlement record. An estimate
    // changed by the same sync is only archived by orders: no R9b diff.
    if (newSettleFen !== null) return settleDiff(trx, order, key, newSettleFen, false);
    if (!estChanged) return { outcome: 'skipped', reason: 'not_reverse' };
    if (!settled) {
      if (change.est_after === null) return { outcome: 'skipped', reason: 'not_reverse' };
      // No settlement record: the estimate is the effective commission (①); only R8 is reverse.
      return apply(trx, {
        ...base,
        cause: 'COMMISSION',
        ref: { kind: 'commission' },
        newCommissionFen: change.est_after,
      });
    }
    return archiveEstimate(trx, order, key, change.est_after);
  }

  return Object.freeze({ apply, onUpdated });
}

/** B1-08zi：onUpdated 读到的已退件数事实（锁内重读的 orders 行）。 */
export interface RefundQuantityFacts {
  readonly platform: string;
  readonly refunded_quantity: number | null;
  readonly refunded_quantity_at_credit: number | null;
  /** B2-04zzf（D10-870）：最近一次对已退件数作出资金处置时的已退件数；缺失或空时回退到 at_credit。 */
  readonly refunded_quantity_r9_baseline?: number | null;
}

/** B2-04zzf（D10-870）：「已退件数增加」的比较基准 = COALESCE(r9_baseline, at_credit, 0)。 */
export function refundQuantityBaseline(order: Omit<RefundQuantityFacts, 'platform'>): number {
  return order.refunded_quantity_r9_baseline ?? order.refunded_quantity_at_credit ?? 0;
}

/** B2-04zzf（D10-870）：(refunded_quantity ?? 0) > 基准。 */
export function refundQuantityIncreased(order: Omit<RefundQuantityFacts, 'platform'>): boolean {
  return (order.refunded_quantity ?? 0) > refundQuantityBaseline(order);
}

/**
 * B2-04zzf（money r1 S2，编排 D10-918 ②）：R9 判定一路的结果是无变化，且本次同步带来了决定金额的新结算记录
 * （newSeq 非空）时，关闭等联盟佣金的待处理（同 R9 扣回出口的 closeAnsweredRights）；没有新结算记录的无变化
 * （如重放）不关，其他结果各自处理。
 */
export function closesWaitOnNoChange(result: ClawbackResult, newSeq: number | null): boolean {
  return result.outcome === 'no_change' && newSeq !== null;
}

/**
 * B2-04zzf（D10-870）：本次同步判出已退件数增加时，按结果决定是否另写一条只推基线的 CAS。扣回（R8 / R9）
 * 与 R10 已在自己的 casClawbackOrder 里推进（false）；等联盟佣金（BR-FUND-08 ③）不推进（false），下一条
 * 新结算记录仍走 R9；其余不写凭证的出口（R9 正差跳过、无变化、京东开关关后的 R9b / 跳过）只推基线（true）。
 */
export function baselineOnlyAfter(result: ClawbackResult): boolean {
  switch (result.outcome) {
    case 'no_change':
    case 'skipped':
    case 'estimate_archived':
      return true;
    case 'clawed_back':
    case 'settle_adjusted':
    case 'wait_commission':
      return false;
  }
}

/**
 * B1-08zi：已退件数这一项对 onUpdated 的作用。r9：按 R9 判定（「已退件数增加」成立）；alert_only：增加了但
 * 开关关，不作为 R9 触发、不动钱，只写告警事件，其余判定照常（如同未增加）；none：没有增加。
 */
export type RefundQuantityRoute = 'r9' | 'alert_only' | 'none';

/**
 * B1-08zi（D10-814 ⑥）：增加 = refundQuantityIncreased（B2-04zzf 起比 COALESCE(基线, at_credit, 0)）。只有 platform
 * jd 挂开关 orders.jd.refunded_quantity_r9_enabled：开 → r9，关 → alert_only；其他平台的增加照旧 r9。
 */
export function refundQuantityRoute(
  order: RefundQuantityFacts,
  jdR9Enabled: boolean,
): RefundQuantityRoute {
  if (!refundQuantityIncreased(order)) return 'none';
  if (order.platform !== 'jd') return 'r9';
  return jdR9Enabled ? 'r9' : 'alert_only';
}

/**
 * B1-08zi：orders.jd.refunded_quantity_r9_enabled 的读值（config.get 的返回）→ 是否开启。只有 JSON true 为开；
 * 未设置（undefined / null）与其他任何值都是关（默认关）。
 */
export function jdRefundR9Enabled(value: unknown): boolean {
  return value === true;
}
