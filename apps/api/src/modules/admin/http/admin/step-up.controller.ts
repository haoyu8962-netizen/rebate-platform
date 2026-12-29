// /admin/v1 step-up and me/permissions (F1-06l; contract operations adminSendStepUpSms,
// adminStepUp, adminGetMyPermissions). Served by the admin entry only. The admin request check
// (application/admin-check.ts) has already refused a source outside the whitelist (10403) and
// verified the admin_token, its session and its account (10001) before the body schema ran; the
// handlers only take the principal and the parameters, call the use case and map its answer.
// F1-06zz: a replayed authenticator code is 20003 with data.reason=totp_used and is written to the
// server log only (app, account, step); the SMS branch's 20003 stays without a reason.
import {
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Optional,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import {
  adminPrincipal,
  contractRouteSchema,
  fieldsErrorEnvelope,
  ROOT_LOGGER,
  type CheckedRequest,
} from '../../../platform/index.ts';
import type {
  AdminCaller,
  AdminStepUpService,
  SendStepUpSmsResult,
  StepUpResult,
} from '../../application/admin-step-up.ts';
import { ADMIN_MESSAGES, isStepUpWaived } from '../../application/admin-check.ts';
import { verifyPhoneMissing } from '../../application/permission-guard.ts';
import { ADMIN_STEP_UP } from '../../application/tokens.ts';
import { logTotpReplay, type TotpReplayLog } from './auth.controller.ts';

type SendResponse = Schema<'SendSmsCodeResponse'>;
type StepUpResponse = Schema<'AdminStepUpResponse'>;
type MeResponse = Schema<'AdminMeResponse'>;

interface AdminRequest<Body> extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  /** Client address as Fastify derived it (TRUSTED_PROXIES aware). */
  readonly ip: string;
  readonly body: Body;
}

interface HeaderReply {
  header(name: string, value: string): unknown;
}

/** Fallback texts (clients show their dictionary text error.<code>). */
const MESSAGES = Object.freeze({
  20002: '验证码错误，请重新输入',
  20003: '验证码已失效，请重新获取',
  // BR-TEXT-14 表 B error.20003.totp_used.
  totp_used: '这个动态码刚刚已经用过，请等验证器换出下一个码后再输入',
  42901: '操作太频繁，请稍后再试',
  50001: '服务繁忙，请稍后再试',
});

function caller(request: AdminRequest<unknown>): AdminCaller {
  const principal = adminPrincipal(request);
  // Unreachable behind the admin token check; never answer for an unchecked request.
  if (principal === undefined) throw new Error('admin: step-up without a verified admin_token');
  return {
    appId: principal.appId,
    adminId: principal.adminId,
    sessionId: principal.sessionId,
    ip: request.ip,
    ...(isStepUpWaived(principal) ? { stepUpWaived: true } : {}),
  };
}

function failure(
  result: Exclude<SendStepUpSmsResult | StepUpResult, { code: 0 }>,
  traceId: string,
): HttpException {
  switch (result.code) {
    case 10001:
      return new HttpException({ code: 10001, msg: ADMIN_MESSAGES[10001], trace_id: traceId }, 401);
    case 10003:
      // No registered verify phone (a business precondition, not a tier; BR-ID-34 / BR-ID-45).
      return verifyPhoneMissing(traceId);
    case 20002:
      return new HttpException({ code: 20002, msg: MESSAGES[20002], trace_id: traceId }, 400);
    case 20003:
      if ('reason' in result) {
        return new HttpException(
          {
            code: 20003,
            msg: MESSAGES[result.reason],
            data: { reason: result.reason },
            trace_id: traceId,
          },
          400,
        );
      }
      return new HttpException({ code: 20003, msg: MESSAGES[20003], trace_id: traceId }, 400);
    case 42901:
      return new HttpException({ code: 42901, msg: MESSAGES[42901], trace_id: traceId }, 429);
    case 50001:
      return new HttpException({ code: 50001, msg: MESSAGES[50001], trace_id: traceId }, 500);
  }
}

@Controller('admin/v1')
export class AdminStepUpController {
  readonly #logger: TotpReplayLog | null;

  constructor(
    @Inject(ADMIN_STEP_UP) private readonly stepUp: AdminStepUpService,
    @Optional() @Inject(ROOT_LOGGER) logger?: TotpReplayLog | null,
  ) {
    this.#logger = logger ?? null;
  }

  /** adminSendStepUpSms: a code to the account's registered verify phone. */
  @Post('auth/step-up/sms-codes')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminSendStepUpSms'))
  async sendSms(
    @Req() request: AdminRequest<unknown>,
    @Res({ passthrough: true }) reply: HeaderReply,
  ): Promise<SendResponse> {
    const result = await this.stepUp.sendSms(caller(request));
    if (result.code !== 0) {
      if (result.code === 42901) reply.header('Retry-After', String(result.retryAfterSec));
      throw failure(result, request.id);
    }
    return {
      code: 0,
      msg: '',
      data: { resend_after_sec: result.resendAfterSec, expires_in_sec: result.expiresInSec },
      trace_id: request.id,
    };
  }

  /** adminStepUp: an authenticator or SMS code (by method) → a step_up_token for sudo / strict. */
  @Post('auth/step-up')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminStepUp'))
  async verify(
    @Req() request: AdminRequest<Schema<'AdminStepUpRequest'>>,
    @Res({ passthrough: true }) reply: HeaderReply,
  ): Promise<StepUpResponse> {
    reply.header('Cache-Control', 'no-store');
    // The verification method is `method`, or its legacy name `tier` (CT-24zzv); when both are
    // sent and differ, `method` wins and is the only one verified. Neither → 20001 [method].
    const method = request.body.method ?? request.body.tier;
    if (method === undefined) {
      const { statusCode, body } = fieldsErrorEnvelope(['method'], request.id);
      throw new HttpException(body, statusCode);
    }
    const who = caller(request);
    const result = await this.stepUp.stepUp(who, method, request.body.code);
    if (result.code === 20003 && 'reason' in result) {
      logTotpReplay(this.#logger, { appId: who.appId, adminId: who.adminId, step: 'step_up' });
    }
    if (result.code !== 0) throw failure(result, request.id);
    const { step_up_token, expire_at } = result.grant;
    // tier echoes the request's method (record only).
    return {
      code: 0,
      msg: '',
      data: { step_up_token, tier: method, expire_at },
      trace_id: request.id,
    };
  }

  /** adminGetMyPermissions: the account, its permission points and their step-up tiers. */
  @Get('me/permissions')
  @HttpCode(200)
  @RouteSchema(contractRouteSchema('adminGetMyPermissions'))
  async me(@Req() request: AdminRequest<unknown>): Promise<MeResponse> {
    const result = await this.stepUp.me(caller(request));
    if (result.code !== 0) throw failure(result, request.id);
    const { me } = result;
    return {
      code: 0,
      msg: '',
      data: {
        admin_id: me.admin_id,
        username: me.username,
        is_super: me.is_super,
        verify_phone_masked: me.verify_phone_masked,
        permissions: me.permissions.map((entry) => ({
          key: entry.key,
          step_up_tier: entry.step_up_tier,
          step_up_operations: entry.step_up_operations.map((item) => ({
            operation: item.operation,
            tier: item.tier,
          })),
        })),
        // Sent only when true (contract): absent is today's behaviour.
        ...(me.totp_unbound === true ? { totp_unbound: true as const } : {}),
        ...(me.two_factor_off === true ? { two_factor_off: true as const } : {}),
        ...(me.step_up_waived === true ? { step_up_waived: true as const } : {}),
      },
      trace_id: request.id,
    };
  }
}
