// B1-38: the shared types of the marketing campaigns (08 BR-WATCH-22, BR-ATTR-29; tables of
// migration 0169). Storage and collection: store.ts, collect.ts; calendar: calendar.ts; reminders:
// reminders.ts. Contract: getCampaignCalendar, listCampaigns, the campaign-reminders operations and
// /admin/v1/campaigns; openCampaign is linking's, over CampaignOf.
import type { DB } from '@couli/db';
import type { Transaction } from 'kysely';
import type { Platform, RegisteredPlatform } from '../../union/index.ts';

/** Switches of the three functions (content's switch registry); on only for the JSON value true. */
export const collectSwitch = (platform: RegisteredPlatform): string =>
  `campaign.collect.enabled.${platform}`;
export const openSwitch = (platform: RegisteredPlatform): string =>
  `campaign.open.enabled.${platform}`;
export const REMIND_SWITCH = 'campaign.remind.enabled';

/** A reminder fires this long before the campaign's start_at. */
export const REMIND_LEAD_MS = 10 * 60_000;

/** What linking needs to enter one campaign's venue; hidden and unknown campaigns are null. */
export interface CampaignForOpen {
  readonly campaignId: string;
  readonly platform: Platform;
  /** null: shown in the calendar only, never enterable. */
  readonly targetRef: string | null;
  /** null: a standing venue, open at any time (B1-38b). */
  readonly startAt: Date | null;
  readonly endAt: Date | null;
}

/** Read only, scoped by app; a campaign id that is no UUID is null without a query. */
export type CampaignOf = (appId: string, campaignId: string) => Promise<CampaignForOpen | null>;

/** One reminder that fires now. */
export interface CampaignStarting {
  readonly appId: string;
  readonly userId: string;
  /** Names the message's dedupe key: one reminder is told once. */
  readonly reminderId: string;
  readonly title: string;
  readonly startAt: Date;
  /** The remind_at the user was answered; a retried set answers it again. */
  readonly plannedAt: Date;
  /** The injected Clock's instant of the sending. */
  readonly now: Date;
}

/**
 * The remind_at of a reminder whose message was already sent, or null (notification's
 * readCampaignStartingPlannedAt, injected by app.module: importing notification here would close
 * the cycle catalog → notification → linking → catalog). Read only, on the caller's transaction.
 */
export type SentCampaignReminder = (
  trx: Transaction<DB>,
  input: Pick<CampaignStarting, 'appId' | 'userId' | 'reminderId'>,
) => Promise<Date | null>;

/**
 * Writes the in-app message of a starting campaign on the caller's transaction (notification's
 * recordCampaignStartingMessage, injected by app.module). False when it was already written.
 */
export type RecordCampaignStarting = (
  trx: Transaction<DB>,
  input: CampaignStarting,
) => Promise<boolean>;
