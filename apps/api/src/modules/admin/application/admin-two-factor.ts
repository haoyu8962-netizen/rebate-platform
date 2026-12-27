// The per-account switch of the login second step (admin_users.login_2fa_enabled; BR-ID-34;
// contract adminDisableMyTwoFactor, adminEnableMyTwoFactor, adminDisableAdminTwoFactor,
// adminEnableAdminTwoFactor). The admin request check has verified the caller (any signed-in
// account for its own switch, a super admin for another account's) and the controller runs the
// strict step-up of the two disable operations; this use case judges the environment and the
// values the route schema cannot, then calls the one write (../infra/admin-account-writes.ts).
//
// Switching off is refused wherever it would have no effect (loginSecondFactorOff: production, an
// unknown or a missing APP_ENV), with nothing read or written; switching on works everywhere.
//
// Pure module (no decorators, erasable syntax).
import type { Clock, FieldCrypto } from '../../platform/index.ts';
import { isAdminId } from '../domain/admin-view.ts';
import { loginSecondFactorOff } from '../domain/login-policy.ts';
import type { AdminAccountWrites } from '../infra/admin-account-writes.ts';
import {
  reasonOk,
  refusalOf,
  writtenAccountView,
  type AccountAnswer,
  type AdminActor,
} from './admin-accounts-write.ts';

/** This environment does not support switching the second step off: 50301. */
export interface TwoFactorUnsupported {
  readonly kind: 'unsupported';
}

/** The caller's account is gone, or the waiver its request passed on (its session is void): 10001. */
export interface CallerExpired {
  readonly kind: 'expired';
}

export type MyTwoFactorAnswer = { readonly kind: 'ok' } | TwoFactorUnsupported | CallerExpired;

export interface AdminTwoFactorService {
  /** Whether switching off is possible here; the disable operations refuse by it as well. */
  readonly canDisable: boolean;
  /** `waived` (both disables): the request passed the strict step-up on the caller's waiver. */
  disableMine(actor: AdminActor, waived: boolean): Promise<MyTwoFactorAnswer>;
  enableMine(actor: AdminActor): Promise<MyTwoFactorAnswer>;
  disableFor(
    actor: AdminActor,
    adminId: string,
    reason: string,
    waived: boolean,
  ): Promise<AccountAnswer | TwoFactorUnsupported | CallerExpired>;
  enableFor(
    actor: AdminActor,
    adminId: string,
    reason: string,
  ): Promise<AccountAnswer | CallerExpired>;
}

const UNSUPPORTED: TwoFactorUnsupported = Object.freeze({ kind: 'unsupported' });

export function createAdminTwoFactorService(deps: {
  readonly clock: Clock;
  readonly writes: Pick<AdminAccountWrites, 'setTwoFactor'>;
  readonly crypto: Pick<FieldCrypto, 'decrypt'>;
  /** APP_ENV; absent: switching off is refused. */
  readonly appEnv?: string;
}): AdminTwoFactorService {
  const { clock, writes, crypto, appEnv } = deps;
  const canDisable = loginSecondFactorOff(appEnv, false);

  const mine = async (
    actor: AdminActor,
    enabled: boolean,
    waived: boolean,
  ): Promise<MyTwoFactorAnswer> => {
    const result = await writes.setTwoFactor({
      appId: actor.appId,
      actor: actor.adminId,
      ip: actor.ip,
      adminId: actor.adminId,
      enabled,
      reason: null,
      waived,
    });
    return result.kind === 'written' ? { kind: 'ok' } : { kind: 'expired' };
  };

  const other = async (
    actor: AdminActor,
    adminId: string,
    reason: string,
    enabled: boolean,
    waived: boolean,
  ): Promise<AccountAnswer | CallerExpired> => {
    if (!reasonOk(reason)) return { kind: 'fields', fields: ['reason'] };
    if (!isAdminId(adminId)) return { kind: 'fields', fields: ['admin_id'] };
    const result = await writes.setTwoFactor({
      appId: actor.appId,
      actor: actor.adminId,
      ip: actor.ip,
      adminId,
      enabled,
      reason,
      waived,
    });
    if (result.kind === 'waiver_gone') return { kind: 'expired' };
    return result.kind === 'written'
      ? { kind: 'ok', account: writtenAccountView(result.row, clock.now(), crypto, appEnv) }
      : refusalOf(result.reason);
  };

  return {
    canDisable,
    disableMine: async (actor, waived) =>
      canDisable ? await mine(actor, false, waived) : UNSUPPORTED,
    // Switching on asks for no step-up, so no waiver was relied on.
    enableMine: (actor) => mine(actor, true, false),
    disableFor: async (actor, adminId, reason, waived) =>
      canDisable ? await other(actor, adminId, reason, false, waived) : UNSUPPORTED,
    enableFor: (actor, adminId, reason) => other(actor, adminId, reason, true, false),
  };
}
