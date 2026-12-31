// B2-03l: the admin commission rule versions (contract CT-24zzw, tag admin-commission-rules; 08
// BR-CALC-22, BR-CALC-11, BR-CALC-06, BR-CALC-07; D10-4147, D10-4150, D10-4160) — GET / POST
// /admin/v1/commission-rules, GET / DELETE …/{rule_version_id}, GET …/validation, POST …/trials,
// …/publish and …/revoke. Mounted only by CommissionAdminModule on the admin entry. The admin
// request check has verified the admin_token and the route schema the path, query and body before
// this runs (a body the schema refuses is 20001 with data.fields and no reason). The operation
// guard checks the account and the permission point: the list and the detail with config.business
// or fund.view, read only; every other operation config.business. No step-up (specs/step-up.yaml
// does not list these operations, BR-ID-34) and no Idempotency-Key. Only authorisation, the
// parameters, the call into application/rule-publication.ts (its runner) and the mapping of its
// diagnostics to the contract's codes live here; the actor is the guard's verified account.
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import {
  AdminOperationGuard,
  contractRouteSchema,
  type AdminActor,
  type CheckedRequest,
} from '../../../platform/index.ts';
import { toChinaIso } from '../../domain/rule-trial.ts';
import {
  RulePublicationError,
  problemsOf,
  type RulePublicationRunner,
  type RuleTrialResult,
  type RuleTrialTotals,
  type RuleVersionDetail,
  type RuleVersionHeader,
} from '../../application/rule-publication.ts';

/** Nest token of the runner (fails closed when the entry has no database). */
export const COMMISSION_RULE_RUNNER = Symbol('COMMISSION_RULE_RUNNER');

/** Nest token of the publishers' names (F1-08czq). */
export const COMMISSION_ADMIN_NAMES = Symbol('COMMISSION_ADMIN_NAMES');

/** admin_id → name to show; an account that no longer exists is left out. */
export type CommissionAdminNames = (
  appId: string,
  adminIds: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

/** specs/permissions.yaml (04 §11.2): config.business writes; fund.view also reads. */
const WRITE = 'config.business';
const READ = ['config.business', 'fund.view'] as const;

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;

export interface CommissionRulesRequest extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  readonly ip?: string;
}

export interface CommissionRuleListRawQuery {
  readonly page?: number;
  readonly page_size?: number;
  readonly status?: 'draft' | 'published' | 'revoked';
}

/** The operation a refusal comes from: the same diagnostic maps differently (CT-24zzw). */
export type CommissionRuleOperation =
  'list' | 'detail' | 'create' | 'validate' | 'trial' | 'publish' | 'revoke' | 'remove';

type Envelope<T> = { code: 0; msg: string; data: T; trace_id: string };
type VersionJson = Schema<'AdminCommissionRuleVersion'>;
type TrialTotalsJson = Schema<'AdminCommissionRuleTrialTotals'>;

const PARAM_MSG = '参数校验失败';
const CONFLICT_MSG = '状态已变化，请刷新后重试';

function iso(value: Date | null): string | null {
  return value === null ? null : toChinaIso(value);
}

/** A stored value the contract requires but the row lacks: a data problem, 50001. */
function present<T>(value: T | null, what: string, id: string): T {
  if (value === null) throw new Error(`commission: rule version ${id} has no ${what}`);
  return value;
}

/** The version header as the contract shows it (BR-CALC-22, BR-CALC-11). */
export function versionJson(header: RuleVersionHeader): VersionJson {
  const { row } = header;
  const id = row.rule_version_id;
  return {
    rule_version_id: id,
    version_no: present(row.version_no, 'version_no', id),
    note: row.note,
    status: row.status as VersionJson['status'],
    // Null only for a draft that takes effect on publishing (BR-CALC-22).
    effective_from:
      row.status === 'draft'
        ? iso(row.effective_from)
        : toChinaIso(present(row.effective_from, 'effective_from', id)),
    base_version_id: row.base_version_id,
    indirect_enabled: row.indirect_enabled,
    drafter_id: row.drafter_id,
    publisher_id: row.publisher_id,
    created_at: toChinaIso(row.created_at),
    published_at: iso(row.published_at),
    revoked_at: iso(row.revoked_at),
    in_effect: header.inEffect,
  };
}

export function detailJson(detail: RuleVersionDetail): Schema<'AdminCommissionRuleVersionDetail'> {
  return {
    ...versionJson(detail),
    rules: detail.content.rules.map((r) => ({
      platform: r.platform,
      level: r.level,
      order_type: r.order_type,
      r_own_bp: r.r_own_bp,
      r_direct_bp: r.r_direct_bp,
      r_indirect_bp: r.r_indirect_bp,
    })),
    reserves: detail.content.reserves.map((r) => ({
      platform: r.platform,
      reserve_bp: r.reserve_bp,
    })),
  };
}

function totalsJson(totals: RuleTrialTotals): TrialTotalsJson {
  return {
    reserve_bp: totals.reserveBp,
    reserve_fen: totals.reserveFen,
    own_fen: totals.ownFen,
    direct_fen: totals.directFen,
    indirect_fen: totals.indirectFen,
    platform_retain_fen: totals.platformRetainFen,
  };
}

export function trialJson(trial: RuleTrialResult): Schema<'AdminCommissionRuleTrial'> {
  return {
    trial_id: trial.trialId,
    sample_from: toChinaIso(trial.sampleFrom),
    sample_to: toChinaIso(trial.sampleTo),
    sample_count: trial.sampleCount,
    expires_at: toChinaIso(trial.expiresAt),
    report: {
      platforms: trial.report.platforms.map((p) => ({
        platform: p.platform as Schema<'PlatformCode'>,
        current: p.current === null ? null : totalsJson(p.current),
        draft: totalsJson(p.draft),
      })),
    },
  };
}

function fieldsRefusal(fields: readonly string[], traceId: string, reason?: string) {
  return new HttpException(
    {
      code: 20001,
      msg: PARAM_MSG,
      data: { fields: [...fields], ...(reason === undefined ? {} : { reason }) },
      trace_id: traceId,
    },
    400,
  );
}

function conflict(resource: string, traceId: string, reason?: string) {
  return new HttpException(
    {
      code: 20902,
      msg: CONFLICT_MSG,
      data: { resource, ...(reason === undefined ? {} : { reason }) },
      trace_id: traceId,
    },
    409,
  );
}

const VERSION = 'commission_rule_version';
const TRIAL = 'commission_rule_trial';

/**
 * The service's diagnostic as the contract's refusal for this operation (x-error-codes and the
 * operation descriptions of CT-24zzw; error-codes.yaml 20001 / 20902). Anything else — TRIAL_FAILED
 * (a sample that cannot be split), a data problem, a database error — goes on as is: 50001.
 */
export function refusalOf(
  error: unknown,
  operation: CommissionRuleOperation,
  traceId: string,
): unknown {
  if (!(error instanceof RulePublicationError)) return error;
  const creating = operation === 'create';
  switch (error.code) {
    case 'VERSION_NOT_FOUND':
      return fieldsRefusal([creating ? 'base_version_id' : 'rule_version_id'], traceId);
    case 'BASE_VERSION_MISMATCH':
      return creating
        ? fieldsRefusal(['base_version_id'], traceId)
        : conflict(VERSION, traceId, 'base_version_changed');
    case 'NOTE_TOO_LONG':
      return fieldsRefusal(['note'], traceId);
    case 'ILLEGAL_TRANSITION':
      // Saving: the generated machine refused DRAFT_CREATED — a programming error, 50001.
      return creating ? error : conflict(VERSION, traceId);
    case 'VERSION_ALREADY_EFFECTIVE':
      return conflict(VERSION, traceId, 'already_effective');
    case 'TRIAL_NOT_FOUND':
    case 'TRIAL_DRAFT_MISMATCH':
      return fieldsRefusal(['trial_id'], traceId);
    case 'TRIAL_EXPIRED':
      return conflict(TRIAL, traceId, 'trial_expired');
    case 'TRIAL_SAMPLE_CHANGED':
      return conflict(TRIAL, traceId, 'trial_sample_changed');
    case 'TRIAL_FAILED':
      return error;
    default:
      // A content check (RuleVersionValidationCode): on saving only the six unstorable ones reach
      // here; at the trial and publishing any failed check of …/validation.
      if (error.fields.length === 0) return error;
      return fieldsRefusal(error.fields, traceId, 'commission_rule_invalid');
  }
}

function ipOf(request: CommissionRulesRequest): string | null {
  return typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null;
}

export class AdminCommissionRulesController {
  readonly #guard: AdminOperationGuard;
  readonly #rules: RulePublicationRunner;
  readonly #names: CommissionAdminNames;

  constructor(
    guard: AdminOperationGuard,
    rules: RulePublicationRunner,
    names: CommissionAdminNames,
  ) {
    this.#guard = guard;
    this.#rules = rules;
    this.#names = names;
  }

  /**
   * Adds publisher_name. Reads only: a write has committed by the time it answers, and must not be
   * reported as failed because a name could not be read.
   */
  async #named<T extends VersionJson>(appId: string, versions: readonly T[]): Promise<T[]> {
    const ids = versions.flatMap((v) => (v.publisher_id === null ? [] : [v.publisher_id]));
    const names = ids.length === 0 ? new Map<string, string>() : await this.#names(appId, ids);
    return versions.map((v) => ({
      ...v,
      publisher_name: v.publisher_id === null ? null : (names.get(v.publisher_id) ?? null),
    }));
  }

  list(
    request: CommissionRulesRequest,
    query: CommissionRuleListRawQuery,
  ): Promise<Schema<'AdminCommissionRuleVersionListResponse'>> {
    return this.run(request, 'list', async (actor) => {
      const page = query?.page ?? DEFAULT_PAGE;
      const pageSize = query?.page_size ?? DEFAULT_PAGE_SIZE;
      const result = await this.#rules.list({
        appId: actor.appId,
        status: query?.status ?? null,
        page,
        pageSize,
      });
      return {
        items: await this.#named(actor.appId, result.items.map(versionJson)),
        page,
        page_size: pageSize,
        total: result.total,
      };
    });
  }

  detail(
    request: CommissionRulesRequest,
    id: string,
  ): Promise<Schema<'AdminCommissionRuleVersionDetailResponse'>> {
    return this.run(request, 'detail', async (actor) => {
      const detail = detailJson(await this.#rules.detail({ appId: actor.appId, versionId: id }));
      const [named] = await this.#named(actor.appId, [detail]);
      return named!;
    });
  }

  create(
    request: CommissionRulesRequest,
    body: Schema<'AdminCommissionRuleDraftRequest'>,
  ): Promise<Schema<'AdminCommissionRuleVersionDetailResponse'>> {
    return this.run(request, 'create', async (actor) =>
      detailJson(
        await this.#rules.create({
          appId: actor.appId,
          actor: { adminUserId: actor.adminId },
          ip: ipOf(request),
          // The route schema checked the date-time format; one without +08:00 (BR-CALC-11) fails as
          // INVALID_EFFECTIVE_FROM in the service. Null: takes effect on publishing (BR-CALC-22).
          effectiveFrom: body.effective_from,
          baseVersionId: body.base_version_id,
          indirectEnabled: body.indirect_enabled,
          note: body.note ?? null,
          rules: body.rules.map((r) => ({
            platform: r.platform,
            level: r.level,
            order_type: r.order_type,
            r_own_bp: BigInt(r.r_own_bp),
            r_direct_bp: BigInt(r.r_direct_bp),
            r_indirect_bp: BigInt(r.r_indirect_bp),
          })),
          reserves: body.reserves.map((r) => ({
            platform: r.platform,
            reserve_bp: BigInt(r.reserve_bp),
          })),
        }),
      ),
    );
  }

  validate(
    request: CommissionRulesRequest,
    id: string,
  ): Promise<Schema<'AdminCommissionRuleValidationResponse'>> {
    return this.run(request, 'validate', async (actor) => {
      const result = await this.#rules.validate({
        appId: actor.appId,
        actor: { adminUserId: actor.adminId },
        ip: ipOf(request),
        draftId: id,
      });
      return {
        valid: result.ok,
        problems: problemsOf(result) as Schema<'AdminCommissionRuleProblem'>[],
      };
    });
  }

  trial(
    request: CommissionRulesRequest,
    id: string,
  ): Promise<Schema<'AdminCommissionRuleTrialResponse'>> {
    return this.run(request, 'trial', async (actor) =>
      trialJson(
        await this.#rules.trial({
          appId: actor.appId,
          actor: { adminUserId: actor.adminId },
          ip: ipOf(request),
          draftId: id,
        }),
      ),
    );
  }

  publish(
    request: CommissionRulesRequest,
    id: string,
    body: Schema<'AdminCommissionRulePublishRequest'>,
  ): Promise<Schema<'AdminCommissionRuleVersionResponse'>> {
    return this.run(request, 'publish', async (actor) =>
      versionJson(
        await this.#rules.publish({
          appId: actor.appId,
          actor: { adminUserId: actor.adminId },
          ip: ipOf(request),
          draftId: id,
          trialId: body.trial_id,
        }),
      ),
    );
  }

  revoke(
    request: CommissionRulesRequest,
    id: string,
  ): Promise<Schema<'AdminCommissionRuleVersionResponse'>> {
    return this.run(request, 'revoke', async (actor) =>
      versionJson(
        await this.#rules.revoke({
          appId: actor.appId,
          actor: { adminUserId: actor.adminId },
          ip: ipOf(request),
          versionId: id,
        }),
      ),
    );
  }

  remove(
    request: CommissionRulesRequest,
    id: string,
  ): Promise<Schema<'AdminCommissionRuleDeletedResponse'>> {
    return this.run(request, 'remove', async (actor) => {
      const deleted = await this.#rules.remove({
        appId: actor.appId,
        actor: { adminUserId: actor.adminId },
        ip: ipOf(request),
        draftId: id,
      });
      return { rule_version_id: deleted.ruleVersionId, deleted_at: toChinaIso(deleted.deletedAt) };
    });
  }

  private async run<T>(
    request: CommissionRulesRequest,
    operation: CommissionRuleOperation,
    business: (actor: AdminActor) => Promise<T>,
  ): Promise<Envelope<T>> {
    const readOnly = operation === 'list' || operation === 'detail';
    let response: Envelope<T> | undefined;
    await this.#guard.run(
      { request, permission: readOnly ? READ : WRITE, readOnly },
      async (actor) => {
        try {
          const data = await business(actor);
          response = { code: 0, msg: '', data, trace_id: request.id };
          return { statusCode: 200, body: response };
        } catch (error: unknown) {
          throw refusalOf(error, operation, request.id);
        }
      },
    );
    if (response === undefined) {
      throw new Error('commission: admin guard returned without an answer');
    }
    return response;
  }
}

// Plain decorator calls, as the other admin controllers (no parameter decorators in source).
{
  const prototype = AdminCommissionRulesController.prototype;
  const ID = ':rule_version_id';
  const routes = [
    ['list', 'Get', '', 'adminListCommissionRuleVersions', ['query']],
    ['create', 'Post', '', 'adminCreateCommissionRuleDraft', ['body']],
    ['detail', 'Get', ID, 'adminGetCommissionRuleVersion', ['id']],
    ['remove', 'Delete', ID, 'adminDeleteCommissionRuleDraft', ['id']],
    ['validate', 'Get', `${ID}/validation`, 'adminValidateCommissionRuleDraft', ['id']],
    ['trial', 'Post', `${ID}/trials`, 'adminRunCommissionRuleTrial', ['id']],
    ['publish', 'Post', `${ID}/publish`, 'adminPublishCommissionRuleVersion', ['id', 'body']],
    ['revoke', 'Post', `${ID}/revoke`, 'adminRevokeCommissionRuleVersion', ['id']],
  ] as const;
  const verbs = { Get, Post, Delete };
  Inject(AdminOperationGuard)(AdminCommissionRulesController, undefined, 0);
  Inject(COMMISSION_RULE_RUNNER)(AdminCommissionRulesController, undefined, 1);
  Inject(COMMISSION_ADMIN_NAMES)(AdminCommissionRulesController, undefined, 2);
  for (const [name, method, path, operationId, args] of routes) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Req()(prototype, name, 0);
    args.forEach((arg, index) => {
      if (arg === 'query') Query()(prototype, name, index + 1);
      else if (arg === 'body') Body()(prototype, name, index + 1);
      else Param('rule_version_id')(prototype, name, index + 1);
    });
    verbs[method](path)(prototype, name, descriptor);
    if (method === 'Post') HttpCode(200)(prototype, name, descriptor);
    RouteSchema(contractRouteSchema(operationId))(prototype, name, descriptor);
  }
  Controller('admin/v1/commission-rules')(AdminCommissionRulesController);
}
