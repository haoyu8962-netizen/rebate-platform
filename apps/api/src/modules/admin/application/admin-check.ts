// The admin entry's request check (F1-06k; 08 BR-ID-34; 02 §12.1 admin_token, §12.5 whitelist;
// ruling §9.2 #5–#7), installed by bootstrap at the pre-parsing registration point
// (platform/http/request-checks.ts) so that it answers before any body is parsed or validated:
//   1. every request on a /admin/v1 route (the login steps included): the client address
//      (`request.ip`, which only believes X-Forwarded-For behind TRUSTED_PROXIES) must be on the
//      whitelist, else 10403 data.reason=admin_ip_not_allowed — nothing else is read or counted;
//   2. a route whose contract x-auth is admin or super: `Authorization: Bearer <admin_token>` (one
//      header; never a cookie) must verify (HS256 admin key, aud=admin, 8 hours by the Clock), its
//      session must be live in Redis (not logged out, last checked request less than 30 minutes
//      ago by the Clock) and its account active, not locked and with a bound authenticator
//      (admin_users.totp_bound_at, B1-34h), and the token issued no earlier than the account's
//      voiding instant (disable, authenticator reset, initial password regeneration, a switch of
//      the login second step; ../infra/admin-revocations.ts); else 10001 without data.
//      The binding is not needed while the login second step is off for the account
//      (loginSecondFactorOff, never in production); when it is not off, a session that never
//      passed a second factor (secondFactorAtMs 0) is refused as well. A
//      passing request records its activity (the idle period restarts) and carries the
//      adminPrincipal, which also holds the verified issuance (issuedAtMs = iat × 1000, the value
//      compared with the voiding instant here) for the step-up gate's own session check
//      (./permission-guard.ts step 3), and stepUpWaived while the second step is off (judged per
//      request on the account as read, never stored in the session). A super route then needs a
//      super account: else 10403 data.reason=admin_permission_denied.
// Redis or the database failing is an error (50001), never a pass.
//
// No decorators. The 403 with data is an HttpException (a RequestRejection carries no data), as
// identity's h5 read-only rejection.
import { HttpException } from '@nestjs/common';
import {
  RequestRejection,
  contractAuthOf,
  type AdminPrincipal,
  type Clock,
  type RequestCheck,
  type RequestCheckInput,
} from '../../platform/index.ts';
import { adminSessionLive, isLocked, loginSecondFactorOff } from '../domain/login-policy.ts';
import type { AdminAccounts } from '../infra/admin-accounts.ts';
import { issuedBeforeVoid, type AdminRevocations } from '../infra/admin-revocations.ts';
import type { AdminSessions } from '../infra/admin-sessions.ts';
import { ADMIN_ACTIVE_STATUS } from './admin-login.ts';
import type { AdminTokens } from './admin-tokens.ts';

/** Fallback texts (clients show their dictionary text error.<code>). */
export const ADMIN_MESSAGES = Object.freeze({
  10001: '请先登录',
  10403: {
    admin_ip_not_allowed: '仅限公司网络访问',
    admin_permission_denied: '当前账号没有这项操作的权限，请联系超级管理员开通',
  },
});

const ADMIN_PREFIX = '/admin/v1/';
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/;

const marked = new WeakSet<RequestCheck>();

/** True for the check createAdminRequestCheck returns (bootstrap lets admin routes register). */
export function isAdminCheck(check: unknown): boolean {
  return typeof check === 'function' && marked.has(check as RequestCheck);
}

function forbidden(
  reason: keyof (typeof ADMIN_MESSAGES)[10403],
  request: RequestCheckInput,
): HttpException {
  return new HttpException(
    { code: 10403, msg: ADMIN_MESSAGES[10403][reason], data: { reason }, trace_id: request.id },
    403,
  );
}

/**
 * 401 / 10001 without data: the refusal of a request whose admin_token or admin session is not
 * valid. The step-up gate (./permission-guard.ts) answers a session it finds expired with this same
 * refusal, so both places give one answer.
 */
export const adminUnauthenticated = (): RequestRejection =>
  new RequestRejection(10001, 401, ADMIN_MESSAGES[10001]);

/**
 * The adminPrincipal this check attaches: the platform's AdminPrincipal plus the issuance of the
 * admin_token it verified (iat × 1000, epoch ms: the value compared with the account's voiding
 * instant here). Admin's own field: the platform carrier keeps the same object, so the step-up
 * gate compares the voiding instant with the very same issuance.
 */
export interface VerifiedAdminPrincipal extends AdminPrincipal {
  readonly issuedAtMs: number;
  /** Present, and true, only while the login second step is off for the account (no step-up). */
  readonly stepUpWaived?: true;
}

/** The verified issuance on an attached adminPrincipal (undefined when it carries none). */
export function verifiedIssuedAtMs(principal: AdminPrincipal): number | undefined {
  const value = (principal as Partial<VerifiedAdminPrincipal>).issuedAtMs;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Whether the check waived the step-up for this request's account (anything but true: no). */
export function isStepUpWaived(principal: AdminPrincipal): boolean {
  return (principal as Partial<VerifiedAdminPrincipal>).stepUpWaived === true;
}

export function createAdminRequestCheck(deps: {
  readonly clock: Clock;
  readonly allows: (ip: string | undefined) => boolean;
  readonly tokens: AdminTokens;
  readonly sessions: () => AdminSessions;
  readonly accounts: () => AdminAccounts;
  /** B1-34h voiding instants; the admin entry always passes it. */
  readonly revocations?: () => AdminRevocations;
  /** APP_ENV, for loginSecondFactorOff; absent: the second step is never off. */
  readonly appEnv?: string;
}): RequestCheck {
  const { clock, allows, tokens } = deps;

  const bearer = (request: RequestCheckInput): string | undefined => {
    const header = request.headers['authorization'];
    if (typeof header !== 'string') return undefined;
    return BEARER.exec(header)?.[1];
  };

  const check: RequestCheck = async (request) => {
    const template = request.routeTemplate;
    if (template === undefined || !template.startsWith(ADMIN_PREFIX)) return;
    if (!allows(request.ip)) throw forbidden('admin_ip_not_allowed', request);
    const auth = contractAuthOf(request.method, template);
    if (auth !== 'admin' && auth !== 'super') return;

    const token = bearer(request);
    if (token === undefined) throw adminUnauthenticated();
    const claims = await tokens.verify(token);
    if (claims === null) throw adminUnauthenticated();
    const sessions = deps.sessions();
    const session = await sessions.read(claims.sessionId);
    const now = clock.now().getTime();
    if (
      session === undefined ||
      session.adminId !== claims.adminId ||
      session.appId !== claims.appId ||
      !adminSessionLive(session, now)
    ) {
      throw adminUnauthenticated();
    }
    const account = await deps.accounts().byId(claims.appId, claims.adminId);
    const secondFactorOff = loginSecondFactorOff(deps.appEnv, account?.login2faEnabled);
    if (
      account === undefined ||
      account.status !== ADMIN_ACTIVE_STATUS ||
      (account.totpBoundAt === null && !secondFactorOff) ||
      // A password-only session does not outlive the switch being turned back on, also when its
      // login interleaved with that change and escaped the voiding instant.
      (session.secondFactorAtMs === 0 && !secondFactorOff) ||
      isLocked(account.lockedUntil, clock.now())
    ) {
      throw adminUnauthenticated();
    }
    // iat is whole seconds: a token of the voiding second counts as issued before it.
    const issuedAtMs = claims.issuedAt * 1000;
    if (deps.revocations !== undefined) {
      const voidedAt = await deps
        .revocations()
        .voidedAt({ appId: claims.appId, adminId: claims.adminId });
      if (issuedBeforeVoid(issuedAtMs, voidedAt)) throw adminUnauthenticated();
    }
    if (!(await sessions.touch(claims.sessionId, { ...session, lastSeenMs: now }))) {
      throw adminUnauthenticated();
    }
    if (auth === 'super' && !account.isSuper) throw forbidden('admin_permission_denied', request);
    const principal: VerifiedAdminPrincipal = {
      adminId: account.id,
      appId: account.appId,
      sessionId: claims.sessionId,
      isSuper: account.isSuper,
      issuedAtMs,
      ...(secondFactorOff ? { stepUpWaived: true as const } : {}),
    };
    request.adminPrincipal = principal;
  };
  marked.add(check);
  return check;
}
