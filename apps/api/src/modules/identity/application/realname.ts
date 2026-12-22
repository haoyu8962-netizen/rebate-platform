// POST /v1/me/realname (submitRealname; 规划/08 BR-ID-25, BR-ID-26; task B1-13d §9.2): two-element
// real-name verification of the token's user. identity is the only writer of app.realname.
//
// Order after the stages the request passed (④ idempotency replay, ④a version gate, ⑧ 10005 phone
// in the idempotency post-miss check), first hit wins (§9.2 #1):
//   1. 10004 data.consent_type=id_verification — the user-level current id_verification record
//      (latest server_at, then largest id; device records and other types never count) is missing
//      or not accepted. The version is not compared (E28).
//   2. already verified (E26) → 0 with the stored masked name; nothing is checked, counted or
//      written, the submitted values are ignored.
//   2a. 10010 — first real name on a flagged account from a device not re-verified (BR-WDR-01 细则
//      「位置与返回码」; reverify-gate.ts): nothing below runs, no vendor call, no count, no write.
//   3. 20001 data.fields — the name is empty after normalizePersonName, and/or the ID number fails
//      parseResidentIdNo (18 characters, date, check digit; trim and trailing x → X).
//   4. 30407 — under minor.min_realname_age at the Clock instant (BR-ID-26: the birthday's next day
//      00:00 +08:00, 29 February → 1 March in common years). The line is the app's configured
//      integer 14..18, read per request; missing, unreadable or invalid → 14, never lower.
//   5. 30410 — the user's attempts of the +08:00 day are used up (realname-attempts.ts: reserved
//      atomically before anything below, so concurrent requests cannot exceed the limit). One count
//      per request (Idempotency-Key + submitted values) and its definite outcome kept with it: a
//      retry after a failure without a stored idempotent result (e.g. a failed database write)
//      replays that outcome — no second count, no second vendor call, also after midnight (the
//      mark has no date; a reservation counts on the day it was made); a retry whose earlier
//      attempt ended before its outcome was kept (mark pending; after its lease, terminal expired)
//      is 50401 and changes nothing (no vendor call, nothing given back). The
//      limit is judged only for requests without a mark. A kept match of the staging test identity
//      (B1-13n) is replayed only while that identity is still honoured for the user (the
//      `stagingTestIdentity` judgement, built with the verifier from the same configuration);
//      otherwise the retry is answered as an unlisted user (50301), writes nothing and leaves the
//      count and the mark as they are (a retry never touches a count). Invariant: vendor calls
//      with a definite answer ≤ the day's count ≤ 3 (timeouts / unavailability are given back by
//      rule). Redis unavailable → 50001 (fail closed, nothing called).
//   6. 30405 — the blind index of the normalised ID number is verified on another user of this
//      app (the occupant is never revealed). Counts one attempt (no vendor call).
//   7. vendor: none assembled or an answer that is not definite (timeout / unavailable /
//      malformed / rejection) → 50301 (BR-ID-25 细则「供应商」, D10-2636 ①; D10-4155); it releases
//      this request's reservation only (a decrement, never a reset). match / mismatch keep it
//      (one attempt).
//      mismatch → 30406 and the user's row becomes status failed without any ciphertext (E27).
//      match → the row becomes verified with name / ID number / birth date ciphertexts, the blind
//      index, provider and verified_at (Clock). A concurrent verification of the same ID number on
//      another user loses on the partial unique index (23505) → 30405, still counted.
// Before every answer idempotency keeps, except 2's (4, 5's 30410, 6 and 7's writes: 3xxxx and a
// newly written code 0; 2 writes nothing and stands whatever the account's state), the account is
// judged again (BR-ID-27: this operation is not on the cooling-period whitelist): one
// short transaction, opened after the vendor call when there is one, takes the users row lock and
// reads the account's deletion stage. An application committed since the request came in → 10007
// with the stage, as stage ⑥ answers a later request; nothing is written, so the ID number stays
// free. The attempt and the kept outcome stay as they are: once the application is withdrawn, a
// retry of the same request within the mark's lifetime (48 hours) settles that outcome (no call, no
// second count); after it the request is verified anew. An account merged into another one
// meanwhile (BR-ID-06) → 10002 in the same way. The Redis steps run outside that transaction.
// Idempotency saves the answer in a later transaction, so a 3xxxx is judged there once more:
// refuseClosed runs inside the saving transaction (the controller's beforeStore) and its refusal
// replaces the answer, which is then not stored; the kept outcome answers the key's next request.
// Code 0 is not judged there: the verified row was committed first and stands.
// One row per user (realname_user_key): writes are INSERT … ON CONFLICT (app_id, user_id) that
// never touch a verified row. The name and the ID number never go into logs, errors or responses
// (only the masked name of a verified record is answered); a vendor error is never logged.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`, no decorators.
import type { DB } from '@couli/db';
import {
  accountingDate,
  isAtLeastAge,
  normalizePersonName,
  parseResidentIdNo,
} from '@couli/domain';
import { sql, type Kysely, type Transaction } from 'kysely';
import {
  newUuidV7,
  type Clock,
  type FieldCrypto,
  type RedisHandle,
  type RootLogger,
} from '../../platform/index.ts';
import { maskName } from '../domain/mask-name.ts';
import type { DeletionStageReader } from '../ports/deletion-stage.ts';
import { lockUsersForUpdate } from '../ports/lock-users.ts';
import { lockedAccountRefusal, type LockedAccountRefusal } from './deletion-guard.ts';
import type { ReverifyGate, ReverifyRefusal } from './reverify-gate.ts';
import type { SmsConfigReader } from './sms-codes.ts';
import {
  createRealnameAttempts,
  type AttemptOutcome,
  type AttemptSlot,
  type Reservation,
} from './realname-attempts.ts';
import { REALNAME_CONTEXT } from '../infra/realname-reader.ts';
import { STAGING_TEST_REALNAME_PROVIDER } from '../infra/fake-realname-verifier.ts';
import type {
  RealnameVerificationResult,
  RealnameVerifierPort,
} from '../ports/realname-verifier.ts';

/** BR-ID-26 细则「配置」: the app's real-name age line (registered config.risk integer 14..18). */
export const MIN_REALNAME_AGE_KEY = 'minor.min_realname_age';
/**
 * BR-ID-26's default age line (08: minor.min_realname_age=14), and the floor of the configured
 * one: a missing, unreadable or invalid value is this line, never lower (D10-1034 ①).
 */
export const MIN_REALNAME_AGE = 14;
/** The registered upper bound of minor.min_realname_age (B1-02zzf); above it the value is invalid. */
const MAX_REALNAME_AGE_LINE = 18;
/** FieldCrypto context of the attempt mark's request digest (keyed; no plaintext in Redis). */
const ATTEMPT_DIGEST_CONTEXT = 'realname.attempt';
/** The partial unique index (app_id, id_no_hmac) WHERE status = 'verified' of migration 0041. */
const VERIFIED_ID_NO_KEY = 'realname_verified_id_no_hmac_key';

export interface SubmitRealnameCommand {
  readonly appId: string;
  readonly userId: string;
  /** The token's device: the re-verification gate is judged per device. */
  readonly deviceId: string;
  /** As submitted; normalised here. */
  readonly name: string;
  /** As submitted; normalised here. */
  readonly idNo: string;
  /** The request's Idempotency-Key (validated): one daily count per key (realname-attempts.ts). */
  readonly idempotencyKey: string;
}

export type SubmitRealnameResult =
  | {
      readonly code: 0;
      readonly data: { readonly realname_status: 'verified'; readonly masked_name: string };
    }
  | { readonly code: 10004; readonly data: { readonly consent_type: 'id_verification' } }
  | LockedAccountRefusal
  | ReverifyRefusal
  | { readonly code: 20001; readonly data: { readonly fields: readonly string[] } }
  | { readonly code: 30405 | 30406 | 30407 | 30410 | 50001 | 50301 | 50401 };

/** The normalised submitted values a verified row stores (ciphertexts and blind index). */
interface VerifiedValues {
  readonly name: string;
  readonly idNo: string;
  readonly idNoHmac: string;
  readonly birthDate: string;
}

export interface RealnameServiceOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly crypto: FieldCrypto;
  /** Null when the process has no Redis: every counted step answers 50001. */
  readonly redis: RedisHandle | null;
  /** Null when no vendor is assembled (staging / prod without credentials): 50301, not counted. */
  readonly verifier: RealnameVerifierPort | null;
  readonly logger: Pick<RootLogger, 'info' | 'warn'>;
  readonly reverify: ReverifyGate;
  /**
   * The account's deletion stage, read under its users row lock before an outcome is written
   * (BR-ID-27). identity.module always supplies it; without it the stage is not judged.
   */
  readonly deletionStages?: DeletionStageReader;
  /**
   * content's reader of minor.min_realname_age (IDENTITY_CONFIG; its own connection). Absent or
   * null (no database): the line is MIN_REALNAME_AGE.
   */
  readonly config?: SmsConfigReader | null;
  /**
   * B1-13n: whether the staging test identity is honoured for a user right now (APP_ENV=staging
   * and the user_id listed), built by identity.module from the same configuration as the verifier.
   * Absent or null: never — a kept staging test identity match is then never replayed.
   */
  readonly stagingTestIdentity?: ((userId: string) => boolean) | null;
}

/**
 * The app's real-name age line (BR-ID-26 细则「配置」): the configured integer within 14..18, else
 * MIN_REALNAME_AGE — no row, a failing read and any other value (fraction, string, out of range,
 * null, …) never lower the line. A failing read or an invalid value logs one flat line with the app
 * and the key only (nothing of the user or the submitted values); a missing row is silent.
 */
export async function readMinRealnameAge(
  config: SmsConfigReader | null | undefined,
  appId: string,
  logger: Pick<RootLogger, 'warn'>,
): Promise<number> {
  if (config === null || config === undefined) return MIN_REALNAME_AGE;
  let entry: Awaited<ReturnType<SmsConfigReader['configValue']>>;
  try {
    entry = await config.configValue(appId, MIN_REALNAME_AGE_KEY);
  } catch {
    // Never the error itself: one flat line.
    logger.warn(
      { app_id: appId, key: MIN_REALNAME_AGE_KEY, reason: 'read_failed' },
      'identity_realname_age_config_fallback',
    );
    return MIN_REALNAME_AGE;
  }
  if (entry === null || entry === undefined) return MIN_REALNAME_AGE;
  const value: unknown = entry.value;
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_REALNAME_AGE &&
    value <= MAX_REALNAME_AGE_LINE
  ) {
    return value;
  }
  logger.warn(
    { app_id: appId, key: MIN_REALNAME_AGE_KEY, reason: 'invalid' },
    'identity_realname_age_config_fallback',
  );
  return MIN_REALNAME_AGE;
}

export interface RealnameService {
  submit(command: SubmitRealnameCommand): Promise<SubmitRealnameResult>;
  /**
   * Locks the account's users row on `trx`, then judges it (file header): the refusal of an account
   * in deletion or closed, null when it may go on.
   */
  refuseClosed(
    trx: Transaction<DB>,
    account: { readonly appId: string; readonly userId: string },
  ): Promise<LockedAccountRefusal | null>;
}

function uniqueViolationOf(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const pg = error as { code?: unknown; constraint?: unknown };
  return pg.code === '23505' && pg.constraint === constraint;
}

/** A definite vendor answer, else timeout / unavailable (malformed answers are unavailable). */
function outcomeOf(
  result: RealnameVerificationResult | undefined,
):
  | { readonly outcome: 'match' | 'mismatch'; readonly provider: string }
  | 'timeout'
  | 'unavailable' {
  if (typeof result !== 'object' || result === null) return 'unavailable';
  const { outcome, provider } = result as {
    readonly outcome?: unknown;
    readonly provider?: unknown;
  };
  if (outcome === 'timeout') return 'timeout';
  if (
    (outcome === 'match' || outcome === 'mismatch') &&
    typeof provider === 'string' &&
    /\S/.test(provider)
  ) {
    return { outcome, provider };
  }
  return 'unavailable';
}

export function createRealnameService(options: RealnameServiceOptions): RealnameService {
  const { clock, crypto, redis, verifier, logger, reverify, deletionStages } = options;
  // Bound per call: assemblies built without a real database (HTTP unit tests) pass a stub.
  const app = () => options.db.withSchema('app');
  const encrypt = (value: string, context: string) =>
    Buffer.from(crypto.encrypt(value, context), 'utf8');

  const verifiedAnswer = (name: string): SubmitRealnameResult => ({
    code: 0,
    data: { realname_status: 'verified', masked_name: maskName(name) },
  });

  /** The stored masked name of the user's verified record, or undefined. */
  async function storedVerified(command: SubmitRealnameCommand) {
    const row = await app()
      .selectFrom('realname')
      .select(['status', 'name_cipher'])
      .where('app_id', '=', command.appId)
      .where('user_id', '=', command.userId)
      .executeTakeFirst();
    if (row?.status !== 'verified') return undefined;
    if (row.name_cipher === null) throw new Error('identity: verified realname without a name');
    return verifiedAnswer(
      crypto.decrypt(Buffer.from(row.name_cipher).toString('utf8'), REALNAME_CONTEXT.name),
    );
  }

  async function consentAccepted(command: SubmitRealnameCommand): Promise<boolean> {
    const latest = await app()
      .selectFrom('consent_records')
      .select('accepted')
      .where('app_id', '=', command.appId)
      .where('subject_type', '=', 'user')
      .where('user_id', '=', command.userId)
      .where('type', '=', 'id_verification')
      .orderBy('server_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return latest?.accepted === true;
  }

  const attempts = redis === null ? null : createRealnameAttempts(redis);

  /** Gives this key's reservation back; a failure only logs (the count stays stricter). */
  async function release(command: SubmitRealnameCommand, slot: AttemptSlot): Promise<void> {
    if (attempts === null) return;
    try {
      await attempts.release(slot, clock.now());
    } catch {
      logger.warn(
        { app_id: command.appId, user_id: command.userId },
        'identity_realname_release_failed',
      );
    }
  }

  async function occupiedElsewhere(
    command: SubmitRealnameCommand,
    idNoHmac: string,
  ): Promise<boolean> {
    const row = await app()
      .selectFrom('realname')
      .select('id')
      .where('app_id', '=', command.appId)
      .where('id_no_hmac', '=', idNoHmac)
      .where('status', '=', 'verified')
      .where('user_id', '<>', command.userId)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** E27: status failed, no ciphertext; never replaces a verified row. */
  async function writeFailed(
    handle: Kysely<DB>,
    command: SubmitRealnameCommand,
    provider: string,
  ): Promise<void> {
    const now = clock.now();
    await handle
      .insertInto('realname')
      .values({
        id: newUuidV7(now),
        app_id: command.appId,
        user_id: command.userId,
        status: 'failed',
        provider,
        verified_at: null,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(['app_id', 'user_id'])
          .doUpdateSet({
            status: 'failed',
            name_cipher: null,
            id_no_cipher: null,
            id_no_hmac: null,
            birth_date_cipher: null,
            provider,
            verified_at: null,
            updated_at: now,
            row_version: sql<number>`realname.row_version + 1`,
          })
          .where(sql<boolean>`realname.status <> 'verified'`),
      )
      .execute();
  }

  /** True when this request wrote the verified row; false when the row was already verified. */
  async function writeVerified(
    handle: Kysely<DB>,
    command: SubmitRealnameCommand,
    values: VerifiedValues & { readonly provider: string },
  ): Promise<boolean> {
    const now = clock.now();
    const verified = {
      status: 'verified',
      name_cipher: encrypt(values.name, REALNAME_CONTEXT.name),
      id_no_cipher: encrypt(values.idNo, REALNAME_CONTEXT.idNo),
      id_no_hmac: values.idNoHmac,
      birth_date_cipher: encrypt(values.birthDate, REALNAME_CONTEXT.birthDate),
      provider: values.provider,
      verified_at: now,
      updated_at: now,
    } as const;
    const written = await handle
      .insertInto('realname')
      .values({
        id: newUuidV7(now),
        app_id: command.appId,
        user_id: command.userId,
        ...verified,
        created_at: now,
      })
      .onConflict((oc) =>
        oc
          .columns(['app_id', 'user_id'])
          .doUpdateSet({ ...verified, row_version: sql<number>`realname.row_version + 1` })
          .where(sql<boolean>`realname.status <> 'verified'`),
      )
      .returning('id')
      .executeTakeFirst();
    return written !== undefined;
  }

  /** Keeps the definite outcome with the mark; a failure only logs (the write still runs). */
  async function recordOutcome(
    command: SubmitRealnameCommand,
    slot: AttemptSlot,
    outcome: AttemptOutcome,
  ): Promise<void> {
    if (attempts === null) return;
    try {
      await attempts.record(slot, outcome, clock.now());
    } catch {
      logger.warn(
        { app_id: command.appId, user_id: command.userId },
        'identity_realname_record_failed',
      );
    }
  }

  async function refuseClosed(
    trx: Transaction<DB>,
    { appId, userId }: { readonly appId: string; readonly userId: string },
  ): Promise<LockedAccountRefusal | null> {
    if (deletionStages === undefined) return null;
    const account = { appId, userIds: [userId] };
    await lockUsersForUpdate(trx, account);
    const stages = await deletionStages.read(trx, account);
    return lockedAccountRefusal(trx, { appId, userId }, stages.get(userId) ?? 'none');
  }

  /** Runs the outcome's write, or refuses: the account again under its users row lock (header). */
  async function unlessInDeletion(
    command: SubmitRealnameCommand,
    write: (handle: Kysely<DB>) => Promise<SubmitRealnameResult | null>,
  ): Promise<SubmitRealnameResult | null> {
    if (deletionStages === undefined) return write(app());
    return options.db.transaction().execute(async (trx) => {
      const refusal = await refuseClosed(trx, command);
      return refusal ?? write(trx.withSchema('app'));
    });
  }

  /** An answer without a write of its own, given only for an account that may still ask. */
  async function answerJudged(
    command: SubmitRealnameCommand,
    answer: SubmitRealnameResult,
  ): Promise<SubmitRealnameResult> {
    return (await unlessInDeletion(command, () => Promise.resolve(null))) ?? answer;
  }

  /** Applies a definite outcome (fresh or replayed): the answer and the write it requires. */
  async function settle(
    command: SubmitRealnameCommand,
    values: VerifiedValues,
    outcome: AttemptOutcome,
  ): Promise<SubmitRealnameResult> {
    if (outcome.kind === 'occupied') return answerJudged(command, { code: 30405 });
    const { provider } = outcome;
    let settled: SubmitRealnameResult | null;
    try {
      settled = await unlessInDeletion(command, async (handle) => {
        if (outcome.kind === 'mismatch') {
          await writeFailed(handle, command, provider);
          return { code: 30406 };
        }
        const wrote = await writeVerified(handle, command, { ...values, provider });
        return wrote ? verifiedAnswer(values.name) : null;
      });
    } catch (error) {
      if (!uniqueViolationOf(error, VERIFIED_ID_NO_KEY)) throw error;
      // The write's transaction rolled back, its judgement and lock with it.
      return answerJudged(command, { code: 30405 });
    }
    // A concurrent request of this user verified first: answer the stored record.
    if (settled === null) {
      const stored = await storedVerified(command);
      return stored === undefined ? { code: 50001 } : answerJudged(command, stored);
    }
    if (settled.code === 0) {
      logger.info(
        { app_id: command.appId, user_id: command.userId, provider },
        'identity_realname_verified',
      );
    }
    return settled;
  }

  return Object.freeze({
    refuseClosed,

    async submit(command: SubmitRealnameCommand): Promise<SubmitRealnameResult> {
      if (!(await consentAccepted(command))) {
        return { code: 10004, data: { consent_type: 'id_verification' } };
      }
      const already = await storedVerified(command);
      if (already !== undefined) return already;
      const pending = await reverify.check(options.db, command);
      if (pending !== null) return pending;

      const name = normalizePersonName(command.name);
      const parsed = parseResidentIdNo(command.idNo);
      const fields: string[] = [];
      if (name.length === 0) fields.push('name');
      if (!parsed.ok) fields.push('id_no');
      if (!parsed.ok || fields.length > 0) return { code: 20001, data: { fields } };

      // Read before any statement below; no transaction is open here (content uses its own
      // connection, so no second pool connection is borrowed while one is held).
      const ageLine = await readMinRealnameAge(options.config, command.appId, logger);
      const now = clock.now();
      if (!isAtLeastAge(parsed.birth_date, ageLine, now)) {
        return answerJudged(command, { code: 30407 });
      }

      const idNoHmac = crypto.blindIndex(parsed.id_no, REALNAME_CONTEXT.idNo);
      const values: VerifiedValues = {
        name,
        idNo: parsed.id_no,
        idNoHmac,
        birthDate: parsed.birth_date,
      };
      const slot: AttemptSlot = {
        appId: command.appId,
        userId: command.userId,
        day: accountingDate(now),
        idempotencyKey: command.idempotencyKey,
        requestDigest: crypto.blindIndex(`${name}\n${parsed.id_no}`, ATTEMPT_DIGEST_CONTEXT),
      };
      let reservation: Reservation;
      try {
        if (attempts === null) throw new Error('identity: no Redis for real-name attempts');
        reservation = await attempts.reserve(slot, now);
      } catch {
        // Never the Redis error (no PII, but no need either): one flat line.
        logger.warn(
          { app_id: command.appId, user_id: command.userId },
          'identity_realname_attempts_unavailable',
        );
        return { code: 50001 };
      }
      if (reservation.kind === 'full') return answerJudged(command, { code: 30410 });
      if (reservation.kind === 'recorded') {
        // A retry of a request whose definite outcome is kept: no vendor call, no count.
        const kept = reservation.outcome;
        if (
          kept.kind !== 'occupied' &&
          kept.provider === STAGING_TEST_REALNAME_PROVIDER &&
          options.stagingTestIdentity?.(command.userId) !== true
        ) {
          // B1-13n: the test identity is no longer honoured (unlisted, or not staging): answered
          // as an unlisted user — 50301, nothing written, the count and the mark untouched.
          logger.warn(
            { app_id: command.appId, user_id: command.userId, outcome: 'unavailable' },
            'identity_realname_vendor_failed',
          );
          return { code: 50301 };
        }
        return settle(command, values, kept);
      }
      if (reservation.kind === 'pending' || reservation.kind === 'expired') {
        // The earlier attempt of this request ended before its outcome was kept, which does not
        // prove the vendor gave no definite answer: no vendor call, nothing given back. Within the
        // pending lease, or after it (the mark is then terminal), this request answers 50401; a new
        // Idempotency-Key is a new request.
        logger.warn(
          { app_id: command.appId, user_id: command.userId, outcome: reservation.kind },
          'identity_realname_vendor_failed',
        );
        return { code: 50401 };
      }

      // From here the reservation is kept (counted) unless released.
      let counted = false;
      try {
        if (await occupiedElsewhere(command, idNoHmac)) {
          counted = true;
          await recordOutcome(command, slot, { kind: 'occupied' });
          return await answerJudged(command, { code: 30405 });
        }
        if (verifier === null) return { code: 50301 };
        let answer: RealnameVerificationResult | undefined;
        try {
          answer = await verifier.verify({
            app_id: command.appId,
            user_id: command.userId,
            name,
            id_no: parsed.id_no,
          });
        } catch {
          // The rejection may carry the submitted values: never log or rethrow it.
          answer = undefined;
        }
        const outcome = outcomeOf(answer);
        if (outcome === 'timeout' || outcome === 'unavailable') {
          logger.warn(
            { app_id: command.appId, user_id: command.userId, outcome },
            'identity_realname_vendor_failed',
          );
          return { code: 50301 };
        }
        // A definite answer counts, whatever happens to the write below; it is kept with the
        // request's mark before the write, so a retry after a failed write replays it.
        counted = true;
        const definite: AttemptOutcome = { kind: outcome.outcome, provider: outcome.provider };
        await recordOutcome(command, slot, definite);
        return await settle(command, values, definite);
      } finally {
        if (!counted) await release(command, slot);
      }
    },
  });
}
