// B1-38: one stored campaign as clients see it. phase and openable are judged at the instant the
// caller read from the injected Clock; no upstream address is ever part of the view (BR-ATTR-29).
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import type { Selectable } from 'kysely';
import { isRegisteredPlatform } from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { openSwitch } from './types.ts';

export type CampaignRow = Selectable<DB['campaigns']>;

/** What the view reads of a row. */
export type CampaignViewRow = Pick<
  CampaignRow,
  | 'id'
  | 'platform'
  | 'title'
  | 'summary'
  | 'rules'
  | 'cover_url'
  | 'start_at'
  | 'end_at'
  | 'target_ref'
>;

/** On only for the stored JSON value true; missing, unreadable or anything else is off. */
export async function campaignSwitchOn(
  config: Pick<CatalogConfigReader, 'configValue'>,
  appId: string,
  key: string,
): Promise<boolean> {
  try {
    return (await config.configValue(appId, key))?.value === true;
  } catch {
    return false;
  }
}

/** [start_at, end_at): the end instant itself is already over. */
export function campaignPhase(
  row: Pick<CampaignViewRow, 'start_at' | 'end_at'>,
  now: Date,
): Schema<'CampaignPhase'> {
  if (now.getTime() < row.start_at.getTime()) return 'upcoming';
  return now.getTime() < row.end_at.getTime() ? 'ongoing' : 'ended';
}

/** `openOn`: campaign.open.enabled of the row's platform. */
export function campaignView(row: CampaignViewRow, now: Date, openOn: boolean): Schema<'Campaign'> {
  const phase = campaignPhase(row, now);
  return {
    campaign_id: row.id,
    platform: row.platform as Schema<'PlatformCode'>,
    title: row.title,
    summary: row.summary,
    rules: row.rules,
    cover_url: row.cover_url,
    start_at: toPlusEight(row.start_at.getTime()),
    end_at: toPlusEight(row.end_at.getTime()),
    phase,
    openable: openOn && phase === 'ongoing' && row.target_ref !== null,
  };
}

/** The presenter of one response: each platform's open switch is read at most once, when needed. */
export function campaignPresenter(
  config: Pick<CatalogConfigReader, 'configValue'>,
  appId: string,
  now: Date,
): (row: CampaignViewRow) => Promise<Schema<'Campaign'>> {
  const switches = new Map<string, Promise<boolean>>();
  const openOn = (platform: string): Promise<boolean> => {
    if (!isRegisteredPlatform(platform)) return Promise.resolve(false);
    const known = switches.get(platform);
    if (known !== undefined) return known;
    const read = campaignSwitchOn(config, appId, openSwitch(platform));
    switches.set(platform, read);
    return read;
  };
  return async (row) => {
    const enterable = row.target_ref !== null && campaignPhase(row, now) === 'ongoing';
    return campaignView(row, now, enterable && (await openOn(row.platform)));
  };
}
