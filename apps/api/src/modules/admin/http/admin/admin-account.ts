// What the /admin/v1 account controllers share (admins, verify-phone, two-factor): the contract's
// AdminAccount body and running a handler behind the step-up its operation is listed with.
import type { Schema } from '@couli/contracts-ts';
import type { AdminPrincipal } from '../../../platform/index.ts';
import type { AdminAccountView } from '../../application/admin-accounts-read.ts';
import type { AdminStepUpGate } from '../../application/permission-guard.ts';
import { adminStepUpTierOf } from '../../domain/step-up-catalog.ts';

type Account = Schema<'AdminAccount'>;

/** Reads and writes carry row_version, the CAS value of adminSaveAdminPermissions. */
export function toAccount(view: AdminAccountView): Account {
  return {
    admin_id: view.adminId,
    username: view.username,
    // Omitted when never set (contract: clients then show username).
    ...(view.displayName === null ? {} : { display_name: view.displayName }),
    is_super: view.isSuper,
    status: view.status as Account['status'],
    totp_bound: view.totpBound,
    // Sent only when true (contract).
    ...(view.twoFactorOff === true ? { two_factor_off: true as const } : {}),
    verify_phone_masked: view.verifyPhoneMasked,
    locked_until: view.lockedUntil === null ? null : view.lockedUntil.toISOString(),
    permissions: view.permissions,
    created_at: view.createdAt.toISOString(),
    row_version: view.rowVersion,
  };
}

/**
 * Runs `write` behind the step-up of the contract operation `operationId` as specs/step-up.yaml
 * lists it (BR-ID-34; not listed: none, no gate). A refusal is thrown by `write` inside the gate,
 * so it keeps the step-up token usable.
 */
export async function runStepped<T extends { readonly code: number }>(
  gate: AdminStepUpGate,
  request: {
    readonly id: string;
    readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  },
  /** The attached principal itself: it carries the issuance and the waiver the gate judges. */
  principal: () => AdminPrincipal,
  operationId: string,
  write: () => Promise<T>,
): Promise<T> {
  const tier = adminStepUpTierOf(operationId);
  if (tier === null) return await write();
  let response: T | undefined;
  await gate.run(
    {
      principal: principal(),
      tier,
      operationId,
      headers: request.headers,
      traceId: request.id,
    },
    async () => {
      response = await write();
      return { statusCode: 200, body: response };
    },
  );
  if (response === undefined) throw new Error('admin: step-up gate returned without an answer');
  return response;
}
