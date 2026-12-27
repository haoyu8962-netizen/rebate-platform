// B1-38: contract operation openCampaign (POST /v1/campaigns/{campaign_id}/open): x-auth login,
// x-signed, x-idempotent, version gate — all applied by the platform from the contract before this
// controller runs. The body has no identity, address or no_rebate field (BR-ATTR-05, BR-ATTR-29);
// identity comes from the server-side CallerContext inside the use case. Use-case refusals keep
// their code and HTTP status.
import { Controller, HttpCode, HttpException, Inject, Post, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import { contractRouteSchema } from '../../../platform/index.ts';
import { ActivityOpenService, type ActivityOpenInput } from '../../application/activity-open.ts';

type CampaignOpenResponse = Schema<'CampaignOpenResponse'>;

/** What this controller reads of the Fastify request, already checked by the route schema. */
export interface ActivityOpenHttpRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly params: { readonly campaign_id: string };
  readonly body: Schema<'CampaignOpenRequest'>;
}

function header(request: ActivityOpenHttpRequest, name: string): string {
  const value = request.headers[name];
  return typeof value === 'string' ? value : '';
}

/**
 * Nest's decorators are applied as plain calls below (not decorator syntax), as the open's
 * controller: linking's index is reachable from the test project.
 */
export class ActivityOpenController {
  readonly #activities: ActivityOpenService;

  constructor(activities: ActivityOpenService) {
    this.#activities = activities;
  }

  async open(request: ActivityOpenHttpRequest): Promise<CampaignOpenResponse> {
    const result = await this.#activities.open({
      campaignId: request.params.campaign_id,
      body: { installed: request.body.installed ?? 'unknown' },
      idempotencyKey: header(request, 'idempotency-key'),
      // The caller's X-Trace-Id (schema-checked) when given, else the id genReqId assigned.
      traceId: header(request, 'x-trace-id') || request.id,
      client: header(request, 'x-platform') as ActivityOpenInput['client'],
    });
    if (result.status === 200 && result.envelope.code === 0) {
      return result.envelope as unknown as CampaignOpenResponse;
    }
    throw new HttpException(result.envelope, result.status);
  }
}

{
  const prototype = ActivityOpenController.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'open')!;
  Inject(ActivityOpenService)(ActivityOpenController, undefined, 0);
  Req()(prototype, 'open', 0);
  Post('campaigns/:campaign_id/open')(prototype, 'open', descriptor);
  HttpCode(200)(prototype, 'open', descriptor);
  RouteSchema(contractRouteSchema('openCampaign'))(prototype, 'open', descriptor);
  Controller('v1')(ActivityOpenController);
}
