// B1-38: GET /v1/campaigns/calendar (getCampaignCalendar) and GET /v1/campaigns (listCampaigns),
// both anonymous (x-auth none): the app is the request's X-App-Id, nothing else of the caller is
// read. The contract's route schema has validated the query; the day window and the cursor are the
// use case's (20001). Entering a venue is linking's route.
// Nest metadata is applied below without decorator syntax (same as HotWordsController).
import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import { contractRouteSchema } from '../../../platform/index.ts';
import type { CampaignListQuery, CampaignReads } from '../../campaigns/calendar.ts';
import { campaignRefusal } from '../campaign-refusal.ts';

/** Nest injection token of the campaign reads (built by CatalogModule). */
export const CAMPAIGN_READS = Symbol('CATALOG_CAMPAIGN_READS');

interface CampaignsRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  /** X-App-Id, required and validated by the route schema. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export class CampaignsController {
  readonly #reads: CampaignReads;

  constructor(reads: CampaignReads) {
    this.#reads = reads;
  }

  calendar(
    request: CampaignsRequest,
    query: { readonly date_from: string; readonly date_to: string },
  ): Promise<Schema<'CampaignCalendarResponse'>> {
    return this.#answer(request, (appId) =>
      this.#reads.calendar(appId, query.date_from, query.date_to),
    );
  }

  list(
    request: CampaignsRequest,
    query: CampaignListQuery,
  ): Promise<Schema<'CampaignListResponse'>> {
    return this.#answer(request, (appId) => this.#reads.list(appId, query));
  }

  async #answer<T>(
    request: CampaignsRequest,
    read: (appId: string) => Promise<T>,
  ): Promise<{ code: 0; msg: string; data: T; trace_id: string }> {
    const appId = request.headers['x-app-id'];
    if (typeof appId !== 'string' || appId === '') {
      throw new Error('catalog: campaigns request carries no app scope');
    }
    try {
      return { code: 0, msg: '', data: await read(appId), trace_id: request.id };
    } catch (error: unknown) {
      throw campaignRefusal(error, request.id);
    }
  }
}

{
  const prototype = CampaignsController.prototype;
  const routes = [
    ['calendar', 'campaigns/calendar', 'getCampaignCalendar'],
    ['list', 'campaigns', 'listCampaigns'],
  ] as const;
  Inject(CAMPAIGN_READS)(CampaignsController, undefined, 0);
  for (const [name, path, operationId] of routes) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!;
    Req()(prototype, name, 0);
    Query()(prototype, name, 1);
    Get(path)(prototype, name, descriptor);
    RouteSchema(contractRouteSchema(operationId))(prototype, name, descriptor);
  }
  Controller('v1')(CampaignsController);
}
