// Admin step-up tokens and the permission guard of admin operations (F1-06l; 08 BR-ID-34
// 「二次验证分三档」: none / sudo / strict, whitelist only; BR-ID-08 「只能用于 1 次成功的业务请求」
// as the admin side follows it; 04 §7 10003 / 10403; 04 §11).
//
// Tokens: an opaque random string (32 random bytes, base64url) handed out by POST
// /admin/v1/auth/step-up. Redis (namespace `admin-step-up`) keeps, under the SHA-256 of the
// token, the account, app and admin session that obtained it, the second-factor method (record
// only) and its expiry by the Clock (5 minutes); the Redis TTL only cleans up. Tokens are not
// tiered (BR-ID-34: sudo and strict do not differ by method): a live token of this account and
// session that no operation has taken yet serves any sudo or strict operation.
//
// Guard (for the admin operations of every module, through ../index.ts), in this order:
//   1. permission: a super admin has every point; another account needs the point ticked, else
//      10403 data.reason=admin_permission_denied (nothing else is read, no token is used);
//   2. tier = the tier of the route's contract operation (operationId) in specs/step-up.yaml
//      (./step-up.gen.ts; keyed or conditional entries only when the call site names a listed
//      key / condition); not listed → none: run the operation without reading or touching any
//      token, also when one is sent. A read-only call never takes a tier. A call without an
//      operationId (no explicit one, route outside the contract table) takes the point's display
//      tier of specs/permissions.yaml instead (a list: one shared tier, else 50001);
//   3. sudo and strict, when a session store is wired: the admin session record is read once and
//      judged as the admin entry's token check judges it (./admin-check.ts), so a logout or a
//      voiding change that lands between that check and this step still stops the operation. No
//      record, a record of another account or app, a record no longer live by the Clock (absolute
//      expiry or idle period, adminSessionLive of ../domain/login-policy.ts) or, when the voiding
//      instants are wired too, a session whose admin_token was issued before the account's voiding
//      instant (B1-34h: disable, authenticator reset, initial password regeneration; the entry's
//      own comparison, issuedBeforeVoid on the issuance it verified, principal.issuedAtMs)
//      → 401 / 10001, the admin entry's own refusal (adminUnauthenticated of ./admin-check.ts),
//      judged before the sudo window: no token is read or claimed and the operation does not run.
//      Without a session store nothing is judged here (sudo then counts as outside its window); a
//      failing read is an error, never a pass. After it, a caller whose step-up the admin entry
//      waived for this request (principal.stepUpWaived: login second step off for the account,
//      never in production; ./admin-check.ts) runs the operation without any token being read;
//   4. sudo: the live session's last second-factor verification (secondFactorAtMs on the
//      session record: login second step or any successful step-up; a record without it counts
//      from the session's issuance) lies within 180 minutes by the Clock reading of step 3 → run
//      the operation, no token read; otherwise a token is needed, and a success on it restarts
//      the window;
//   5. strict (and sudo outside its window): X-Step-Up-Token missing, unknown, expired, of another
//      account, app or session, issued before the account's voiding instant (B1-34h: disable,
//      authenticator reset, initial password regeneration), bound to another operation, or in
//      use by a concurrent request → 10003 data {tier} (super admins too);
//   6. the token is claimed (SET NX of a claim key, atomically with its existence and binding
//      checks), so concurrent requests with one token run the operation at most once; a token
//      whose expiry the Clock has passed by the time the claim is made gives the claim back and
//      answers 10003 without running the operation. The first
//      strict operation that claims a token binds it to its operationId: from then on only that
//      operation may retry with it until it expires (a sudo use never binds). The operation runs;
//      a business success (HTTP 2xx, code 0, and an `outcome` other than rejected where the answer
//      has one) consumes the token (the claim stays until the token's expiry); any other answer
//      (a business refusal, code 0 with outcome=rejected), or a thrown error that is a known
//      roll-back, releases the claim: the token stays usable while it is valid. A thrown error
//      whose outcome is unknown (B2-02ze; classifier in ./step-up-outcome.ts) keeps the claim
//      until the token's expiry: the token is void, a retry needs a fresh step-up, and the error
//      is rethrown.
//
// Pure module apart from Nest's HttpException and the admin entry's 10001 refusal (no decorators,
// erasable syntax).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import type { Clock, RedisNamespace } from '../../platform/index.ts';
import { ADMIN_TOKEN_TTL_SEC, adminSessionLive, later } from '../domain/login-policy.ts';
import {
  getAdminPermissionCatalog,
  type AdminPermissionEntry,
  type AdminStepUpMethod,
  type AdminStepUpTier,
} from '../domain/permission-catalog.ts';
import { adminStepUpTierOf } from '../domain/step-up-catalog.ts';
import { issuedBeforeVoid, type AdminRevocations } from '../infra/admin-revocations.ts';
import type { AdminSessions, SessionRecord } from '../infra/admin-sessions.ts';
import {
  STEP_UP_CLEANUP_MARGIN_SEC,
  STEP_UP_TOKEN_TTL_MS,
  SUDO_WINDOW_MS,
} from '../domain/step-up-policy.ts';
import { adminUnauthenticated } from './admin-check.ts';
import { isOutcomeUnknown } from './step-up-outcome.ts';

/** What a token records of its issuance (record only; the guard never compares it). */
export type AdminStepUpRecordedTier = AdminStepUpTier | AdminStepUpMethod;

/** Redis namespace shared by the HTTP issuance and every guarded operation. */
export const ADMIN_STEP_UP_NAMESPACE = 'admin-step-up';
/** Request header that carries the step_up_token (never the body). */
export const STEP_UP_TOKEN_HEADER = 'x-step-up-token';

export interface AdminStepUpBinding {
  readonly appId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly tier: AdminStepUpRecordedTier;
}

export interface AdminStepUpGrant {
  readonly step_up_token: string;
  readonly tier: AdminStepUpRecordedTier;
  readonly expire_at: string;
}

export interface AdminStepUpTokens {
  issue(binding: AdminStepUpBinding): Promise<AdminStepUpGrant>;
}

export interface AdminPermissionPrincipal {
  readonly appId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly isSuper: boolean;
  readonly permissions: readonly string[];
  /**
   * Accepted from older callers and ignored: whether a verify phone is registered no longer decides
   * anything in the guard (BR-ID-34: sudo / strict do not differ by method; `verify_phone_missing`
   * is only the issuance's and the SMS sends' business precondition).
   */
  readonly hasVerifyPhone?: boolean;
  /**
   * Issuance of the session's admin_token as the admin entry verified it (iat × 1000, epoch ms;
   * VerifiedAdminPrincipal of ./admin-check.ts): what the gate compares with the account's voiding
   * instant. Without it the gate takes the session record's issuance (its absolute expiry minus the
   * admin_token lifetime).
   */
  readonly issuedAtMs?: number;
  /**
   * True only when the admin entry's token check waived the step-up for this request
   * (VerifiedAdminPrincipal of ./admin-check.ts). Absent: not waived.
   */
  readonly stepUpWaived?: boolean;
}

export interface AdminPermissionRequest {
  /** Trusted server-injected account/session/grants, never request body fields. */
  readonly principal: AdminPermissionPrincipal;
  readonly permission: string | readonly string[];
  /**
   * operationId of the contract operation being run (the matched route's, server-derived).
   * Without one (a route outside the contract table) the tier falls back to the permission
   * point's display tier of specs/permissions.yaml, and a strict token binds to
   * `permission:<points>[#<operations>]`.
   */
  readonly operationId?: string;
  /** Config key(s), switch name or request condition of a keyed / conditional entry. */
  readonly operation?: string | readonly string[];
  readonly readOnly?: boolean;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** trace_id of the error envelopes (the request id); a fresh UUID when absent. */
  readonly traceId?: string;
}

export interface AdminBusinessResponse {
  readonly statusCode: number;
  readonly body: { readonly code: number; readonly data?: unknown };
}

export interface AdminPermissionGuard {
  /** Reject with an HTTP error envelope; consume only after a business success. */
  run(
    request: AdminPermissionRequest,
    business: () => Promise<AdminBusinessResponse>,
  ): Promise<AdminBusinessResponse>;
}

/** Fallback texts (clients show their dictionary text error.<code>). */
export const STEP_UP_MESSAGES = Object.freeze({
  10003: '这项操作需要二次验证',
  verify_phone_missing: '这项操作需要短信验证，请先登记验证手机号',
  admin_permission_denied: '当前账号没有这项操作的权限，请联系超级管理员开通',
});

interface TokenRecord {
  readonly appId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly tier: AdminStepUpRecordedTier;
  readonly expiresAtMs: number;
}

const tokenKey = (digest: string): string => `token:${digest}`;
const claimKey = (digest: string): string => `token-claim:${digest}`;
const boundKey = (digest: string): string => `token-bound:${digest}`;
const digestOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * Claim a live token: KEYS[1] token, KEYS[2] claim, KEYS[3] the operation it is bound to;
 * ARGV[1] lifetime, ARGV[2] operationId, ARGV[3] '1' = bind on first claim (strict).
 * 1 = claimed by this request; 0 = gone or held; -1 = bound to another operation.
 */
const CLAIM_SCRIPT = `if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
local bound = redis.call('GET', KEYS[3])
if bound and bound ~= ARGV[2] then return -1 end
if not redis.call('SET', KEYS[2], '1', 'NX', 'EX', ARGV[1]) then return 0 end
if ARGV[3] == '1' and not bound then redis.call('SET', KEYS[3], ARGV[2], 'EX', ARGV[1]) end
return 1`;
/** Consume after a successful operation: the token goes, the claim stays until it expires. */
const CONSUME_SCRIPT = `return redis.call('DEL', KEYS[1])`;
/** Release the claim after an operation that did not succeed (a binding stays). */
const RELEASE_SCRIPT = `return redis.call('DEL', KEYS[1])`;

const TIERS: ReadonlySet<unknown> = new Set(['sudo', 'strict', 'totp', 'sms']);

function parseRecord(value: unknown): TokenRecord | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<TokenRecord>;
    if (
      typeof parsed.appId !== 'string' ||
      typeof parsed.adminId !== 'string' ||
      typeof parsed.sessionId !== 'string' ||
      !TIERS.has(parsed.tier) ||
      typeof parsed.expiresAtMs !== 'number'
    ) {
      return undefined;
    }
    return parsed as TokenRecord;
  } catch {
    return undefined;
  }
}

/** Seconds of Redis lifetime for something that lives until `expiresAtMs` by the Clock. */
function ttlUntil(expiresAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000)) + STEP_UP_CLEANUP_MARGIN_SEC;
}

/** 10003 with data.tier (sudo / strict). */
export function stepUpRequired(tier: AdminStepUpTier, traceId: string): HttpException {
  return new HttpException(
    { code: 10003, msg: STEP_UP_MESSAGES[10003], data: { tier }, trace_id: traceId },
    403,
  );
}

/**
 * 10003 data.reason=verify_phone_missing: a business precondition (no verify phone registered),
 * never the guard's. Only the step-up issuance (method sms), the step-up SMS and the notify SMS
 * retest answer it (BR-ID-34 / BR-ID-45).
 */
export function verifyPhoneMissing(traceId: string): HttpException {
  return new HttpException(
    {
      code: 10003,
      msg: STEP_UP_MESSAGES.verify_phone_missing,
      data: { reason: 'verify_phone_missing' },
      trace_id: traceId,
    },
    403,
  );
}

function permissionDenied(traceId: string): HttpException {
  return new HttpException(
    {
      code: 10403,
      msg: STEP_UP_MESSAGES.admin_permission_denied,
      data: { reason: 'admin_permission_denied' },
      trace_id: traceId,
    },
    403,
  );
}

/** Shared Redis namespace: admin-step-up, used by HTTP issuance and all guarded operations. */
export function createAdminStepUpTokens(deps: {
  readonly clock: Clock;
  readonly redis: RedisNamespace;
}): AdminStepUpTokens {
  const { clock, redis } = deps;
  return {
    async issue({ appId, adminId, sessionId, tier }) {
      const token = randomBytes(32).toString('base64url');
      const now = clock.now();
      const nowMs = now.getTime();
      const expiresAt = later(now, STEP_UP_TOKEN_TTL_MS);
      const expiresAtMs = expiresAt.getTime();
      const record: TokenRecord = { appId, adminId, sessionId, tier, expiresAtMs };
      await redis.set(
        tokenKey(digestOf(token)),
        JSON.stringify(record),
        ttlUntil(expiresAtMs, nowMs),
      );
      return { step_up_token: token, tier, expire_at: expiresAt.toISOString() };
    },
  };
}

function headerToken(headers: AdminPermissionRequest['headers']): string | undefined {
  const value = headers[STEP_UP_TOKEN_HEADER];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * A business success spends the token (BR-ID-34 「验证结果只能用于一次成功的操作」): HTTP 2xx,
 * code 0 and, for an answer that carries an `outcome`, an outcome other than rejected (code 0
 * with outcome=rejected is a definite refusal: the token stays usable for a retry).
 */
function succeeded(result: AdminBusinessResponse): boolean {
  if (result.statusCode < 200 || result.statusCode > 299 || result.body.code !== 0) return false;
  const data = result.body.data;
  const outcome =
    typeof data === 'object' && data !== null ? (data as { outcome?: unknown }).outcome : undefined;
  return outcome !== 'rejected';
}

export interface AdminStepUpGateRequest {
  /** The verified admin_token's account, session and issuance (server-injected). */
  readonly principal: Pick<
    AdminPermissionPrincipal,
    'appId' | 'adminId' | 'sessionId' | 'issuedAtMs' | 'stepUpWaived'
  >;
  /**
   * sudo or strict. The former tier words totp / sms of internal callers are still accepted and
   * run as strict (a token every time, no sudo window), as they always needed a token.
   */
  readonly tier: AdminStepUpTier | AdminStepUpMethod;
  /**
   * The contract operation being run: a strict token is bound to it on first use. An internal
   * call without one binds nothing (a token already bound to an operation is still refused).
   */
  readonly operationId?: string;
  readonly headers: AdminPermissionRequest['headers'];
  readonly traceId: string;
}

export interface AdminStepUpGate {
  /** Steps 3 to 6 of the guard for a known tier (super-only operations use it directly). */
  run(
    request: AdminStepUpGateRequest,
    business: () => Promise<AdminBusinessResponse>,
  ): Promise<AdminBusinessResponse>;
}

/**
 * The step-up part of the guard (steps 3 to 6) for an operation whose tier is already known
 * (B1-34h: the super admin's /admin/v1/admins writes use it directly).
 */
export function createAdminStepUpGate(deps: {
  readonly clock: Clock;
  readonly redis: RedisNamespace;
  /**
   * B1-34h voiding instants (namespace admin-auth): step 5's token issuance and, with a session
   * store, step 3's session issuance.
   */
  readonly revocations?: AdminRevocations;
  /**
   * Admin sessions (namespace admin-auth): the session check of step 3 and the sudo window.
   * Without it no session is judged here and sudo always needs a token.
   */
  readonly sessions?: AdminSessions;
}): AdminStepUpGate {
  const { clock, redis } = deps;

  /**
   * Step 3's one read: the caller's session record, or undefined without a session store. No
   * record, or a record of another account or app, is refused as the admin entry refuses it
   * (401 / 10001). A failing read throws (never a pass).
   */
  const sessionOf = async (
    principal: AdminStepUpGateRequest['principal'],
  ): Promise<SessionRecord | undefined> => {
    if (deps.sessions === undefined) return undefined;
    const session = await deps.sessions.read(principal.sessionId);
    if (
      session === undefined ||
      session.appId !== principal.appId ||
      session.adminId !== principal.adminId
    ) {
      throw adminUnauthenticated();
    }
    return session;
  };

  /**
   * Step 3 with the voiding instants wired: the session's admin_token was issued before the
   * account's voiding instant, by the admin entry's own comparison (issuedBeforeVoid on iat × 1000,
   * whole seconds: a token of the voiding second counts as issued before it). The issuance is the
   * one the entry verified (principal.issuedAtMs); a caller that does not carry it falls back to
   * the record's (absolute expiry minus the admin_token lifetime: the login writes that expiry as
   * exp × 1000 = (iat + lifetime) × 1000, so it is the same iat × 1000). A failing read throws.
   */
  const sessionVoided = async (
    principal: AdminStepUpGateRequest['principal'],
    session: SessionRecord,
  ): Promise<boolean> => {
    if (deps.revocations === undefined) return false;
    const issuedAtMs =
      typeof principal.issuedAtMs === 'number'
        ? principal.issuedAtMs
        : session.expiresAtMs - ADMIN_TOKEN_TTL_SEC * 1000;
    const at = await deps.revocations.voidedAt({
      appId: principal.appId,
      adminId: principal.adminId,
    });
    return issuedBeforeVoid(issuedAtMs, at);
  };

  /** Step 4: the live session's last second-factor verification lies within the sudo window. */
  const inSudoWindow = (session: SessionRecord | undefined, nowMs: number): boolean => {
    // No session store: outside the window. A session past its absolute expiry or its idle period
    // has no window either (step 3 has refused it already; kept so the window never outlives it).
    if (session === undefined || !adminSessionLive(session, nowMs)) return false;
    // A record written before secondFactorAtMs existed counts from the session's issuance (the
    // login second step that opened it): its absolute expiry minus the admin_token lifetime.
    const startMs = session.secondFactorAtMs ?? session.expiresAtMs - ADMIN_TOKEN_TTL_SEC * 1000;
    return nowMs >= startMs && nowMs - startMs < SUDO_WINDOW_MS;
  };

  /** Best effort: a failure leaves the claim in place, which keeps the token unusable. */
  const quietly = async (script: string, key: string): Promise<void> => {
    try {
      await redis.eval(script, { keys: [key], args: [], ttlSeconds: 1 });
    } catch {
      // Fail closed: the claim outlives the token, so a lost write never re-enables it.
    }
  };

  /** Issued before the account's voiding instant (B1-34h); the record holds its expiry only. */
  const voided = async (record: TokenRecord): Promise<boolean> => {
    if (deps.revocations === undefined) return false;
    const at = await deps.revocations.voidedAt({ appId: record.appId, adminId: record.adminId });
    return issuedBeforeVoid(record.expiresAtMs - STEP_UP_TOKEN_TTL_MS, at);
  };

  return {
    async run(request, business) {
      const { principal, operationId, traceId } = request;
      const tier: AdminStepUpTier = request.tier === 'sudo' ? 'sudo' : 'strict';
      // Step 3: a session that is gone, of another account or app, voided or expired is refused as
      // the admin entry refuses it (401 / 10001) before the window is judged or any token is read.
      // The Clock is read once, after both reads (session record, voiding instant) have returned:
      // the session's expiry and the sudo window are judged on that one reading, and nothing is
      // awaited between it and the window's pass. Should the voiding instant read fail, the
      // session's expiry is judged on a Clock reading taken once the failure has returned: an
      // expired session is refused 401 / 10001, a live one gets the failure itself (never a pass).
      const session = await sessionOf(principal);
      let isVoided = false;
      if (session !== undefined) {
        try {
          isVoided = await sessionVoided(principal, session);
        } catch (error) {
          if (!adminSessionLive(session, clock.now().getTime())) throw adminUnauthenticated();
          throw error;
        }
      }
      if (isVoided) {
        throw adminUnauthenticated();
      }
      const sessionNowMs = clock.now().getTime();
      if (session !== undefined && !adminSessionLive(session, sessionNowMs)) {
        throw adminUnauthenticated();
      }
      // Waived: a live, unvoided session needs no token; one sent along is neither read nor spent.
      if (principal.stepUpWaived === true) return await business();
      if (tier === 'sudo' && inSudoWindow(session, sessionNowMs)) return await business();
      const token = headerToken(request.headers);
      if (token === undefined) throw stepUpRequired(tier, traceId);
      const digest = digestOf(token);
      const record = parseRecord(await redis.get(tokenKey(digest)));
      const nowMs = clock.now().getTime();
      if (
        record === undefined ||
        record.expiresAtMs <= nowMs ||
        record.appId !== principal.appId ||
        record.adminId !== principal.adminId ||
        record.sessionId !== principal.sessionId ||
        (await voided(record))
      ) {
        throw stepUpRequired(tier, traceId);
      }
      const claimed = await redis.eval(CLAIM_SCRIPT, {
        keys: [tokenKey(digest), claimKey(digest), boundKey(digest)],
        args: [operationId ?? '', tier === 'strict' && operationId !== undefined ? '1' : '0'],
        ttlSeconds: ttlUntil(record.expiresAtMs, nowMs),
      });
      if (claimed !== 1) throw stepUpRequired(tier, traceId);
      // The claim script only sees the token key, which outlives the expiry by the cleanup
      // margin: should the Clock have passed the expiry since the record was read, the token is
      // expired and never runs the operation (the claim is given back, best effort).
      if (record.expiresAtMs <= clock.now().getTime()) {
        await quietly(RELEASE_SCRIPT, claimKey(digest));
        throw stepUpRequired(tier, traceId);
      }

      let result: AdminBusinessResponse;
      try {
        result = await business();
      } catch (error) {
        // Outcome unknown: the claim stays until the token expires (never given back).
        if (!isOutcomeUnknown(error)) await quietly(RELEASE_SCRIPT, claimKey(digest));
        throw error;
      }
      if (succeeded(result)) {
        await quietly(CONSUME_SCRIPT, tokenKey(digest));
        // A sudo operation done on a token restarts the sudo window (best effort).
        if (tier === 'sudo' && deps.sessions !== undefined) {
          try {
            await deps.sessions.markSecondFactor(principal.sessionId, clock.now().getTime());
          } catch {
            // The window only stays as it was; the operation has succeeded.
          }
        }
      } else {
        await quietly(RELEASE_SCRIPT, claimKey(digest));
      }
      return result;
    },
  };
}

const TIER_RANK: Readonly<Record<AdminStepUpTier, number>> = { sudo: 1, strict: 2 };
const DISPLAY_BY_KEY: ReadonlyMap<string, AdminPermissionEntry> = new Map(
  getAdminPermissionCatalog().map((entry) => [entry.key, entry]),
);

/**
 * Fallback tier of a call without a contract operation: the point's display tier of
 * specs/permissions.yaml (the highest tier of its operations), or the tier of a listed operation
 * under the point that the call names (a list: the highest of the named ones). A key outside the
 * catalog is a programming error of the calling route, never a pass.
 */
function displayStepUpTierOf(
  permission: string,
  operation: string | readonly string[] | undefined,
): AdminStepUpTier | null {
  const entry = DISPLAY_BY_KEY.get(permission);
  if (entry === undefined) throw new Error(`admin: unknown permission point ${permission}`);
  const named: readonly string[] =
    operation === undefined ? [] : typeof operation === 'string' ? [operation] : operation;
  const special = entry.operations.filter((item) => named.includes(item.operation));
  if (special.length === 0) return entry.step_up_tier;
  return special.reduce<AdminStepUpTier | null>(
    (top, item) =>
      item.tier !== null && (top === null || TIER_RANK[item.tier] > TIER_RANK[top])
        ? item.tier
        : top,
    null,
  );
}

/** Stable stand-in for the operationId a strict token binds to when there is none. */
function fallbackBindingKey(
  points: readonly string[],
  operation: string | readonly string[] | undefined,
): string {
  const named: readonly string[] =
    operation === undefined ? [] : typeof operation === 'string' ? [operation] : operation;
  return named.length === 0
    ? `permission:${points.join(',')}`
    : `permission:${points.join(',')}#${named.join(',')}`;
}

export function createAdminPermissionGuard(deps: {
  readonly clock: Clock;
  readonly redis: RedisNamespace;
  /** B1-34h voiding instants (namespace admin-auth); the admin entry always passes it. */
  readonly revocations?: AdminRevocations;
  /** Admin sessions (namespace admin-auth): the session check of step 3 and the sudo window. */
  readonly sessions?: AdminSessions;
}): AdminPermissionGuard {
  const gate = createAdminStepUpGate(deps);

  return {
    async run(request, business) {
      const { principal, permission, operationId, operation, readOnly } = request;
      const traceId = request.traceId ?? randomUUID();
      const points = typeof permission === 'string' ? [permission] : permission;
      const [first] = points;
      if (first === undefined) throw new Error('admin: empty permission selection');
      if (operationId === undefined) {
        // No contract operation (no explicit operationId, the matched route is not in the
        // contract table): the point's display tier decides, with the point-list rules as before.
        let fallbackTier: AdminStepUpTier | null = null;
        if (typeof permission !== 'string' && readOnly !== true) {
          fallbackTier = displayStepUpTierOf(first, operation);
          if (points.some((point) => displayStepUpTierOf(point, operation) !== fallbackTier)) {
            throw new Error('admin: permission selection has differing step-up tiers');
          }
        }
        if (!principal.isSuper && !points.some((point) => principal.permissions.includes(point))) {
          throw permissionDenied(traceId);
        }
        if (readOnly === true) return await business();
        if (typeof permission === 'string') {
          fallbackTier = displayStepUpTierOf(permission, operation);
        }
        if (fallbackTier === null) return await business();
        return await gate.run(
          {
            principal,
            tier: fallbackTier,
            operationId: fallbackBindingKey(points, operation),
            headers: request.headers,
            traceId,
          },
          business,
        );
      }
      if (!principal.isSuper && !points.some((point) => principal.permissions.includes(point))) {
        throw permissionDenied(traceId);
      }
      const tier = adminStepUpTierOf(operationId, operation);
      if (readOnly === true) {
        // A read-only check never verifies; a listed operation marked so is a wiring error.
        if (tier !== null) throw new Error(`admin: ${operationId} needs ${tier}, not read-only`);
        return await business();
      }
      if (tier === null) return await business();
      return await gate.run(
        { principal, tier, operationId, headers: request.headers, traceId },
        business,
      );
    },
  };
}
