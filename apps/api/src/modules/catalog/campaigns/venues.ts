// B1-38b: the standing venues (08 BR-WATCH-22): venues a union keeps open without any dates. Contract:
// listCampaignVenues; one is entered with openCampaign, like any campaign (BR-ATTR-29).
import { STANDING_VENUES, type Platform } from '../../union/index.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { openSwitch, type CampaignForOpen } from './types.ts';
import { campaignSwitchOn } from './view.ts';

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
  const { config } = options;
  return {
    async list(appId) {
      const platforms = [...new Set(STANDING_VENUES.map((venue) => venue.platform))];
      const states = await Promise.all(
        platforms.map(async (platform) => ({
          platform,
          on: await campaignSwitchOn(config, appId, openSwitch(platform)),
        })),
      );
      const open = new Set(states.filter(({ on }) => on).map(({ platform }) => platform));
      return {
        items: STANDING_VENUES.filter((venue) => open.has(venue.platform)).map((venue) => ({
          campaign_id: venue.campaignId,
          platform: venue.platform,
          title: venue.title,
        })),
      };
    },
  };
}

/** A standing venue as linking enters it: no table row, open at any time. */
export function standingVenueOf(campaignId: string): CampaignForOpen | null {
  const id = campaignId.toLowerCase();
  const venue = STANDING_VENUES.find((one) => one.campaignId === id);
  if (venue === undefined) return null;
  return {
    campaignId: venue.campaignId,
    platform: venue.platform,
    targetRef: venue.targetRef,
    startAt: null,
    endAt: null,
  };
}
