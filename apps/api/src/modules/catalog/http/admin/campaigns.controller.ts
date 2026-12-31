// B1-38: /admin/v1/campaigns* (adminListCampaigns, adminCreateCampaign, adminUpdateCampaign).
// 04 §11.2 content.page, no step-up: the list passes `readOnly: true`. The contract's route schema
// has validated the query and the bodies (20001) before a handler runs; each handler runs inside
// platform's AdminOperationGuard, so nothing is read before the permission passes; the app and the
// admin are the guard's actor, never request fields. Admin entry only (CatalogAdminModule).
//
// Nest's decorators are applied as plain calls below, as in product-pools.controller.ts.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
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
import type {
  CampaignAdmin,
  CampaignAdminActor,
  CampaignAdminQuery,
} from '../../campaigns/admin.ts';
import { campaignRefusal } from '../campaign-refusal.ts';

/** Nest injection token of the console use case (built by CatalogAdminModule). */
export const CAMPAIGN_ADMIN = Symbol('CATALOG_CAMPAIGN_ADMIN');

export interface CampaignAdminRequest extends CheckedRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  /** Client address as resolved by platform's trusted-proxy setting (audit only). */
  readonly ip?: string;
}

type Envelope<T> = { code: 0; msg: string; data: T; trace_id: string };

const PERMISSION = 'content.page';

export class AdminCampaignsController {
  readonly #guard: AdminOperationGuard;
  readonly #campaigns: CampaignAdmin;

  constructor(guard: AdminOperationGuard, campaigns: CampaignAdmin) {
    this.#guard = guard;
    this.#campaigns = campaigns;
  }

  /** adminListCampaigns. */
  list(
    request: CampaignAdminRequest,
    query: CampaignAdminQuery,
  ): Promise<Envelope<Schema<'AdminCampaignList'>>> {
    return this.#run(request, true, (actor) => this.#campaigns.list(actor, query ?? {}));
  }

  /** adminCreateCampaign. */
  create(
    request: CampaignAdminRequest,
    body: Schema<'AdminCampaignCreateRequest'>,
  ): Promise<Envelope<Schema<'AdminCampaign'>>> {
    return this.#run(request, false, (actor) => this.#campaigns.create(actor, body));
  }

  /** adminUpdateCampaign. */
  update(
    request: CampaignAdminRequest,
    campaignId: string,
    body: Schema<'AdminCampaignUpdateRequest'>,
  ): Promise<Envelope<Schema<'AdminCampaign'>>> {
    return this.#run(request, false, (actor) => this.#campaigns.update(actor, campaignId, body));
  }

  async #run<T>(
    request: CampaignAdminRequest,
    readOnly: boolean,
    work: (actor: CampaignAdminActor) => Promise<T>,
  ): Promise<Envelope<T>> {
    let response: Envelope<T> | undefined;
    await this.#guard.run(
      readOnly
        ? { request, permission: PERMISSION, readOnly: true }
        : { request, permission: PERMISSION },
      async (actor) => {
        try {
          const data = await work(actorOf(actor, request));
          response = { code: 0, msg: '', data, trace_id: request.id };
          return { statusCode: 200, body: response };
        } catch (error: unknown) {
          throw campaignRefusal(error, request.id);
        }
      },
    );
    if (response === undefined) throw new Error('catalog: admin guard returned without the call');
    return response;
  }
}

/** The guard's verified actor; the request contributes only its address for the audit row. */
function actorOf(actor: AdminActor, request: CampaignAdminRequest): CampaignAdminActor {
  return {
    appId: actor.appId,
    adminId: actor.adminId,
    ip: typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null,
  };
}

{
  const prototype = AdminCampaignsController.prototype;
  const routes = [
    ['list', 'Get', '', 'adminListCampaigns', ['query']],
    ['create', 'Post', '', 'adminCreateCampaign', ['body']],
    ['update', 'Patch', ':campaign_id', 'adminUpdateCampaign', ['campaign_id', 'body']],
  ] as const;
  const verbs = { Get, Post, Patch };
  Inject(AdminOperationGuard)(AdminCampaignsController, undefined, 0);
  Inject(CAMPAIGN_ADMIN)(AdminCampaignsController, undefined, 1);
  for (const [name, method, path, operationId, args] of routes) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Req()(prototype, name, 0);
    args.forEach((arg, index) => {
      if (arg === 'query') Query()(prototype, name, index + 1);
      else if (arg === 'body') Body()(prototype, name, index + 1);
      else Param(arg)(prototype, name, index + 1);
    });
    verbs[method](path)(prototype, name, descriptor);
    if (method === 'Post') HttpCode(200)(prototype, name, descriptor);
    RouteSchema(contractRouteSchema(operationId))(prototype, name, descriptor);
  }
  Controller('admin/v1/campaigns')(AdminCampaignsController);
}
