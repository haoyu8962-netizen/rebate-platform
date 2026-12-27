// B1-38: "remind me when it starts" (BR-WATCH-22). The user's own explicit action only; a row is
// one pending reminder and is deleted when it fires, expires or is cancelled.
import { createHash } from 'node:crypto';
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import { sql, type Kysely, type Transaction } from 'kysely';
import { newUuidV7, type Clock } from '../../platform/index.ts';
import type { RegisteredPlatform } from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { dateAt } from '../price-trend/window.ts';
import { CampaignError } from './errors.ts';
import { openSwitch, REMIND_LEAD_MS, REMIND_SWITCH, type RecordCampaignStarting } from './types.ts';
import { campaignPhase, campaignSwitchOn, campaignView } from './view.ts';

/** Pending reminders of one user in one app. */
export const MAX_CAMPAIGN_REMINDERS = 100;

/** Later than this after the start a reminder is no longer worth sending. */
const REMIND_LATE_MS = 60 * 60_000;
const SCAN_BATCH = 200;
/** Bounds each lock wait of one reminder, so a stuck row never holds up the whole scan. */
const SCAN_LOCK_TIMEOUT = '3s';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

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

function lockKey(...identity: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify(identity))
    .digest()
    .readBigInt64BE(0)
    .toString();
}

/** Serialises the cap check of a user's sets, and a set with the account deletion cleanup. */
async function lockRemindersOfUser(
  trx: Transaction<DB>,
  appId: string,
  userId: string,
): Promise<void> {
  const key = lockKey('catalog.campaign_reminders', appId, userId.toLowerCase());
  await sql`SELECT pg_advisory_xact_lock(${key}::bigint)`.execute(trx);
}

/** Ten minutes before the current start, or when it was set if that is later. */
function remindAt(createdAt: Date, startAt: Date): string {
  return toPlusEight(Math.max(createdAt.getTime(), startAt.getTime() - REMIND_LEAD_MS));
}

export function createCampaignReminders(options: CampaignRemindersOptions): CampaignReminders {
  const { db, clock, config } = options;
  return {
    async list(appId, userId) {
      const rows = await db
        .withSchema('app')
        .selectFrom('campaign_reminders as r')
        .innerJoin('campaigns as c', 'c.id', 'r.campaign_id')
        .select([
          'r.created_at as reminder_created_at',
          'c.id',
          'c.platform',
          'c.title',
          'c.summary',
          'c.rules',
          'c.cover_url',
          'c.start_at',
          'c.end_at',
          'c.target_ref',
        ])
        .where('r.app_id', '=', appId)
        .where('r.user_id', '=', userId)
        .where('c.hidden_reason', 'is', null)
        .orderBy('c.start_at')
        .orderBy('c.id')
        .execute();
      const now = clock.now();
      const open = new Map<string, boolean>();
      for (const row of rows) {
        // Only collected campaigns have a venue, so the platform is a registered one.
        if (row.target_ref === null || open.has(row.platform)) continue;
        if (campaignPhase(row, now) !== 'ongoing') continue;
        const key = openSwitch(row.platform as RegisteredPlatform);
        open.set(row.platform, await campaignSwitchOn(config, appId, key));
      }
      return {
        items: rows.map((row) => ({
          remind_at: remindAt(row.reminder_created_at, row.start_at),
          campaign: campaignView(row, now, open.get(row.platform) ?? false),
        })),
      };
    },

    async set(appId, userId, campaignId) {
      // Read before the transaction: the reader may need a connection of the same pool.
      if (!(await campaignSwitchOn(config, appId, REMIND_SWITCH))) {
        throw new CampaignError(30149, { reason: 'remind_disabled' });
      }
      if (!UUID.test(campaignId)) throw new CampaignError(30701);
      return db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          await lockRemindersOfUser(trx, appId, userId);
          const app = trx.withSchema('app');
          const campaign = await app
            .selectFrom('campaigns')
            .select(['id', 'start_at'])
            .where('app_id', '=', appId)
            .where('id', '=', campaignId)
            .where('hidden_reason', 'is', null)
            .executeTakeFirst();
          if (campaign === undefined) throw new CampaignError(30701);
          const now = clock.now();
          if (campaign.start_at.getTime() <= now.getTime()) {
            throw new CampaignError(30149, { reason: 'already_started' });
          }
          const mine = app
            .selectFrom('campaign_reminders as r')
            .where('r.app_id', '=', appId)
            .where('r.user_id', '=', userId);
          const existing = await mine
            .select('r.created_at')
            .where('r.campaign_id', '=', campaign.id)
            .executeTakeFirst();
          if (existing === undefined) {
            // Those the list shows: a hidden campaign's reminder cannot be cancelled there.
            const { n } = await mine
              .innerJoin('campaigns as c', 'c.id', 'r.campaign_id')
              .where('c.hidden_reason', 'is', null)
              .select((eb) => eb.fn.countAll<string>().as('n'))
              .executeTakeFirstOrThrow();
            if (Number(n) >= MAX_CAMPAIGN_REMINDERS) {
              throw new CampaignError(30149, { reason: 'reminder_limit' });
            }
            await app
              .insertInto('campaign_reminders')
              .values({
                id: newUuidV7(now),
                app_id: appId,
                user_id: userId,
                campaign_id: campaign.id,
                created_at: now,
              })
              .execute();
          }
          return {
            campaign_id: campaign.id,
            remind_at: remindAt(existing?.created_at ?? now, campaign.start_at),
          };
        });
    },

    async remove(appId, userId, campaignId) {
      if (!UUID.test(campaignId)) return;
      await db
        .withSchema('app')
        .deleteFrom('campaign_reminders')
        .where('app_id', '=', appId)
        .where('user_id', '=', userId)
        .where('campaign_id', '=', campaignId)
        .execute();
    },
  };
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

/** The row went away while its message was being written: roll the message back. */
class ReminderGone extends Error {}

/** Name and code only: a database error's message or detail may name the user. */
function errorFields(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) return { error_name: typeof error };
  const code = (error as { code?: unknown }).code;
  return { error_name: error.name, ...(typeof code === 'string' ? { error_code: code } : {}) };
}

export function createCampaignReminderScan(
  options: CampaignReminderScanOptions,
): CampaignReminderScan {
  const { db, clock, config, record, reachable, logger } = options;

  /** Ended, or started too long ago: never sent, whatever the switch says. */
  const expired = (row: { readonly start_at: Date; readonly end_at: Date }, now: Date): boolean =>
    row.end_at.getTime() <= now.getTime() ||
    now.getTime() - row.start_at.getTime() > REMIND_LATE_MS;

  async function settle(trx: Transaction<DB>, id: string, on: boolean): Promise<void> {
    await sql`SELECT set_config('lock_timeout', ${SCAN_LOCK_TIMEOUT}, true)`.execute(trx);
    // One worker per reminder. An advisory lock, not FOR UPDATE SKIP LOCKED: couli_app has no
    // UPDATE grant on the table, which PostgreSQL requires for any row lock clause.
    const key = lockKey('catalog.campaign_reminder_scan', id);
    const lock = await sql<{
      acquired: boolean;
    }>`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS acquired`.execute(trx);
    if (lock.rows[0]?.acquired !== true) return;
    const app = trx.withSchema('app');
    const reminder = await app
      .selectFrom('campaign_reminders')
      .select(['app_id', 'user_id', 'campaign_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (reminder === undefined) return;
    // Locked until the commit: the campaign cannot be moved or hidden while its message is being
    // written.
    const campaign = await app
      .selectFrom('campaigns')
      .select(['title', 'start_at', 'end_at', 'hidden_reason'])
      .where('id', '=', reminder.campaign_id)
      .forShare()
      .executeTakeFirstOrThrow();
    // Judged now, not when the run began: the campaign may have moved, or ended meanwhile.
    const now = clock.now();
    if (campaign.start_at.getTime() - REMIND_LEAD_MS > now.getTime()) return;
    const late = expired(campaign, now);
    if (!late && !on) return;
    const send =
      !late &&
      campaign.hidden_reason === null &&
      (await reachable(trx, reminder.app_id, reminder.user_id));
    // The message before the delete: its foreign key locks the users row, which the account
    // deletion cleanup also takes before the reminders, so the two never deadlock.
    if (send) {
      await record(trx, {
        appId: reminder.app_id,
        userId: reminder.user_id,
        reminderId: id,
        title: campaign.title,
        startAt: campaign.start_at,
        now,
      });
    }
    const deleted = await app
      .deleteFrom('campaign_reminders')
      .where('id', '=', id)
      .executeTakeFirst();
    // Cancelled by the user meanwhile: nothing may be sent.
    if (send && deleted.numDeletedRows === 0n) throw new ReminderGone();
  }

  return {
    async runDue() {
      const now = clock.now();
      const startBy = dateAt(now, now.getTime() + REMIND_LEAD_MS);
      let after: string | null = null;
      for (;;) {
        let query = db
          .withSchema('app')
          .selectFrom('campaign_reminders as r')
          .innerJoin('campaigns as c', 'c.id', 'r.campaign_id')
          .select(['r.id', 'r.app_id', 'c.start_at', 'c.end_at'])
          .where('c.start_at', '<=', startBy)
          .orderBy('r.id')
          .limit(SCAN_BATCH);
        // Past the previous batch: a reminder that failed or is kept is not met again in this run.
        if (after !== null) query = query.where('r.id', '>', after);
        const batch: { id: string; app_id: string; start_at: Date; end_at: Date }[] =
          await query.execute();
        for (const row of batch) {
          // Read for every reminder, so switching it off stops a long run at once. Off: the row
          // stays until it expires.
          const on = await campaignSwitchOn(config, row.app_id, REMIND_SWITCH);
          if (!on && !expired(row, clock.now())) continue;
          try {
            await db
              .transaction()
              .setIsolationLevel('read committed')
              .execute((trx) => settle(trx, row.id, on));
          } catch (error: unknown) {
            if (error instanceof ReminderGone) continue;
            logger.warn(
              { code: 'CAMPAIGN_REMINDER_FAILED', app_id: row.app_id, ...errorFields(error) },
              'catalog: campaign reminder not settled, retried on the next scan',
            );
          }
        }
        const last = batch.at(-1);
        if (last === undefined || batch.length < SCAN_BATCH) return;
        after = last.id;
      }
    },
  };
}

/** Catalog's share of the account deletion cleanup, on the caller's transaction. */
export async function deleteCampaignRemindersForUser(
  trx: Transaction<DB>,
  input: { readonly appId: string; readonly userId: string },
): Promise<void> {
  await lockRemindersOfUser(trx, input.appId, input.userId);
  await trx
    .withSchema('app')
    .deleteFrom('campaign_reminders')
    .where('app_id', '=', input.appId)
    .where('user_id', '=', input.userId)
    .execute();
}
