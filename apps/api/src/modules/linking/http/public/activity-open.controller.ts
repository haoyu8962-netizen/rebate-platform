// B1-38: contract operation openCampaign (POST /v1/campaigns/{campaign_id}/open).
import type { Schema } from '@couli/contracts-ts';
import type { ActivityOpenService } from '../../application/activity-open.ts';

/** What this controller reads of the Fastify request, already checked by the route schema. */
export interface ActivityOpenHttpRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly params: { readonly campaign_id: string };
  readonly body: Schema<'CampaignOpenRequest'>;
}

export class ActivityOpenController {
  constructor(activities: ActivityOpenService) {
    void activities;
    throw new Error('NotImplemented');
  }

  open(request: ActivityOpenHttpRequest): Promise<Schema<'CampaignOpenResponse'>> {
    void request;
    throw new Error('NotImplemented');
  }
}
