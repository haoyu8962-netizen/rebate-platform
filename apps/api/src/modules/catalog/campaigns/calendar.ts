// B1-38: the public reads of the campaigns (getCampaignCalendar, listCampaigns) and CampaignOf for
// linking's venue open. Days are Beijing days (+08:00); a campaign belongs to every day its
// [start_at, end_at) touches. phase and openable are judged from the injected Clock on every call.
import type { DB } from '@couli/db';
import type { Schema } from '@couli/contracts-ts';
import { accountingDate, chinaDayRange } from '@couli/domain';
import { sql, type Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { Platform } from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { CampaignError } from './errors.ts';
import type { CampaignOf } from './types.ts';
import { standingVenueOf } from './venues.ts';
import { campaignPresenter, type CampaignRow } from './view.ts';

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

const DAY_MS = 24 * 60 * 60_000;
/** Contract: the readable days on either side of today, and the most of them in one call. */
const WINDOW_DAYS = 60;
const MAX_CALENDAR_DAYS = 42;
const DEFAULT_LIMIT = 20;
const CURSOR_VERSION = 'campaigns.v1';
/** 0001-01-01T00:00:00Z: a hand-entered campaign may have started before 1970. */
const CURSOR_INSTANT_FIRST_MS = -62_135_596_800_000;
/** Year 10000: a cursor's instant stays where toPlusEight writes four-digit years. */
const CURSOR_INSTANT_LIMIT_MS = 253_402_300_800_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface BeijingDay {
  readonly date: string;
  /** Midnight of this day and of the next, with the +08:00 offset, and the same in milliseconds. */
  readonly start: string;
  readonly end: string;
  readonly startMs: number;
  readonly endMs: number;
}

function dayOf(date: string): BeijingDay {
  const { start, end } = chinaDayRange(date);
  return { date, start, end, startMs: Date.parse(start), endMs: Date.parse(end) };
}

/** The day when it exists and lies in the readable window around today; else null. */
function readableDay(date: string, now: Date): BeijingDay | null {
  let day: BeijingDay;
  try {
    day = dayOf(date);
  } catch (error: unknown) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  const today = dayOf(accountingDate(now));
  return Math.abs(day.startMs - today.startMs) <= WINDOW_DAYS * DAY_MS ? day : null;
}

/** One entry per day; a campaign counts on every day its [start_at, end_at) touches. */
export function countByDay(
  days: readonly BeijingDay[],
  rows: readonly Pick<CampaignRow, 'platform' | 'start_at' | 'end_at'>[],
): Schema<'CampaignCalendarDay'>[] {
  return days.map((day) => {
    const counts = new Map<string, number>();
    let total = 0;
    for (const row of rows) {
      if (row.start_at.getTime() >= day.endMs || row.end_at.getTime() <= day.startMs) continue;
      total += 1;
      counts.set(row.platform, (counts.get(row.platform) ?? 0) + 1);
    }
    const platforms = [...counts.keys()].sort().map((platform) => ({
      platform: platform as Platform,
      count: counts.get(platform) ?? 0,
    }));
    return { date: day.date, total, platforms };
  });
}

interface ListPosition {
  readonly startMs: number;
  readonly id: string;
}

/** Opaque; names the day and the platform it belongs to and the last row returned. */
export function encodeCampaignCursor(
  query: Pick<CampaignListQuery, 'date' | 'platform'>,
  position: ListPosition,
): string {
  return Buffer.from(
    JSON.stringify([
      CURSOR_VERSION,
      query.date,
      query.platform ?? null,
      position.startMs,
      position.id,
    ]),
  ).toString('base64url');
}

/** null for a cursor of another day or platform and for anything that is no cursor. */
export function decodeCampaignCursor(
  query: Pick<CampaignListQuery, 'date' | 'platform'>,
  cursor: string,
): ListPosition | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 5) return null;
    const [, , , startMs, id] = parsed as unknown[];
    if (typeof startMs !== 'number' || typeof id !== 'string' || !UUID.test(id)) return null;
    if (!Number.isInteger(startMs) || startMs < CURSOR_INSTANT_FIRST_MS) return null;
    if (startMs >= CURSOR_INSTANT_LIMIT_MS) return null;
    // Encoding it again checks the version, the day, the platform and that nothing was added.
    const position = { startMs, id };
    return encodeCampaignCursor(query, position) === cursor ? position : null;
  } catch {
    return null;
  }
}

// Every read goes to the table, so a hidden or changed campaign shows at once; the index on
// (app_id, end_at, start_at) keeps a window small.
export function createCampaignReads(options: CampaignReadsOptions): CampaignReads {
  const { db, clock, config } = options;

  /** The app's shown campaigns that touch [start, end). */
  const shownIn = (appId: string, start: string, end: string) =>
    db
      .withSchema('app')
      .selectFrom('campaigns')
      .where('app_id', '=', appId)
      .where('hidden_reason', 'is', null)
      .where(sql<boolean>`end_at > ${start}::timestamptz`)
      .where(sql<boolean>`start_at < ${end}::timestamptz`);

  return {
    async calendar(appId, dateFrom, dateTo) {
      const now = clock.now();
      const first = readableDay(dateFrom, now);
      const last = readableDay(dateTo, now);
      const length =
        first === null || last === null ? 0 : (last.startMs - first.startMs) / DAY_MS + 1;
      if (first === null || last === null || length < 1 || length > MAX_CALENDAR_DAYS) {
        throw new CampaignError(20001, { fields: ['date_from', 'date_to'] });
      }
      const days = [first];
      for (let day = first; day.startMs < last.startMs; days.push(day)) {
        day = dayOf(day.end.slice(0, 10));
      }
      const rows = await shownIn(appId, first.start, last.end)
        .select(['platform', 'start_at', 'end_at'])
        .execute();
      return { days: countByDay(days, rows) };
    },

    async list(appId, query) {
      const now = clock.now();
      const day = readableDay(query.date, now);
      if (day === null) throw new CampaignError(20001, { fields: ['date'] });
      const after = query.cursor === undefined ? null : decodeCampaignCursor(query, query.cursor);
      if (query.cursor !== undefined && after === null) {
        throw new CampaignError(20001, { fields: ['cursor'] });
      }
      const limit = query.limit ?? DEFAULT_LIMIT;
      let page = shownIn(appId, day.start, day.end);
      if (query.platform !== undefined) page = page.where('platform', '=', query.platform);
      if (after !== null) {
        page = page.where(
          sql<boolean>`(start_at, id) > (${toPlusEight(after.startMs)}::timestamptz, ${after.id}::uuid)`,
        );
      }
      // One more than the page tells whether another follows.
      const rows = await page
        .selectAll()
        .orderBy('start_at')
        .orderBy('id')
        .limit(limit + 1)
        .execute();
      const shown = rows.slice(0, limit);
      const last = shown.at(-1);
      return {
        items: await Promise.all(shown.map(campaignPresenter(config, appId, now))),
        next_cursor:
          rows.length > limit && last !== undefined
            ? encodeCampaignCursor(query, { startMs: last.start_at.getTime(), id: last.id })
            : null,
      };
    },
  };
}

export function createCampaignOf(db: Kysely<DB>): CampaignOf {
  return async (appId, campaignId) => {
    if (!UUID.test(campaignId)) return null;
    const standing = standingVenueOf(campaignId);
    if (standing !== null) return standing;
    const row = await db
      .withSchema('app')
      .selectFrom('campaigns')
      .select(['id', 'platform', 'target_ref', 'start_at', 'end_at'])
      .where('app_id', '=', appId)
      .where('id', '=', campaignId)
      .where('hidden_reason', 'is', null)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      campaignId: row.id,
      platform: row.platform as Platform,
      targetRef: row.target_ref,
      startAt: row.start_at,
      endAt: row.end_at,
    };
  };
}
