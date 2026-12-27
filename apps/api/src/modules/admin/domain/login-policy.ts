// Values and pure rules of the admin console login (08 BR-ID-34; orchestrator ruling F1-06k §9.2).
// Pure module (no decorators, erasable syntax, no I/O).
import { BlockList, isIP } from 'node:net';

/** `instant` plus `ms` as a new Date (the Clock's instant is never modified). */
export function later(instant: Date, ms: number): Date {
  const result = structuredClone(instant);
  result.setTime(instant.getTime() + ms);
  return result;
}

/** Consecutive failures (wrong password, wrong login code, wrong binding code) that lock. */
export const ADMIN_LOCK_THRESHOLD = 5;
/** Lock duration (BR-ID-34: 30 minutes). */
export const ADMIN_LOCK_MS = 30 * 60 * 1000;
/** Lifetime of a login ticket (ruling §9.2 #2: 5 minutes). */
export const ADMIN_TICKET_TTL_MS = 5 * 60 * 1000;
/** Absolute lifetime of an admin_token (BR-ID-34: 8 hours). */
export const ADMIN_TOKEN_TTL_SEC = 8 * 60 * 60;
/** Idle timeout of an admin session (BR-ID-34: 30 minutes without a checked request). */
export const ADMIN_IDLE_TIMEOUT_SEC = 30 * 60;
/**
 * Whether an admin session record is live at `nowMs` by the Clock (BR-ID-34: 8 hours absolute,
 * 30 minutes idle): before its absolute expiry and less than the idle timeout after its last
 * checked request. The admin entry's token check and the sudo window judge it alike.
 */
export function adminSessionLive(
  session: { readonly expiresAtMs: number; readonly lastSeenMs: number },
  nowMs: number,
): boolean {
  return session.expiresAtMs > nowMs && nowMs - session.lastSeenMs < ADMIN_IDLE_TIMEOUT_SEC * 1000;
}

/** Audience of every admin_token (02 §12.1). */
export const ADMIN_TOKEN_AUDIENCE = 'admin';
/** Issuer of every admin_token. */
export const ADMIN_TOKEN_ISSUER = 'couli-admin';

/** New password composition (ruling §9.2 #4; server-defined, BR-ID-34 fixes none). */
export const ADMIN_PASSWORD_MIN_LENGTH = 10;
export const ADMIN_PASSWORD_MAX_LENGTH = 128;

/** The environments where switching an account's login second step off has any effect. */
const SECOND_FACTOR_OPTIONAL_ENVS: readonly string[] = Object.freeze(['local', 'test', 'staging']);

/**
 * The one policy of the per-account switch admin_users.login_2fa_enabled: the login second step
 * (and with it the step-up) is off only when the account's switch is exactly false and the process
 * runs in one of the named environments. An allow-list: production, an unknown or a missing
 * environment, and a switch that was not read all keep the second step. Every consumer (login,
 * request check, account views, the switch itself) asks this function.
 */
export function loginSecondFactorOff(
  appEnv: string | undefined,
  login2faEnabled: boolean | undefined,
): boolean {
  return (
    appEnv !== undefined &&
    SECOND_FACTOR_OPTIONAL_ENVS.includes(appEnv) &&
    login2faEnabled === false
  );
}

/**
 * The steps a login ticket can be issued for (contract enum admin_login_step). `session`: no
 * further step, the ticket is exchanged for the session at once.
 */
export type AdminLoginStep = 'totp' | 'change_password' | 'bind_totp' | 'session';

/** Account state the first step reads to choose the next step. */
export interface AdminStepState {
  readonly passwordMustChange: boolean;
  readonly totpBound: boolean;
  /** Result of loginSecondFactorOff for the account as read; absent counts as not off. */
  readonly secondFactorOff?: boolean;
}

/**
 * Initial password first; then nothing more when the second step is off for the account, else the
 * binding, then the dynamic code (BR-ID-34 细则).
 */
export function nextLoginStep(state: AdminStepState): AdminLoginStep {
  if (state.passwordMustChange) return 'change_password';
  if (state.secondFactorOff === true) return 'session';
  return state.totpBound ? 'totp' : 'bind_totp';
}

/** True while `lockedUntil` lies after `now` (a lock that has ended counts as none). */
export function isLocked(lockedUntil: Date | null, now: Date): boolean {
  return lockedUntil !== null && lockedUntil.getTime() > now.getTime();
}

/**
 * Length and the account name only; «differs from the initial password» needs the stored hash and
 * is checked by the use case. Characters are counted as code points.
 */
export function newPasswordShapeOk(newPassword: string, loginName: string): boolean {
  const length = [...newPassword].length;
  return (
    length >= ADMIN_PASSWORD_MIN_LENGTH &&
    length <= ADMIN_PASSWORD_MAX_LENGTH &&
    newPassword !== loginName
  );
}

/** Loopback sources, the only ones allowed in local / test without ADMIN_IP_ALLOWLIST. */
const LOOPBACK = Object.freeze(['127.0.0.0/8', '::1']);

/**
 * The admin whitelist (BR-ID-34; 02 §12.5) over the validated ADMIN_IP_ALLOWLIST items, or the
 * loopback addresses when there is none. An IPv4-mapped IPv6 address is judged as its IPv4 form.
 */
export function createIpAllowlist(
  entries: readonly string[] | null,
): (ip: string | undefined) => boolean {
  const list = new BlockList();
  for (const entry of entries ?? LOOPBACK) {
    const slash = entry.indexOf('/');
    const address = slash === -1 ? entry : entry.slice(0, slash);
    const type = isIP(address) === 4 ? 'ipv4' : 'ipv6';
    if (slash === -1) list.addAddress(address, type);
    else list.addSubnet(address, Number(entry.slice(slash + 1)), type);
  }
  return (ip) => {
    if (typeof ip !== 'string') return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    const address = mapped === null ? ip : mapped[1]!;
    const family = isIP(address);
    if (family === 0) return false;
    return list.check(address, family === 4 ? 'ipv4' : 'ipv6');
  };
}
