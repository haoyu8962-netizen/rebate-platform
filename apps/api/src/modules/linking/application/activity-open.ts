// B1-38: POST /v1/campaigns/{campaign_id}/open — enters a campaign's venue with the caller's own
// attribution (BR-ATTR-05, BR-ATTR-29). The converted address is handed out only when it carries
// the caller's attribution key; every other outcome is a refusal and no upstream address leaves.
import type { components } from '@couli/contracts-ts';
import type { HandlerResult } from '../../platform/index.ts';
import type { CampaignOf } from '../../catalog/index.ts';
import type { LinkOpenInput } from './link-open.ts';
import type { TaobaoLinkOpenOptions } from './link-open-taobao.ts';

export interface ActivityOpenInput {
  readonly campaignId: string;
  readonly body: components['schemas']['CampaignOpenRequest'];
  readonly idempotencyKey: string;
  readonly traceId: string;
  /** Server-resolved client (X-Platform), never a body field. */
  readonly client: LinkOpenInput['client'];
}

export type ActivityOpenOptions = Omit<TaobaoLinkOpenOptions, 'catalog' | 'prices' | 'flights'> & {
  readonly campaignOf: CampaignOf;
};

/** HTTP injection token. The controller takes identity from CallerContext, never body fields. */
export class ActivityOpenService {
  open(input: ActivityOpenInput): Promise<HandlerResult> {
    void input;
    return Promise.reject(new Error('linking: activity open is not composed in this process'));
  }
}

export function createActivityOpen(options: ActivityOpenOptions): ActivityOpenService {
  void options;
  throw new Error('NotImplemented');
}
