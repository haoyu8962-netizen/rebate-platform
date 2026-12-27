// /admin/v1 switch of the login second step (BR-ID-34; contract operations
// adminDisableMyTwoFactor, adminEnableMyTwoFactor, adminDisableAdminTwoFactor,
// adminEnableAdminTwoFactor). Served by the admin entry only. The admin request check
// (application/admin-check.ts) has already verified the admin_token (x-auth admin: any signed-in
// account; x-auth super: a super admin, else 10403) before the body schema ran. Both disable
// operations are strict (specs/step-up.yaml) and run inside the step-up gate, both enable
// operations are none. Where switching off is not supported (production) it is 50301 before the
// step-up is asked for: no code could help. The handlers only take the principal and the
// parameters, call the use case and map its answer.
import { Body, Controller, HttpCode, HttpException, Inject, Post, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import {
  adminPrincipal,
  contractRouteSchema,
  fieldsErrorEnvelope,
  type AdminPrincipal,
  type CheckedRequest,
} from '../../../platform/index.ts';
import type { AccountAnswer, AdminActor } from '../../application/admin-accounts-write.ts';
import {
  ADMIN_MESSAGES,
  isStepUpWaived,
  verifiedIssuedAtMs,
} from '../../application/admin-check.ts';
import type {
  AdminTwoFactorService,
  CallerExpired,
  MyTwoFactorAnswer,
  TwoFactorUnsupported,
} from '../../application/admin-two-factor.ts';
import type { AdminStepUpGate } from '../../application/permission-guard.ts';
import type { StepUpWaiver } from '../../infra/admin-account-writes.ts';
import { ADMIN_STEP_UP_GATE, ADMIN_TWO_FACTOR } from '../../application/tokens.ts';
import { runStepped, toAccount } from './admin-account.ts';

type AccountResponse = Schema<'AdminAccountResponse'>;
type EmptyResponse = Schema<'EmptyResponse'>;

/** Fallback texts (clients show their dictionary text error.<code>). */
const MESSAGES = Object.freeze({
  20902: '状态已变化，请刷新后重试',
  50301: '当前环境暂不支持关闭两步验证',
});

interface TwoFactorRequest extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  readonly params: { readonly admin_id?: string };
  readonly ip?: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

function principalOf(request: TwoFactorRequest): AdminPrincipal {
  const principal = adminPrincipal(request);
  // Unreachable behind the admin token check; never answer for an unchecked request.
  if (principal === undefined) throw new Error('admin: two-factor without a verified admin_token');
  return principal;
}

function actorOf(request: TwoFactorRequest): AdminActor {
  const principal = principalOf(request);
  return {
    appId: principal.appId,
    adminId: principal.adminId,
    ip: typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null,
  };
}

/** A refusal of the use case as the contract's error envelope. */
function refused(
  answer: Exclude<AccountAnswer | MyTwoFactorAnswer | TwoFactorUnsupported, { kind: 'ok' }>,
  traceId: string,
): HttpException {
  switch (answer.kind) {
    case 'fields': {
      const { statusCode, body } = fieldsErrorEnvelope(answer.fields, traceId);
      return new HttpException(body, statusCode);
    }
    case 'forbidden':
      return new HttpException(
        {
          code: 10403,
          msg: ADMIN_MESSAGES[10403].admin_permission_denied,
          data: { reason: 'admin_permission_denied' },
          trace_id: traceId,
        },
        403,
      );
    case 'expired':
      return new HttpException({ code: 10001, msg: ADMIN_MESSAGES[10001], trace_id: traceId }, 401);
    case 'conflict':
      return new HttpException(
        {
          code: 20902,
          msg: MESSAGES[20902],
          data: { resource: 'admin_account' },
          trace_id: traceId,
        },
        409,
      );
    case 'unsupported':
      return new HttpException({ code: 50301, msg: MESSAGES[50301], trace_id: traceId }, 503);
  }
}

@Controller('admin/v1')
export class AdminTwoFactorController {
  constructor(
    @Inject(ADMIN_TWO_FACTOR) private readonly service: AdminTwoFactorService,
    @Inject(ADMIN_STEP_UP_GATE) private readonly gate: AdminStepUpGate,
  ) {}

  /**
   * A disable: refused where unsupported, else `write` behind the operation's step-up. `write` is
   * handed the caller's waiver when the gate let the request pass on it, for the write to judge again.
   */
  private async disable<T extends { readonly code: number }>(
    request: TwoFactorRequest,
    operationId: string,
    write: (waiver: StepUpWaiver | null) => Promise<T>,
  ): Promise<T> {
    if (!this.service.canDisable) throw refused({ kind: 'unsupported' }, request.id);
    const principal = principalOf(request);
    return await runStepped(
      this.gate,
      request,
      () => principal,
      operationId,
      () => write(isStepUpWaived(principal) ? { issuedAtMs: verifiedIssuedAtMs(principal) } : null),
    );
  }

  private mine(request: TwoFactorRequest, answer: MyTwoFactorAnswer): EmptyResponse {
    if (answer.kind !== 'ok') throw refused(answer, request.id);
    return { code: 0, msg: '', data: {}, trace_id: request.id };
  }

  private account(
    request: TwoFactorRequest,
    answer: AccountAnswer | TwoFactorUnsupported | CallerExpired,
  ): AccountResponse {
    if (answer.kind !== 'ok') throw refused(answer, request.id);
    return { code: 0, msg: '', data: toAccount(answer.account), trace_id: request.id };
  }

  /** adminDisableMyTwoFactor: the caller's login asks for the password only; credentials void. */
  @Post('me/two-factor/disable')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminDisableMyTwoFactor'))
  async disableMine(@Req() request: TwoFactorRequest): Promise<EmptyResponse> {
    return this.disable(request, 'adminDisableMyTwoFactor', async (waiver) =>
      this.mine(request, await this.service.disableMine(actorOf(request), waiver)),
    );
  }

  /** adminEnableMyTwoFactor: the caller's next login asks for the second step again. */
  @Post('me/two-factor/enable')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminEnableMyTwoFactor'))
  async enableMine(@Req() request: TwoFactorRequest): Promise<EmptyResponse> {
    return this.mine(request, await this.service.enableMine(actorOf(request)));
  }

  /** adminDisableAdminTwoFactor: another account's switch off (super admin, reason). */
  @Post('admins/:admin_id/two-factor/disable')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminDisableAdminTwoFactor'))
  async disableFor(
    @Req() request: TwoFactorRequest,
    @Body() body: Schema<'AdminReasonRequest'>,
  ): Promise<AccountResponse> {
    return this.disable(request, 'adminDisableAdminTwoFactor', async (waiver) =>
      this.account(
        request,
        await this.service.disableFor(
          actorOf(request),
          request.params.admin_id ?? '',
          body.reason,
          waiver,
        ),
      ),
    );
  }

  /** adminEnableAdminTwoFactor: another account's switch on (super admin, reason). */
  @Post('admins/:admin_id/two-factor/enable')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminEnableAdminTwoFactor'))
  async enableFor(
    @Req() request: TwoFactorRequest,
    @Body() body: Schema<'AdminReasonRequest'>,
  ): Promise<AccountResponse> {
    return this.account(
      request,
      await this.service.enableFor(actorOf(request), request.params.admin_id ?? '', body.reason),
    );
  }
}
