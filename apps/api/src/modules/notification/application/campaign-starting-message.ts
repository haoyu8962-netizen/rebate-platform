// B1-38: the CAMPAIGN_STARTING in-app message (inbox only; no push, no sms), written on the
// caller's transaction. Dedupe key `campaign_start:<reminderId>`: one reminder is told once.
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';

export interface CampaignStartingRecordInput {
  readonly appId: string;
  readonly userId: string;
  readonly reminderId: string;
  readonly title: string;
  readonly startAt: Date;
  readonly now: Date;
}

/** True when a message was written. */
export function recordCampaignStartingMessage(
  trx: Transaction<DB>,
  input: CampaignStartingRecordInput,
): Promise<boolean> {
  void trx;
  void input;
  return Promise.reject(new Error('NotImplemented'));
}
