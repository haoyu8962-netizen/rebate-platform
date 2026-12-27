// B1-38: "remind me when it starts" (BR-WATCH-22). The user's own explicit action only; a row is
// one pending reminder and is deleted when it fires, expires or is cancelled.
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import type { Kysely, Transaction } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { CatalogConfigReader } from '../ports.ts';
import type { RecordCampaignStarting } from './types.ts';

/** Pending reminders of one user in one app. */
export const MAX_CAMPAIGN_REMINDERS = 100;

export interface CampaignRemindersOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly config: CatalogConfigReader;
}

export interface CampaignReminders {
  list(appId: string, userId: string): Promise<Schema<'CampaignReminderList'>>;
  /** Setting it again answers the stored reminder. */
  set(appId: string, userId: string, campaignId: string): Promise<Schema<'CampaignReminder'>>;
  /** Succeeds when there is none. */
  remove(appId: string, userId: string, campaignId: string): Promise<void>;
}

export function createCampaignReminders(options: CampaignRemindersOptions): CampaignReminders {
  void options;
  throw new Error('NotImplemented');
}

export interface CampaignReminderScanOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  /** campaign.remind.enabled: off sends nothing and keeps the rows that have not expired. */
  readonly config: CatalogConfigReader;
  readonly record: RecordCampaignStarting;
  /** Whether the account may still be told (not deleted, not in the deletion cooling period). */
  readonly reachable: (trx: Transaction<DB>, appId: string, userId: string) => Promise<boolean>;
  readonly logger: {
    warn(fields: Readonly<Record<string, unknown>>, message: string): void;
  };
}

export interface CampaignReminderScan {
  /** Settles every due reminder, each in its own transaction; one failure never stops the rest. */
  runDue(): Promise<void>;
}

export function createCampaignReminderScan(
  options: CampaignReminderScanOptions,
): CampaignReminderScan {
  void options;
  throw new Error('NotImplemented');
}

/** Catalog's share of the account deletion cleanup, on the caller's transaction. */
export function deleteCampaignRemindersForUser(
  trx: Transaction<DB>,
  input: { readonly appId: string; readonly userId: string },
): Promise<void> {
  void trx;
  void input;
  return Promise.reject(new Error('NotImplemented'));
}
