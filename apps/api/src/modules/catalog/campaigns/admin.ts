// B1-38: the console's campaigns (permission point content.page): list, manual entry, and the
// partial update. Each write and its audit row commit together.
import type { Schema } from '@couli/contracts-ts';
import type { DB } from '@couli/db';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { AuditPort, Clock } from '../../platform/index.ts';
import { isPlatform } from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import { CampaignError } from './errors.ts';
import { blockedTextFields } from './texts.ts';
import type { CampaignRow } from './view.ts';
import { standingVenueOf } from './venues.ts';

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const DEFAULT_PAGE_SIZE = 20;
/** On a collected campaign these always follow the union. */
const UNION_FIELDS = ['start_at', 'end_at', 'cover_url'] as const;

/** Also the audit snapshot: whether there is a venue, never its upstream address (BR-ATTR-29). */
function campaignOf(row: CampaignRow): Schema<'AdminCampaign'> {
  return {
    campaign_id: row.id,
    platform: row.platform as Schema<'PlatformCode'>,
    source: row.source as Schema<'CampaignSource'>,
    title: row.title,
    summary: row.summary,
    rules: row.rules,
    cover_url: row.cover_url,
    start_at: toPlusEight(row.start_at.getTime()),
    end_at: toPlusEight(row.end_at.getTime()),
    has_venue: row.target_ref !== null,
    hidden_reason: row.hidden_reason as Schema<'CampaignHiddenReason'> | null,
    updated_at: toPlusEight(row.updated_at.getTime()),
  };
}

function isHttps(url: string): boolean {
  return URL.parse(url)?.protocol === 'https:';
}

// Instants are compared and stored in whole milliseconds: the list's cursor carries no more, and a
// finer start_at would come back on the next page.
function windowFields(startMs: number, endMs: number): string[] {
  // Written so that an instant that cannot be read is refused as well.
  return startMs < endMs ? [] : ['start_at', 'end_at'];
}

function refuseFields(fields: readonly string[]): void {
  if (fields.length > 0) throw new CampaignError(20001, { fields });
}

export function createCampaignAdmin(options: CampaignAdminOptions): CampaignAdmin {
  const { db, clock, audit } = options;

  return {
    async list(actor, query) {
      const page = query.page ?? 1;
      const pageSize = query.page_size ?? DEFAULT_PAGE_SIZE;
      let scope = db.withSchema('app').selectFrom('campaigns').where('app_id', '=', actor.appId);
      if (query.platform !== undefined) scope = scope.where('platform', '=', query.platform);
      if (query.source !== undefined) scope = scope.where('source', '=', query.source);
      if (query.hidden !== undefined) {
        scope = scope.where('hidden_reason', query.hidden ? 'is not' : 'is', null);
      }
      const [rows, count] = await Promise.all([
        scope
          .selectAll()
          .orderBy('start_at', 'desc')
          .orderBy('id', 'desc')
          .limit(pageSize)
          .offset((page - 1) * pageSize)
          .execute(),
        scope.select(sql<string>`count(*)`.as('total')).executeTakeFirstOrThrow(),
      ]);
      return {
        items: rows.map(campaignOf),
        page,
        page_size: pageSize,
        total: Number(count.total),
      };
    },

    async create(actor, body) {
      const texts = {
        title: body.title,
        summary: body.summary ?? null,
        rules: body.rules ?? null,
      };
      const coverUrl = body.cover_url ?? null;
      const startMs = Date.parse(body.start_at);
      const endMs = Date.parse(body.end_at);
      refuseFields([
        ...(UUID_V7.test(body.campaign_id) ? [] : ['campaign_id']),
        ...(isPlatform(body.platform) ? [] : ['platform']),
        ...windowFields(startMs, endMs),
        ...(coverUrl === null || isHttps(coverUrl) ? [] : ['cover_url']),
        ...(texts.title.trim() === '' ? ['title'] : blockedTextFields(texts)),
      ]);
      // The ids of the standing venues are taken for good (B1-38b), without a row to conflict with.
      if (standingVenueOf(body.campaign_id) !== null) {
        throw new CampaignError(20902, { resource: 'campaign' });
      }
      return db.transaction().execute(async (trx) => {
        const now = clock.now();
        const row = await trx
          .withSchema('app')
          .insertInto('campaigns')
          .values({
            id: body.campaign_id,
            app_id: actor.appId,
            platform: body.platform,
            source: 'manual',
            source_ref: body.campaign_id,
            ...texts,
            cover_url: coverUrl,
            start_at: toPlusEight(startMs),
            end_at: toPlusEight(endMs),
            target_ref: null,
            created_at: now,
            updated_at: now,
          })
          .onConflict((conflict) => conflict.doNothing())
          .returningAll()
          .executeTakeFirst();
        if (row === undefined) throw new CampaignError(20902, { resource: 'campaign' });
        const campaign = campaignOf(row);
        await audit(trx).append({
          appId: actor.appId,
          actor: actor.adminId,
          action: 'campaign_create',
          target: `campaign:${row.id}`,
          before: null,
          after: campaign,
          ip: actor.ip,
        });
        return campaign;
      });
    },

    async update(actor, campaignId, body) {
      if (Object.values(body).every((value) => value === undefined)) refuseFields(['body']);
      if (!UUID.test(campaignId)) throw new CampaignError(30701);
      return db.transaction().execute(async (trx) => {
        const app = trx.withSchema('app');
        const before = await app
          .selectFrom('campaigns')
          .selectAll()
          .where('app_id', '=', actor.appId)
          .where('id', '=', campaignId)
          .forNoKeyUpdate()
          .executeTakeFirst();
        if (before === undefined) throw new CampaignError(30701);
        if (before.source === 'api') {
          refuseFields(UNION_FIELDS.filter((field) => body[field] !== undefined));
        }

        const texts = {
          title: body.title ?? before.title,
          summary: body.summary === undefined ? before.summary : body.summary,
          rules: body.rules === undefined ? before.rules : body.rules,
        };
        const coverUrl = body.cover_url === undefined ? before.cover_url : body.cover_url;
        const startMs =
          body.start_at === undefined ? before.start_at.getTime() : Date.parse(body.start_at);
        const endMs = body.end_at === undefined ? before.end_at.getTime() : Date.parse(body.end_at);
        const hiddenReason =
          body.hidden === undefined ? before.hidden_reason : body.hidden ? 'admin' : null;

        // Taking a campaign down is never refused for the text it already has.
        const textSent =
          body.title !== undefined || body.summary !== undefined || body.rules !== undefined;
        const checkTexts = textSent || hiddenReason === null;
        refuseFields([
          ...windowFields(startMs, endMs),
          ...(typeof body.cover_url === 'string' && !isHttps(body.cover_url) ? ['cover_url'] : []),
          ...(texts.title.trim() === '' ? ['title'] : checkTexts ? blockedTextFields(texts) : []),
        ]);

        const curates =
          texts.title !== before.title ||
          texts.summary !== before.summary ||
          texts.rules !== before.rules ||
          hiddenReason !== before.hidden_reason;
        const changed =
          curates ||
          coverUrl !== before.cover_url ||
          startMs !== before.start_at.getTime() ||
          endMs !== before.end_at.getTime();
        if (!changed) return campaignOf(before);

        const after = await app
          .updateTable('campaigns')
          .set({
            ...texts,
            cover_url: coverUrl,
            start_at: toPlusEight(startMs),
            end_at: toPlusEight(endMs),
            hidden_reason: hiddenReason,
            curated: before.curated || curates,
            updated_at: clock.now(),
          })
          .where('id', '=', before.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        const campaign = campaignOf(after);
        await audit(trx).append({
          appId: actor.appId,
          actor: actor.adminId,
          action: 'campaign_update',
          target: `campaign:${after.id}`,
          before: campaignOf(before),
          after: campaign,
          ip: actor.ip,
        });
        return campaign;
      });
    },
  };
}
