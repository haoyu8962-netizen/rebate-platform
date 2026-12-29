// B1-38b: the standing venues (08 BR-WATCH-22): venues a union keeps open without any dates. Contract:
// listCampaignVenues; one is entered with openCampaign, like any campaign (BR-ATTR-29).
import type { CatalogConfigReader } from '../ports.ts';
import type { Platform } from '../../union/index.ts';

export interface CampaignVenue {
  /** What openCampaign takes; fixed for good. */
  readonly campaign_id: string;
  readonly platform: Platform;
  readonly title: string;
}

export interface CampaignVenues {
  /** The venues of the platforms whose campaign.open.enabled.<platform> is on. */
  list(appId: string): Promise<{ items: CampaignVenue[] }>;
}

export function createCampaignVenues(options: {
  readonly config: Pick<CatalogConfigReader, 'configValue'>;
}): CampaignVenues {
  void options;
  throw new Error('NotImplemented');
}
