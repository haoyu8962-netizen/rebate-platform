// B1-38: the public reads of the campaigns (getCampaignCalendar, listCampaigns) and CampaignOf for
// linking's venue open. Days are Beijing days (+08:00); a campaign belongs to every day its
// [start_at, end_at) touches. phase and openable are judged from the injected Clock on every call.
import type { DB } from '@couli/db';
import type { Schema } from '@couli/contracts-ts';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { CatalogConfigReader } from '../ports.ts';
import type { CampaignOf } from './types.ts';

export interface CampaignReadsOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly config: CatalogConfigReader;
}

export interface CampaignListQuery {
  /** YYYY-MM-DD, a Beijing day. */
  readonly date: string;
  readonly platform?: Schema<'PlatformCode'>;
  readonly cursor?: string;
  /** 1–50; default 20. */
  readonly limit?: number;
}

export interface CampaignReads {
  calendar(appId: string, dateFrom: string, dateTo: string): Promise<Schema<'CampaignCalendar'>>;
  list(appId: string, query: CampaignListQuery): Promise<Schema<'CampaignList'>>;
}

export function createCampaignReads(options: CampaignReadsOptions): CampaignReads {
  void options;
  throw new Error('NotImplemented');
}

export function createCampaignOf(db: Kysely<DB>): CampaignOf {
  void db;
  throw new Error('NotImplemented');
}
