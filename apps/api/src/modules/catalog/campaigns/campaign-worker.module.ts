// B1-38: the worker entry's campaign timer (BR-WATCH-22).
import type { DynamicModule } from '@nestjs/common';
import type { DB as Database } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { CatalogConfigReader } from '../ports.ts';
import type { CampaignReminderScanOptions } from './reminders.ts';

export interface CampaignWorkerOptions {
  /** Provides and exports GovernedUnion, the same module as CatalogWorkerModule's. */
  readonly ports: DynamicModule;
  /** content's configuration reader on the worker's handle. */
  readonly config: (db: Kysely<Database>, clock: Clock) => CatalogConfigReader;
  /** notification's recordCampaignStartingMessage. */
  readonly record: CampaignReminderScanOptions['record'];
  /** identity's answer whether the account may still be told. */
  readonly reachable: CampaignReminderScanOptions['reachable'];
}

export class CampaignWorkerModule {
  static forWorker(options: CampaignWorkerOptions): DynamicModule {
    void options;
    throw new Error('NotImplemented');
  }
}
