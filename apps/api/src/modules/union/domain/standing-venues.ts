// B1-38b (08 BR-WATCH-22): the venues a union keeps open without any dates. The list is fixed here: no
// table, no collection, no admin entry. The pdd ones are the consumer channels of
// pdd.ddk.rp.prom.url.generate that answered a link on 2026-12-29 (specs/union/pdd.md).
import type { RegisteredPlatform } from './types.ts';

export interface StandingVenue {
  /** What openCampaign takes and links.sub_scene keeps: never change or reuse one. */
  readonly campaignId: string;
  readonly platform: RegisteredPlatform;
  readonly title: string;
  /** What convertActivity takes. Never sent to a client. */
  readonly targetRef: string;
}

export const STANDING_VENUES: readonly StandingVenue[] = [
  {
    campaignId: '01a2be3d-0600-76b1-999f-50d982b6c1f1',
    platform: 'pdd',
    title: '千万补贴',
    targetRef: 'rp:16',
  },
  {
    campaignId: '01a2be3d-0601-7457-83d5-c11842fb2500',
    platform: 'pdd',
    title: '母婴馆',
    targetRef: 'rp:39',
  },
  {
    campaignId: '01a2be3d-0602-7f6f-a5f0-2a67b84b2ca0',
    platform: 'pdd',
    title: '超级红包 9.9',
    targetRef: 'rp:42',
  },
  {
    campaignId: '01a2be3d-0603-7949-ba44-3294cddad85b',
    platform: 'pdd',
    title: '大促会场',
    targetRef: 'rp:46',
  },
  {
    campaignId: '01a2be3d-0604-75bd-a9f8-a47e5ece156d',
    platform: 'pdd',
    title: '限时秒杀',
    targetRef: 'rp:56',
  },
  {
    campaignId: '01a2be3d-0605-7501-934f-2a1ac9ca3eb7',
    platform: 'pdd',
    title: '超级补贴',
    targetRef: 'rp:58',
  },
  {
    campaignId: '01a2be3d-0606-7dba-977a-3605f1a05a25',
    platform: 'pdd',
    title: '天降惊喜券',
    targetRef: 'rp:59',
  },
];
