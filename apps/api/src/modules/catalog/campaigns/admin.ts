// B1-38: the console's campaigns (permission point content.page): list, manual entry, and the
// partial update. Each write and its audit row commit together.
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import type { Kysely, Transaction } from 'kysely';
import type { AuditPort, Clock } from '../../platform/index.ts';

export interface CampaignAdminActor {
  readonly appId: string;
  readonly adminId: string;
  readonly ip: string | null;
}

export interface CampaignAdminQuery {
  readonly platform?: Schema<'PlatformCode'>;
  readonly source?: Schema<'CampaignSource'>;
  readonly hidden?: boolean;
  readonly page?: number;
  readonly page_size?: number;
}

export interface CampaignAdminOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly audit: (trx: Transaction<DB>) => AuditPort;
}

export interface CampaignAdmin {
  list(actor: CampaignAdminActor, query: CampaignAdminQuery): Promise<Schema<'AdminCampaignList'>>;
  create(
    actor: CampaignAdminActor,
    body: Schema<'AdminCampaignCreateRequest'>,
  ): Promise<Schema<'AdminCampaign'>>;
  update(
    actor: CampaignAdminActor,
    campaignId: string,
    body: Schema<'AdminCampaignUpdateRequest'>,
  ): Promise<Schema<'AdminCampaign'>>;
}

export function createCampaignAdmin(options: CampaignAdminOptions): CampaignAdmin {
  void options;
  throw new Error('NotImplemented');
}
