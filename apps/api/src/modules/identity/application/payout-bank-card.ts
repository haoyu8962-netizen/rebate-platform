// The bank-card branch of PUT /v1/me/payout-account (规划/08 BR-WDR-02 ⑥ ⑦ and 细则「核验次数上限」,
// BR-WDR-01, BR-ID-31; task B1-13f §9.2 #2, #3, #5–#9, §9.3). Runs as the handler of the claim
// transaction `trx` of idempotency.executeInTransaction (inside withStepUp, so stage ⑫ and ⑨ were
// judged in the claim's post-miss checks before anything here, and the claim itself answered a
// second request of the same key with 40901 or its stored result — 08's「① 重查幂等键」).
//
// (a) Local checks, no lock, no write: withdraw.payout_methods without bank_card → 20001
//     fields=[payout_method]; the card number without spaces / hyphens must be 12–19 digits with
//     Luhn → 20001 fields=[card_no]; no card BIN port or no verifier assembled (staging / prod
//     today) → 50301; the BIN must be a recognised debit card → 20001 fields=[card_no] (a BIN
//     lookup that fails → 50301). Nothing is reserved for any of them.
// (b) The reservation: its own short transaction (db.transaction(), never trx, which must not lock
//     the users row before the vendor call), users row FOR NO KEY UPDATE (the save's lock), then
//     in order: ⓪ bank_card blocklist 44001 (read on this transaction's connection; the hit is
//     owed, see「Owed writes」), 30304, ① 30307,
//     ② 30308, the same account as the current one (200 with it, nothing written), ④ 30303
//     change_limit (payoutAccountChecks); the
//     record bound to this Idempotency-Key (「同一个键再次提交」): first its request fingerprint must
//     be this request's — the key resubmitted with another card (or under another real-name
//     record) is another request: 20901, nothing taken over, queried, reserved or saved (an
//     earlier 50401 left the key without a stored result, so the claim could not compare bodies);
//     then reserved → 40901, a reserved row whose lease ran out taken over to unknown first;
//     unknown → 40901; matched → save, whatever its age; mismatched → 30307;
//     expired_unresolved → 50401; never a new record for the key;
//     else the latest record of the request fingerprint (`${realname id}:${bank_card_hmac}`,
//     「同一账号再次提交」: reserved within its lease → 40901; reserved past it → taken over, then
//     rechecked; unknown → rechecked; matched within the reuse period → save without a vendor call
//     or quota); else a new verification: today's (+08:00) records that are not released against
//     withdraw.payout_account_verify_per_day → 30303 payout_account_verify_limit, or a reserved
//     record (new vendor_request_id) — then commit, which releases the lock. A partial unique
//     index violation of the insert → 40901.
// (c) The vendor call (verify, or the recheck query by the original vendor_request_id) runs after
//     that commit, outside every lock, bounded by VENDOR_CALL_TIMEOUT_MS; no answer = unknown.
// (d) Results (「落结果」, 9.2 #3 (d)): match → saveBankCard in trx (the save's own lock and
//     rereads); a 0 / 3xxxx answer (stored with the key) moves the record to matched in trx, so
//     record, account and the key's result commit together; any other answer (trx rolls back)
//     leaves matched owed. Mismatch → in trx: users lock, record to mismatched, 30307 (stored).
//     No answer to verify → unknown owed, 50401 (not stored). Recheck: match / mismatch as above;
//     not_found → the record becomes expired_unresolved and the request starts a new verification
//     (b); still unknown → 40901, or past the recheck deadline expired_unresolved (alarm line) and
//     a new verification. Every record write is a CAS (payout-account-verify-attempts.ts). Quota is
//     never refunded.
//
// Owed writes: what must be kept however the claim ends is noted in the request's OwedWrites the
// moment it is known, and written by settlingOwed after the claim's transaction ended and gave its
// connection back, before the answer is sent:
// - the result of the verification record (BR-WDR-02 细则「核验结果与保存分开」): the vendor's match
//   or mismatch, from verify or from the recheck, and the unknown of a verify without an answer.
//   It is skipped only when trx itself moved the record and the claim committed. A claim that
//   failed anywhere after the answer (the save, the record, the key's result, the commit, or a
//   commit of unknown outcome) leaves it to this write: a CAS on that one record, which does
//   nothing once the claim turns out to have committed or another writer has ended the record. It
//   touches neither payout_accounts nor the key: the record's own key sent again finds the answer
//   (matched → save, mismatched → 30307) without a second verification, any other key as in (b).
//   If it fails, one warning is logged, the request keeps its own outcome and the record is left to
//   B1-13g's recheck.
//   Whoever writes it and however late, resolved_at is the instant the vendor's match or mismatch
//   arrived (得到结果的时刻), read from the Clock once, right after the call: the reuse period runs
//   from there, not from the end of a lock wait or of a failed claim. An unknown has no answer to
//   date: its unknown_at is the instant the record becomes unknown, so the write reads the Clock.
//   One answer is not owed by itself: the mismatch of a recheck. The record rechecked is always
//   another key's (this key's own record is answered in (b) without a query), and a mismatched
//   record is not reused, so writing it alone would make this key, sent again, pay for a new
//   verification or meet the daily limit. Only the claim that stores this key's 30307 writes it;
//   when that claim does not commit, the record stays unknown: the key sent again asks for the
//   result once more by the original vendor_request_id and answers 30307, with no new record and no
//   quota taken, and the background recheck ends the record if the key never comes back. It is owed
//   only once trx found the account in deletion or closed under its users row lock (「Account deletion」): after a
//   10007 this key is kept with the record first (next item), so it finds the mismatch without
//   paying again; after a 10002 the account sends no key again.
// - this key, when its request used another key's record and was refused with 10007: kept with that
//   record's id (infra/payout-verify-answer-keys.ts) before the record's result, so that there is
//   no moment with the answer but not the key. The 30 days without a new verification are owed to a
//   key answered 10007 (BR-WDR-02 细则「核验记录是另一个键留下的」), so 10007 is answered only once
//   the key is kept: when it cannot be, one warning is logged and the request fails (50001); it was
//   not answered, and the key sent again is refused at stage ⑥ until the deletion is withdrawn. A
//   match is written all the same (「落结果时账号已进入注销」: the record becomes matched), a mismatch
//   is not: the record stays unknown, asked for again without paying.
// - the blocklist hit of a 44001 (BR-ID-36), once per refusal, also when the reservation judged it
//   and then failed to commit. If it fails, a request answered 44001 fails (50001); a request that
//   already failed keeps its own error and one warning is logged.
// The result and the hit are each written by a short transaction of its own that waits a bounded
// time for a lock (OWED_LOCK_TIMEOUT; the hit's in risk's blocklist.ts): the database may still hold
// the row locks of a claim whose connection only this side knows to be gone. Running out of it is a
// failure of that write, as above.
//
// Known gap (9.2 #4, 9.3): the claim transaction holds the key for the whole call, so an abandon
// during the vendor call gets 40901 instead of BR-ID-10's "abandon wins, the request rolls back
// with 20903"; recorded for the planning sync, not worked around here.
//
// Real-name corrections (B1-27a; BR-ID-25 细则「实名更正」, task §9 ④): a correction overwrites the
// realname row in place (same id), so the fingerprint alone cannot tell a record verified against
// the old identity from one of the new. Every record path — the key's own record (matched saves
// whatever its age), the fingerprint's latest record (reserved / unknown rechecked, matched
// reused) — therefore only accepts records reserved at or after the identity's lower bound
// (recordsFrom / recordedSince): the row's verified_at, which a correction sets to its instant,
// once the row was rewritten after its insert (row_version > 0: a correction, or a verification
// after a failed attempt, before which no record of the row can exist); a row verified on insert
// and never rewritten has had one identity only, so every record of its id is that identity's.
// The key's own older record is another request (20901); an older latest record, or an older one of
// another key that this key used, is as if there were none (a new paid verification of the new
// identity).
// Those checks run in the reservation, so a correction landing after it (typically during the
// vendor call, outside every lock) is judged by saveBankCard under the users row lock, against the
// record's reserved_at (B1-27l): such a record stays what the vendor answered (matched, owed: the
// 40901 is not stored and the claim rolls back), nothing is bound, and the answer is 40901.
//
// Account deletion (BR-ID-27; payout-account.ts「Account deletion」): the stage is read again under
// every users row lock taken here. In the reservation it comes before the digest, any record and
// the quota, so an account in deletion is refused (10007) before a paid call; only the end of an
// unknown record already rechecked is still written. After a vendor answer the record keeps that
// answer (matched or mismatched, owed: a 10007 is not stored and the claim rolls back).
// An account merged meanwhile (BR-ID-06) is refused at the same points with 10002.
// The reservation gives its lock back before its answer is stored, so an answer the key keeps is
// judged once more under the lock of the claim, the transaction that stores it (answered): that
// lock is taken after the reservation committed and nothing needs a second connection after it.
// Once the deletion is withdrawn the same key is answered by the record it used, not by a new
// verification (BR-WDR-02「同一个键再次提交」). A key that reserved the record is found by it; one that
// rechecked or reused another key's record is kept with that record (「Owed writes」), and from then
// on the reservation answers the key by that record — only for the same card and real-name record,
// and for 30 days from the latest 10007 given to a request that used it: anything else is a new
// request, never 20901 (BR-WDR-02 细则「核验记录是另一个键留下的」). What was kept is read before
// anything is reserved, and once more when the card's latest record is a mismatch and a new
// verification would follow: unreadable → 50301, nothing called. A key that could not be kept (its
// request failed) finds the record by the fingerprint only, as any other key: matched within its
// reuse period; left unknown by a mismatch, it is asked for once more by the original
// vendor_request_id, unless the
// background recheck ended it first.
//
// Re-verification (B1-02zq; BR-WDR-01 细则「位置与返回码」): createPayoutAccountChange judges the gate
// of reverify-gate.ts first, for both methods: the claim's post-miss checks judged the step-up token
// before the handler, and nothing is read, reserved or written after a 10010.
//
// Business digest (B1-02zzzb; BR-ID-08 细则「绑定业务摘要」): the command's stepUpSummary (the
// payout_account_change token's digest, see payout-account.ts) is compared under the users row
// lock of every reservation pass, before ⓪ and before any record, quota or vendor call — a token
// for another card or method, a WeChat digest or none → 10003, nothing reserved, verified or
// saved — and again by saveBankCard under its own lock.
//
// Connections: the claim holds one pooled connection for the whole request, and the reservation
// takes a second one beside it, because it must commit on its own before the vendor call. Two rules:
// - requests are admitted before the claim opens and keep their slot until the owed writes are
//   done (bankCardAdmission, bank-card-admission.ts);
// - no second connection is taken while the claim holds the users row lock: the reservation runs
//   before the save, the owed writes after the claim, one at a time and on one connection.
//
// Invariant: a record's answer only ever binds the card it verified. saveMatched and mismatched
// refuse (throw) a record whose fingerprint is not this request's; every path that reaches them
// has compared it already (the key's record above; the fingerprint's records by construction).
//
// Nothing logs or returns the card number, the HMAC, the fingerprint, the name or the ID number;
// a vendor error is never logged or rethrown.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for types, `.ts`
// relative imports, no decorators.
import type { DB } from '@couli/db';
import {
  accountingDate,
  isValidBankCardNo,
  normalizeBankCardNo,
  normalizePersonName,
} from '@couli/domain';
import { sql, type Kysely, type Transaction } from 'kysely';
import { newUuidV7, type Clock, type FieldCrypto, type RootLogger } from '../../platform/index.ts';
import type { BlocklistService } from '../../risk/index.ts';
import type { PayoutVerifyAnswerKeys } from '../infra/payout-verify-answer-keys.ts';
import { REALNAME_CONTEXT } from '../infra/realname-reader.ts';
import type { BankCardVerifierPort, CardBinPort } from '../ports/bank-card-verifier.ts';
import type { ReverifyGate, ReverifyRefusal } from './reverify-gate.ts';
import {
  ATTEMPT_PREDATES_CORRECTION,
  BANK_CARD_CONTEXT,
  CHANGE_LIMIT_KEY,
  PAYOUT_METHODS_KEY,
  changeLimit,
  createPayoutAccountService,
  lockPayoutUser,
  payoutAccountChecks,
  payoutInDeletion,
  payoutMethods,
  project,
  readConfig,
  STEP_UP_MISMATCH,
  stepUpBindsAccount,
  type PayoutAccountConfigPort,
  type PayoutAccountRefusal,
  type PayoutAccountService,
  type PayoutAccountSubject,
  type SaveAlipayCommand,
  type SaveAlipayResult,
  type SaveBankCardResult,
} from './payout-account.ts';
import {
  RESERVATION_CONFLICTS,
  VENDOR_CALL_TIMEOUT_MS,
  VERIFY_CONFIG_KEYS,
  attemptById,
  attemptByKey,
  callVendor,
  insertReservation,
  latestAttempt,
  leaseExpired,
  logExpired,
  occupiedToday,
  queryAttempt,
  recheckDue,
  recordedSince,
  reusable,
  settleAttempt,
  transitionAttempt,
  verifySettings,
  type VerifyAttempt,
  type VerifySettings,
} from './payout-account-verify-attempts.ts';

/** Trusted identity from the token; card number and payee name as submitted. */
export interface BankCardSubmitCommand extends PayoutAccountSubject {
  readonly cardNo: string;
  readonly payeeName: string;
  /** The request's Idempotency-Key (validated by the claim), bound to the record it reserves. */
  readonly idempotencyKey: string;
  /** B1-02zzzb: the step_up_token's digest (null: none, never matches; file header). */
  readonly stepUpSummary: string | null;
}

export type BankCardSubmitResult =
  | SaveBankCardResult
  | { readonly code: 30303; readonly data: { readonly reason: 'payout_account_verify_limit' } }
  | { readonly code: 20901 | 40901 | 50301 | 50401 };

export interface BankCardBindingOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly crypto: FieldCrypto;
  readonly logger: RootLogger;
  readonly blocklist: Pick<BlocklistService, 'check'>;
  readonly accounts: Pick<PayoutAccountService, 'saveBankCard'>;
  readonly cardBin: CardBinPort | null;
  readonly verifier: BankCardVerifierPort | null;
  readonly config?: PayoutAccountConfigPort;
  /**
   * Stage ⑥ again under the users row lock (file header「Account deletion」). createPayoutAccountChange
   * always supplies it; without it only saveBankCard judges the stage.
   */
  readonly inDeletion?: typeof payoutInDeletion;
  /**
   * The keys refused after using another key's record (file header「Account deletion」). Absent: no
   * key is kept, as when the store cannot be written.
   */
  readonly recheckedKeys?: PayoutVerifyAnswerKeys;
  /** Single vendor call deadline; VENDOR_CALL_TIMEOUT_MS unless a unit test shortens it. */
  readonly vendorTimeoutMs?: number;
}

/**
 * What one request must still write once its claim's transaction ended (file header「Owed writes」):
 * created empty by settlingOwed, filled while the claim runs.
 */
export interface OwedWrites {
  /**
   * The result of the record this request verified, or the match of the one it rechecked, noted
   * when it became known; a recheck's mismatch only for an account in deletion or closed (file
   * header).
   */
  result?: {
    readonly attempt: VerifyAttempt;
    readonly to: 'matched' | 'mismatched' | 'unknown';
    /** When the vendor's match or mismatch arrived; null for unknown (no answer). */
    readonly answeredAt: Date | null;
    /** The claim's transaction moved the record too, with a result stored with the key. */
    inClaim: boolean;
  };
  /**
   * Another key's record used by a request refused with 10007: keeps this key with it, before
   * `result` is written. False: it could not be, and a mismatch of that record is not written.
   */
  key?: () => Promise<boolean>;
  /** The blocklist hit this request was refused for. */
  hit?: { readonly userId: string; readonly write: () => Promise<void> };
}

/** Notes the hit of a result that is a 44001. */
function oweHit(
  owed: OwedWrites,
  userId: string,
  result: { readonly code: unknown; readonly record?: () => Promise<void> },
): void {
  if (result.code === 44001 && result.record !== undefined)
    owed.hit = { userId, write: result.record };
}

export interface BankCardBinding {
  submit(
    trx: Transaction<DB>,
    command: BankCardSubmitCommand,
    owed: OwedWrites,
  ): Promise<BankCardSubmitResult>;
}

/** The verified real name the three elements use, with the instant it was (last) verified. */
interface VerifiedIdentity {
  readonly id: string;
  readonly name: string;
  readonly id_no: string;
  /** The earliest reserved_at of a record of this identity (null: any, see the file header). */
  readonly records_from: Date | null;
}

/**
 * The verified record's id (part of the fingerprint), decrypted name and ID number (only to the
 * vendor port, in memory) and the records' lower bound (file header); null unless verified.
 */
async function verifiedIdentity(
  handle: Kysely<DB>,
  crypto: FieldCrypto,
  subject: { readonly app_id: string; readonly user_id: string },
): Promise<VerifiedIdentity | null> {
  const row = await handle
    .withSchema('app')
    .selectFrom('realname')
    .select(['id', 'name_cipher', 'id_no_cipher', 'verified_at', 'row_version'])
    .where('app_id', '=', subject.app_id)
    .where('user_id', '=', subject.user_id)
    .where('status', '=', 'verified')
    .executeTakeFirst();
  if (row === undefined) return null;
  // realname_verified_check guarantees these on a verified row.
  if (row.name_cipher === null || row.id_no_cipher === null || !(row.verified_at instanceof Date)) {
    throw new Error('identity: incomplete verified realname record');
  }
  return {
    id: row.id,
    name: crypto.decrypt(Buffer.from(row.name_cipher).toString('utf8'), REALNAME_CONTEXT.name),
    id_no: crypto.decrypt(Buffer.from(row.id_no_cipher).toString('utf8'), REALNAME_CONTEXT.idNo),
    records_from: row.row_version > 0 ? row.verified_at : null,
  };
}

/** What the reservation decided (b); `fingerprint` is this request's (realname id + card). */
type Step =
  | {
      readonly kind: 'answer';
      readonly result: BankCardSubmitResult;
      /** The record the answer was taken from. */
      readonly attempt?: VerifyAttempt;
    }
  | { readonly kind: 'save'; readonly attempt: VerifyAttempt; readonly fingerprint: string }
  | { readonly kind: 'recheck'; readonly attempt: VerifyAttempt; readonly fingerprint: string }
  /** A mismatch is on record and what this key is kept with was read before the lock: read again. */
  | { readonly kind: 'reread' }
  | {
      readonly kind: 'verify';
      readonly attempt: VerifyAttempt;
      readonly fingerprint: string;
      readonly name: string;
      readonly idNo: string;
    };

/** An unknown record to end before the next reservation pass (not_found, or past its deadline). */
interface Expiry {
  readonly attempt: VerifyAttempt;
  readonly alarm: boolean;
}

/** A reservation pass is repeated at most this often (not_found / deadline → new verification). */
const MAX_PASSES = 3;
const RESERVE_SAVEPOINT = sql.raw('identity_payout_verify_reserve');
/** Longest wait for a row lock when a record's result is written alone (transaction-local). */
const OWED_LOCK_TIMEOUT = '2s';

const BUSY = { code: 40901 } as const;
/** The key's record verified another card or real name: the platform's 20901 (key, other body). */
const KEY_REUSED = { code: 20901 } as const;
const UNAVAILABLE = { code: 50301 } as const;
const OUTCOME_UNKNOWN = { code: 50401 } as const;
const MISMATCH = { code: 30307 } as const;
/** The record status of a vendor answer. */
const RESULT_OF = { match: 'matched', mismatch: 'mismatched', unknown: 'unknown' } as const;

function refusal(result: PayoutAccountRefusal): Step {
  return { kind: 'answer', result };
}

function stored(code: number): boolean {
  return code === 0 || (code >= 30000 && code <= 39999);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    typeof error.constraint === 'string' &&
    RESERVATION_CONFLICTS.has(error.constraint)
  );
}

export function createBankCardBinding(options: BankCardBindingOptions): BankCardBinding {
  const { db, clock, crypto, logger, blocklist, accounts, cardBin, verifier, inDeletion } = options;
  const timeoutMs = options.vendorTimeoutMs ?? VENDOR_CALL_TIMEOUT_MS;
  const deps = { clock, crypto, blocklist };
  const { recheckedKeys } = options;

  interface Request {
    readonly subject: PayoutAccountSubject;
    readonly command: BankCardSubmitCommand;
    readonly cardNo: string;
    readonly hmac: string;
    readonly payeeName: string;
    readonly limit: number;
    readonly settings: VerifySettings;
    readonly bank: { readonly bank_name: string; readonly bin: string };
    /** The other key's record this key's request used before (recheckedKeys). */
    readonly recheckedId: string | null;
    /** recheckedId was read after a reservation had seen the card's mismatch. */
    readonly reread: boolean;
  }

  /** The other key's record this key used before, read again; it is the same user's by its row. */
  async function recheckedAttempt(
    handle: Kysely<DB>,
    { subject, recheckedId }: Request,
  ): Promise<VerifyAttempt | undefined> {
    if (recheckedId === null) return undefined;
    const attempt = await attemptById(handle, { appId: subject.appId, id: recheckedId });
    return attempt?.user_id === subject.userId ? attempt : undefined;
  }

  /**
   * After a 10007: the key is owed the record it used, unless the record already names the key. The
   * write answers false when the key could not be kept, so it would not find the record again.
   */
  function oweKey(
    owed: OwedWrites,
    { subject, command }: Request,
    attempt: VerifyAttempt,
    refused: BankCardSubmitResult,
  ): void {
    if (refused.code !== 10007 || attempt.idempotency_key === command.idempotencyKey) return;
    owed.key = async () => {
      if (recheckedKeys === undefined) return false;
      try {
        await recheckedKeys.remember(subject, command.idempotencyKey, attempt.id);
        return true;
      } catch {
        logger.warn(
          { user_id: attempt.user_id, vendor_request_id: attempt.vendor_request_id },
          'payout_account_rechecked_key_not_kept',
        );
        return false;
      }
    };
  }

  /**
   * The reservation's answer, on the claim: one the key keeps is given only after the account was
   * judged again under the claim's own users row lock (file header「Account deletion」). Refused
   * there, a key that used another key's record is owed it anew, as after a save.
   */
  async function answered(
    trx: Transaction<DB>,
    request: Request,
    { result, attempt }: Extract<Step, { readonly kind: 'answer' }>,
    owed: OwedWrites,
  ): Promise<BankCardSubmitResult> {
    if (inDeletion === undefined || !stored(result.code)) return result;
    const handle = trx.withSchema('app');
    await lockPayoutUser(handle, request.subject);
    const closing = await inDeletion(handle, request.subject);
    if (closing === null) return result;
    if (attempt !== undefined) oweKey(owed, request, attempt, closing);
    return closing;
  }

  /** (b): one pass of the reservation critical section in its own short transaction. */
  async function reserve(
    request: Request,
    expiry: Expiry | undefined,
    owed: OwedWrites,
  ): Promise<Step> {
    const { subject, command, settings } = request;
    const owner = { appId: subject.appId, userId: subject.userId };
    return db.transaction().execute(async (tx) => {
      const handle = tx.withSchema('app');
      const user = await lockPayoutUser(handle, subject);
      const now = clock.now();
      // Only after a first pass, so the digest below matched already.
      if (expiry !== undefined) {
        // Conditional: a recheck that landed meanwhile (background or another request) wins.
        const ended = await transitionAttempt(handle, expiry.attempt, 'expired_unresolved', now);
        if (ended !== undefined && expiry.alarm) logExpired(logger, ended);
      }
      const closing = (await inDeletion?.(handle, subject)) ?? null;
      if (closing !== null) return { kind: 'answer', result: closing };
      // B1-02zzzb: the token's digest inside the lock, before ⓪ (file header).
      if (!stepUpBindsAccount(command.stepUpSummary, { method: 'bank_card', hmac: request.hmac })) {
        return { kind: 'answer', result: STEP_UP_MISMATCH };
      }

      const checks = await payoutAccountChecks(
        handle,
        deps,
        subject,
        user,
        { method: 'bank_card', hmac: request.hmac, payeeName: request.payeeName },
        request.limit,
        (h) => verifiedIdentity(h, crypto, { app_id: owner.appId, user_id: owner.userId }),
      );
      if (checks.kind === 'refused') {
        // Noted here, not from the answer: this commit may still fail.
        oweHit(owed, subject.userId, checks.result);
        return refusal(checks.result);
      }
      if (checks.kind === 'same') {
        const data = project(checks.current, crypto, checks.remaining);
        if (data.payout_method !== 'bank_card') throw new Error('identity: not a bank card');
        return { kind: 'answer', result: { code: 0, data } };
      }

      // 「同一个键再次提交」: the key's own record, whatever its status; never a second one. It is
      // reused only for the very card and real-name record it verified: the key sent again with
      // another card is another request (20901), whatever the record's status. Another key's
      // record that this key used answers it on the same terms; past them it is not there.
      const fingerprint = `${checks.realname.id}:${request.hmac}`;
      // Only records of the current identity (see the file header: real-name corrections).
      const since = checks.realname.records_from;
      const sameRequest = (attempt: VerifyAttempt) =>
        attempt.request_fingerprint === fingerprint && recordedSince(attempt, since);
      let own = await attemptByKey(handle, owner, command.idempotencyKey);
      if (own !== undefined && !sameRequest(own)) return { kind: 'answer', result: KEY_REUSED };
      if (own === undefined) {
        const rechecked = await recheckedAttempt(handle, request);
        if (rechecked !== undefined && sameRequest(rechecked)) own = rechecked;
      }
      if (own !== undefined) {
        switch (own.status) {
          case 'reserved':
            if (leaseExpired(own, now, settings.inflightSeconds)) {
              await transitionAttempt(handle, own, 'unknown', now);
            }
            return { kind: 'answer', result: BUSY };
          case 'unknown':
            return { kind: 'answer', result: BUSY };
          case 'matched':
            return { kind: 'save', attempt: own, fingerprint };
          case 'mismatched':
            return { kind: 'answer', result: MISMATCH, attempt: own };
          default:
            // expired_unresolved (released is never written): the key stays undecided.
            return { kind: 'answer', result: OUTCOME_UNKNOWN };
        }
      }

      // 「同一账号再次提交」: the fingerprint's latest record (so of this very card).
      const found = await latestAttempt(handle, owner, fingerprint);
      const latest = found !== undefined && recordedSince(found, since) ? found : undefined;
      if (latest?.status === 'reserved') {
        if (!leaseExpired(latest, now, settings.inflightSeconds)) {
          return { kind: 'answer', result: BUSY };
        }
        const taken = await transitionAttempt(handle, latest, 'unknown', now);
        return taken === undefined
          ? { kind: 'answer', result: BUSY }
          : { kind: 'recheck', attempt: taken, fingerprint };
      }
      if (latest?.status === 'unknown') return { kind: 'recheck', attempt: latest, fingerprint };
      if (latest !== undefined && reusable(latest, now, settings.reuseHours)) {
        return { kind: 'save', attempt: latest, fingerprint };
      }

      // A key is kept with a mismatched record before the record says so (「Owed writes」): read once
      // more now that it does, or this key could pay again for the answer it was owed meanwhile.
      if (latest?.status === 'mismatched' && !request.reread && recheckedKeys !== undefined) {
        return { kind: 'reread' };
      }

      // A new paid verification: reserve one of today's quota first.
      const verifyDate = accountingDate(now);
      if ((await occupiedToday(handle, owner, verifyDate)) >= settings.perDay) {
        return {
          kind: 'answer',
          result: { code: 30303, data: { reason: 'payout_account_verify_limit' } },
        };
      }
      await sql`SAVEPOINT ${RESERVE_SAVEPOINT}`.execute(handle);
      try {
        const attempt = await insertReservation(handle, {
          ...owner,
          id: newUuidV7(now),
          verifyDate,
          vendorRequestId: newUuidV7(now),
          fingerprint,
          idempotencyKey: command.idempotencyKey,
          now,
        });
        await sql`RELEASE SAVEPOINT ${RESERVE_SAVEPOINT}`.execute(handle);
        return {
          kind: 'verify',
          attempt,
          fingerprint,
          name: checks.realname.name,
          idNo: checks.realname.id_no,
        };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // A reservation the users lock could not see (defence in depth): in flight.
        await sql`ROLLBACK TO SAVEPOINT ${RESERVE_SAVEPOINT}`.execute(handle);
        await sql`RELEASE SAVEPOINT ${RESERVE_SAVEPOINT}`.execute(handle);
        return { kind: 'answer', result: BUSY };
      }
    });
  }

  /** The invariant of the file header: never apply a record to a card it did not verify. */
  function assertOwnCard(attempt: VerifyAttempt, fingerprint: string): void {
    if (attempt.request_fingerprint !== fingerprint) {
      throw new Error('identity: verification record of another card or real name');
    }
  }

  /** The record's move in trx, under a result stored with the key; false: another writer ended it. */
  async function settleInClaim(
    trx: Transaction<DB>,
    attempt: VerifyAttempt,
    to: 'matched' | 'mismatched',
    answeredAt: Date,
    owed: OwedWrites,
  ): Promise<boolean> {
    if (!(await settleAttempt(trx, attempt, to, answeredAt))) return false;
    if (owed.result !== undefined) owed.result.inClaim = true;
    return true;
  }

  /**
   * (d) match: save in trx; the record follows the key's result (or is owed when not stored).
   * `answeredAt`: when this request's vendor call was answered; null when the record was matched
   * already.
   */
  async function saveMatched(
    trx: Transaction<DB>,
    request: Request,
    attempt: VerifyAttempt,
    fingerprint: string,
    answeredAt: Date | null,
    owed: OwedWrites,
  ): Promise<BankCardSubmitResult> {
    assertOwnCard(attempt, fingerprint);
    const result = await accounts.saveBankCard(trx, {
      appId: request.subject.appId,
      userId: request.subject.userId,
      cardNo: request.cardNo,
      payeeName: request.command.payeeName,
      bankName: request.bank.bank_name,
      cardBin: request.bank.bin,
      attemptReservedAt: attempt.reserved_at,
      stepUpSummary: request.command.stepUpSummary,
    });
    oweHit(owed, request.subject.userId, result);
    // The vendor did answer, for the old identity; the 40901 is not stored.
    if (result.code === ATTEMPT_PREDATES_CORRECTION.code) return BUSY;
    oweKey(owed, request, attempt, result);
    if (answeredAt === null || !stored(result.code)) return result;
    // The record leaves reserved / unknown with the account and the key's result; ended otherwise
    // by another writer: no binding on it (trx rolls back).
    return (await settleInClaim(trx, attempt, 'matched', answeredAt, owed)) ? result : BUSY;
  }

  /**
   * (d) mismatch: users lock, record to mismatched, 30307 stored with the key; for an account in
   * deletion or closed (10007 / 10002, not stored) the record is owed, a recheck's too.
   */
  async function mismatched(
    trx: Transaction<DB>,
    request: Request,
    attempt: VerifyAttempt,
    fingerprint: string,
    answeredAt: Date,
    owed: OwedWrites,
  ): Promise<BankCardSubmitResult> {
    assertOwnCard(attempt, fingerprint);
    const handle = trx.withSchema('app');
    await lockPayoutUser(handle, request.subject);
    const closing = (await inDeletion?.(handle, request.subject)) ?? null;
    if (closing !== null) {
      owed.result = { attempt, to: 'mismatched', answeredAt, inClaim: false };
      oweKey(owed, request, attempt, closing);
      return closing;
    }
    return (await settleInClaim(trx, attempt, 'mismatched', answeredAt, owed)) ? MISMATCH : BUSY;
  }

  async function verifyOutcome(
    port: BankCardVerifierPort,
    attempt: VerifyAttempt,
    input: { readonly name: string; readonly idNo: string; readonly cardNo: string },
  ): Promise<'match' | 'mismatch' | 'unknown'> {
    const result = await callVendor(
      () =>
        port.verify({
          vendor_request_id: attempt.vendor_request_id,
          name: input.name,
          id_no: input.idNo,
          card_no: input.cardNo,
        }),
      timeoutMs,
    );
    if ('failure' in result) {
      logger.warn(
        {
          user_id: attempt.user_id,
          vendor_request_id: attempt.vendor_request_id,
          failure: result.failure,
        },
        'payout_account_verify_failed',
      );
      return 'unknown';
    }
    const value: unknown = result.value;
    if (value === 'match' || value === 'mismatch') return value;
    logger.warn(
      { user_id: attempt.user_id, vendor_request_id: attempt.vendor_request_id },
      'payout_account_verify_unexpected',
    );
    return 'unknown';
  }

  return Object.freeze({
    async submit(
      transaction: Transaction<DB>,
      command: BankCardSubmitCommand,
      owed: OwedWrites,
    ): Promise<BankCardSubmitResult> {
      const trx = transaction.withSchema('app');
      const subject: PayoutAccountSubject = { appId: command.appId, userId: command.userId };

      // (a) Local checks: no lock, no write, no quota.
      const config = await readConfig(
        trx,
        subject.appId,
        [PAYOUT_METHODS_KEY, CHANGE_LIMIT_KEY, ...VERIFY_CONFIG_KEYS],
        options.config,
      );
      const methods = payoutMethods(config, logger);
      const limit = changeLimit(config, logger);
      const settings = verifySettings(config, logger);
      if (!methods.has('bank_card')) return { code: 20001, data: { fields: ['payout_method'] } };
      const cardNo = normalizeBankCardNo(command.cardNo);
      if (!isValidBankCardNo(cardNo)) return { code: 20001, data: { fields: ['card_no'] } };
      if (cardBin === null || verifier === null) return UNAVAILABLE;
      let bin: Awaited<ReturnType<CardBinPort['lookup']>>;
      try {
        bin = await cardBin.lookup(cardNo);
      } catch {
        logger.warn({ user_id: subject.userId }, 'payout_account_card_bin_failed');
        return UNAVAILABLE;
      }
      if (bin === null || bin.card_type !== 'debit') {
        return { code: 20001, data: { fields: ['card_no'] } };
      }
      const keptWith = async (): Promise<string | null | undefined> => {
        try {
          return (await recheckedKeys?.find(subject, command.idempotencyKey)) ?? null;
        } catch {
          // Without it a verification already made for this key could be made again.
          logger.warn({ user_id: subject.userId }, 'payout_account_rechecked_key_unreadable');
          return undefined;
        }
      };
      const recheckedId = await keptWith();
      if (recheckedId === undefined) return UNAVAILABLE;
      let request: Request = {
        subject,
        command,
        cardNo,
        hmac: crypto.blindIndex(cardNo, BANK_CARD_CONTEXT),
        payeeName: normalizePersonName(command.payeeName),
        limit,
        settings,
        bank: { bank_name: bin.bank_name, bin: bin.bin },
        recheckedId,
        reread: false,
      };

      let expiry: Expiry | undefined;
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        let step = await reserve(request, expiry, owed);
        expiry = undefined;
        if (step.kind === 'reread') {
          const again = await keptWith();
          if (again === undefined) return UNAVAILABLE;
          request = { ...request, recheckedId: again, reread: true };
          step = await reserve(request, expiry, owed);
        }
        // Read again once only.
        if (step.kind === 'reread') throw new Error('identity: the kept key was read again');
        if (step.kind === 'answer') return answered(transaction, request, step, owed);
        if (step.kind === 'save') {
          return saveMatched(transaction, request, step.attempt, step.fingerprint, null, owed);
        }

        if (step.kind === 'verify') {
          // (c) after the reservation committed; outside every lock.
          const outcome = await verifyOutcome(verifier, step.attempt, {
            name: step.name,
            idNo: step.idNo,
            cardNo,
          });
          const at = clock.now();
          owed.result = {
            attempt: step.attempt,
            to: RESULT_OF[outcome],
            answeredAt: outcome === 'unknown' ? null : at,
            inClaim: false,
          };
          if (outcome === 'match') {
            return saveMatched(transaction, request, step.attempt, step.fingerprint, at, owed);
          }
          if (outcome === 'mismatch') {
            return mismatched(transaction, request, step.attempt, step.fingerprint, at, owed);
          }
          return OUTCOME_UNKNOWN;
        }

        // step.kind === 'recheck': by the original vendor_request_id, never a new verify.
        const outcome = await queryAttempt(verifier, step.attempt, logger, timeoutMs);
        const at = clock.now();
        if (outcome === 'match') {
          owed.result = { attempt: step.attempt, to: 'matched', answeredAt: at, inClaim: false };
          return saveMatched(transaction, request, step.attempt, step.fingerprint, at, owed);
        }
        if (outcome === 'mismatch') {
          // Another key's record: written with this key's 30307, or owed with this key when the
          // account is in deletion, or not at all (file header).
          return mismatched(transaction, request, step.attempt, step.fingerprint, at, owed);
        }
        if (outcome === 'not_found') {
          expiry = { attempt: step.attempt, alarm: false };
        } else if (recheckDue(step.attempt, at, settings.recheckMinutes)) {
          expiry = { attempt: step.attempt, alarm: true };
        } else {
          return BUSY;
        }
      }
      return BUSY;
    },
  });
}

/**
 * Runs `claim` (the request's whole idempotent transaction) and then the writes it left owed (file
 * header「Owed writes」), when it holds no connection any more. Ends as `claim` did, except that a
 * hit that cannot be written, or a key that cannot be kept, fails a request that had not failed.
 */
export async function settlingOwed<T>(
  deps: Pick<BankCardBindingOptions, 'db' | 'clock' | 'logger'>,
  claim: (owed: OwedWrites) => Promise<T>,
): Promise<T> {
  const { db, clock, logger } = deps;
  const owed: OwedWrites = {};
  const [ended] = await Promise.allSettled([claim(owed)]);
  const failed = ended.status === 'rejected';
  const { result, key, hit } = owed;
  const kept = key === undefined || (await key());
  // Nothing to write when the claim moved the record itself and resolved: that is its commit; nor a
  // mismatch this key could not find again (file header).
  if (result !== undefined && (failed || !result.inClaim) && (kept || result.to !== 'mismatched')) {
    const { attempt, to, answeredAt } = result;
    try {
      await db.transaction().execute(async (tx) => {
        await sql`SELECT set_config('lock_timeout', ${OWED_LOCK_TIMEOUT}, true)`.execute(tx);
        await settleAttempt(tx, attempt, to, answeredAt ?? clock.now());
      });
    } catch {
      logger.warn(
        { user_id: attempt.user_id, vendor_request_id: attempt.vendor_request_id, status: to },
        'payout_account_verify_settle_failed',
      );
    }
  }
  if (hit !== undefined) {
    try {
      await hit.write();
    } catch (error) {
      if (!failed) throw error;
      logger.warn({ user_id: hit.userId }, 'payout_account_hit_record_failed');
    }
  }
  if (failed) throw ended.reason;
  if (!kept) throw new Error('identity: the key of a refused bank card could not be kept');
  return ended.value;
}

/** PUT /v1/me/payout-account's two bodies, as the controller calls them inside the claim. */
export interface PayoutAccountChange {
  /** Both saves' claims run inside it: it creates `owed` and writes what they leave there. */
  readonly owedWrites: OwedWritesSettlement;
  /** B1-13e's Alipay save, unchanged (9.2 #1), behind the re-verification gate. */
  saveAlipay(
    trx: Transaction<DB>,
    command: SaveAlipayCommand & PayoutAccountDevice,
    owed: OwedWrites,
  ): Promise<SaveAlipayResult | ReverifyRefusal>;
  submitBankCard(
    trx: Transaction<DB>,
    command: BankCardSubmitCommand & PayoutAccountDevice,
    owed: OwedWrites,
  ): Promise<BankCardSubmitResult | ReverifyRefusal>;
  /** Every bank-card request runs inside it, claim included (file header「Connections」). */
  readonly bankCardAdmission: BankCardAdmission;
}

/** settlingOwed (above) over the change's own dependencies. */
export interface OwedWritesSettlement {
  settle<T>(claim: (owed: OwedWrites) => Promise<T>): Promise<T>;
}

/** Runs `work` in a slot, given back however `work` ends; a refused `work` never starts. */
export interface BankCardAdmission {
  run<T>(
    work: () => Promise<T>,
  ): Promise<
    { readonly kind: 'completed'; readonly value: T } | { readonly kind: 'full' | 'timeout' }
  >;
}

/** The token's device: the re-verification gate is judged per device. */
export interface PayoutAccountDevice {
  readonly deviceId: string;
}

export function createPayoutAccountChange(
  options: Omit<BankCardBindingOptions, 'accounts'> & {
    readonly reverify: ReverifyGate;
    readonly bankCardAdmission: BankCardAdmission;
  },
): PayoutAccountChange {
  const { reverify } = options;
  const accounts = createPayoutAccountService({
    db: options.db,
    clock: options.clock,
    crypto: options.crypto,
    logger: options.logger,
    blocklist: options.blocklist,
    ...(options.config === undefined ? {} : { config: options.config }),
  });
  const binding = createBankCardBinding({ ...options, accounts, inDeletion: payoutInDeletion });
  return Object.freeze({
    owedWrites: Object.freeze({
      settle: <T>(claim: (owed: OwedWrites) => Promise<T>) => settlingOwed(options, claim),
    }),
    saveAlipay: async (
      trx: Transaction<DB>,
      command: SaveAlipayCommand & PayoutAccountDevice,
      owed: OwedWrites,
    ) => {
      const refused = await reverify.check(trx, command);
      if (refused !== null) return refused;
      const result = await accounts.save(trx, command);
      oweHit(owed, command.userId, result);
      return result;
    },
    submitBankCard: async (
      trx: Transaction<DB>,
      command: BankCardSubmitCommand & PayoutAccountDevice,
      owed: OwedWrites,
    ) => (await reverify.check(trx, command)) ?? binding.submit(trx, command, owed),
    bankCardAdmission: options.bankCardAdmission,
  });
}
