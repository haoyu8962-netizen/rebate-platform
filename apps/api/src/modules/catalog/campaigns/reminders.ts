// B1-38: "remind me when it starts" (BR-WATCH-22). The user's own explicit action only; a row is
// one pending reminder and is deleted when it fires, expires or is cancelled.
import { createHash } from 'node:crypto';
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { RegisteredPlatform } from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { dateAt } from '../price-trend/window.ts';
import { CampaignError } from './errors.ts';
import {
  openSwitch,
  REMIND_LEAD_MS,
  REMIND_SWITCH,
  type RecordCampaignStarting,
  type SentCampaignReminder,
} from './types.ts';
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
  /** Required: without it a reminder already sent would be stored again as a new one. */
  readonly sent: SentCampaignReminder;
}

export interface CampaignReminders {
  list(appId: string, userId: string): Promise<Schema<'CampaignReminderList'>>;
  /** Setting it again answers the stored reminder, or the one already sent. */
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

/** Fixed namespace of the reminder ids (RFC 4122 name-based, version 5); never change it. */
const REMINDER_NAMESPACE = 'c1f0a9d2-6b34-4e87-9d15-3a7e52b8f046';

/**
 * The one reminder id of (app, user, campaign). The message's dedupe key is built from it, so
 * setting a reminder again after it was sent does not send a second message.
 */
function reminderId(appId: string, userId: string, campaignId: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(REMINDER_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(JSON.stringify([appId, userId.toLowerCase(), campaignId.toLowerCase()]), 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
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
function remindAtMs(createdAt: Date, startAt: Date): number {
  return Math.max(createdAt.getTime(), startAt.getTime() - REMIND_LEAD_MS);
}

function remindAt(createdAt: Date, startAt: Date): string {
  return toPlusEight(remindAtMs(createdAt, startAt));
}

export function createCampaignReminders(options: CampaignRemindersOptions): CampaignReminders {
  const { db, clock, config, sent } = options;
  return {
    async list(appId, userId) {
      const rows = await db
        .withSchema('app')
        .selectFrom('campaign_reminders as r')
        .innerJoin('campaigns as c', (join) =>
          join.onRef('c.id', '=', 'r.campaign_id').onRef('c.app_id', '=', 'r.app_id'),
        )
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
            const id = reminderId(appId, userId, campaign.id);
            // Read after the pending row: the scan commits the message and the delete together, so
            // a row gone because it was sent always shows its message here.
            const sentFor = await sent(trx, { appId, userId, reminderId: id });
            if (sentFor !== null) {
              return { campaign_id: campaign.id, remind_at: toPlusEight(sentFor.getTime()) };
            }
            // Every stored row counts, so showing a campaign again can never exceed the cap.
            const { n } = await mine
              .select((eb) => eb.fn.countAll<string>().as('n'))
              .executeTakeFirstOrThrow();
            const excess = Number(n) + 1 - MAX_CAMPAIGN_REMINDERS;
            if (excess > 0) {
              // The reminder of a hidden campaign, or of one the next scan drops unsent, holds no
              // place: give up only as many as are needed. The share lock waits for a pending
              // edit, re-checks the campaign and keeps it so until the commit. Campaign before reminder, as in the scan; campaigns
              // in the order the collection locks them. Raw SQL: Kysely's forShare(['c']) does not
              // compile here, and only the campaigns may be locked (no UPDATE grant on reminders).
              const idle = await mine
                .innerJoin('campaigns as c', (join) =>
                  join.onRef('c.id', '=', 'r.campaign_id').onRef('c.app_id', '=', 'r.app_id'),
                )
                .select('r.id')
                .where((eb) =>
                  eb.or([
                    eb('c.hidden_reason', 'is not', null),
                    eb('c.end_at', '<=', now),
                    eb('c.start_at', '<', dateAt(now, now.getTime() - REMIND_LATE_MS)),
                  ]),
                )
                .orderBy('c.platform')
                .orderBy('c.source_ref')
                .limit(excess)
                .modifyEnd(sql`for share of c`)
                .execute();
              if (idle.length < excess) {
                throw new CampaignError(30149, { reason: 'reminder_limit' });
              }
              await app
                .deleteFrom('campaign_reminders')
                .where('app_id', '=', appId)
                .where('user_id', '=', userId)
                .where(
                  'id',
                  'in',
                  idle.map((row) => row.id),
                )
                .execute();
            }
            await app
              .insertInto('campaign_reminders')
              .values({
                id,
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
    // xmin tells this row from one cancelled and set again meanwhile, which has the same id. Rows
    // are never updated, so it stays the same for the life of the row.
    const version = sql<string>`xmin::text`;
    const reminder = await app
      .selectFrom('campaign_reminders')
      .select(['app_id', 'user_id', 'campaign_id', 'created_at', version.as('version')])
      .where('id', '=', id)
      .executeTakeFirst();
    if (reminder === undefined) return;
    // Locked until the commit: the campaign cannot be moved or hidden while its message is being
    // written. A campaign of another app is never told about.
    const campaign = await app
      .selectFrom('campaigns')
      .select(['title', 'start_at', 'end_at', 'hidden_reason'])
      .where('app_id', '=', reminder.app_id)
      .where('id', '=', reminder.campaign_id)
      .forShare()
      .executeTakeFirst();
    if (campaign === undefined) return;
    // Judged now, not when the run began: the campaign may have moved, or ended meanwhile.
    let now = clock.now();
    if (campaign.start_at.getTime() - REMIND_LEAD_MS > now.getTime()) return;
    const late = expired(campaign, now);
    if (!late && !on) return;
    let send =
      !late &&
      campaign.hidden_reason === null &&
      (await reachable(trx, reminder.app_id, reminder.user_id));
    if (send) {
      // reachable may have waited for the user's row: judged again at the instant of the sending.
      now = clock.now();
      send = !expired(campaign, now);
    }
    // The message before the delete: its foreign key locks the users row, which the account
    // deletion cleanup also takes before the reminders, so the two never deadlock.
    if (send) {
      await record(trx, {
        appId: reminder.app_id,
        userId: reminder.user_id,
        reminderId: id,
        title: campaign.title,
        startAt: campaign.start_at,
        plannedAt: dateAt(now, remindAtMs(reminder.created_at, campaign.start_at)),
        now,
      });
    }
    const deleted = await app
      .deleteFrom('campaign_reminders')
      .where('id', '=', id)
      .where(version, '=', reminder.version)
      .executeTakeFirst();
    // Cancelled by the user meanwhile: nothing may be sent. One set again is left to the next scan.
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
          .innerJoin('campaigns as c', (join) =>
            join.onRef('c.id', '=', 'r.campaign_id').onRef('c.app_id', '=', 'r.app_id'),
          )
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
