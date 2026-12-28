// B1-38: the periodic collection of each union's campaigns into app.campaigns (BR-WATCH-22).
// The schedule is the table's: a run claims a due (app, platform) with one conditional write, asks
// the union outside any transaction, then stores the answer and the next run together. A failed or
// crashed run is due again when its lease ends; a run that outlived its lease stores nothing.
import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { sql, type Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import {
  REGISTERED_PLATFORMS,
  type RegisteredPlatform,
  type UnionActivity,
  type UnionAdapter,
} from '../../union/index.ts';
import { toPlusEight } from '../domain/card.ts';
import type { CatalogConfigReader } from '../ports.ts';
import { writeCollectedCampaigns } from './store.ts';
import { collectSwitch } from './types.ts';
import { campaignSwitchOn } from './view.ts';

/** A claimed platform is not claimed again this long, so a crashed run is retried. */
export const COLLECT_LEASE_MS = 30 * 60_000;
/** The next collection after a successful one. */
export const COLLECT_INTERVAL_MS = 6 * 60 * 60_000;

export interface CampaignCollectorOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly config: CatalogConfigReader;
  /** The entry's governed adapters; a platform without listActivities is never claimed. */
  readonly adapter: (platform: RegisteredPlatform) => Pick<UnionAdapter, 'listActivities'>;
  readonly logger: {
    warn(fields: Readonly<Record<string, unknown>>, message: string): void;
  };
}

export interface CampaignCollector {
  /** Collects every due platform of these apps; one platform's failure never stops another. */
  runDue(appIds: readonly string[]): Promise<void>;
}

/** A code or a class name, never the message: it may quote an upstream address. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' && /^\w{1,64}$/u.test(code) ? code : error.name;
}

export function createCampaignCollector(options: CampaignCollectorOptions): CampaignCollector {
  const { db, clock, config, adapter, logger } = options;

  /**
   * When the one run that takes a due platform started, else null; a platform never collected is
   * due. The instant also names the lease: a later claim replaces it.
   */
  async function claim(appId: string, platform: RegisteredPlatform): Promise<Date | null> {
    const now = clock.now();
    const claimed = {
      next_run_at: toPlusEight(now.getTime() + COLLECT_LEASE_MS),
      last_started_at: now,
      updated_at: now,
    };
    const result = await db
      .withSchema('app')
      .insertInto('campaign_collect_states')
      .values({ app_id: appId, platform, ...claimed })
      .onConflict((conflict) =>
        conflict
          .columns(['app_id', 'platform'])
          .doUpdateSet(claimed)
          .where(sql<boolean>`campaign_collect_states.next_run_at <= ${now}`),
      )
      .executeTakeFirst();
    return result.numInsertedOrUpdatedRows === 1n ? now : null;
  }

  async function store(
    appId: string,
    platform: RegisteredPlatform,
    startedAt: Date,
    activities: readonly UnionActivity[],
  ): Promise<void> {
    const now = clock.now();
    await db.transaction().execute(async (trx) => {
      // The schedule first: it is locked, and a run whose lease another took over stops here.
      const held = await trx
        .withSchema('app')
        .updateTable('campaign_collect_states')
        .set({
          next_run_at: toPlusEight(now.getTime() + COLLECT_INTERVAL_MS),
          last_success_at: now,
          last_item_count: activities.length,
          last_error_code: null,
          updated_at: now,
        })
        .where('app_id', '=', appId)
        .where('platform', '=', platform)
        .where('last_started_at', '=', startedAt)
        .executeTakeFirst();
      if (held.numUpdatedRows === 0n) {
        throw Object.assign(new Error('campaigns: the lease was taken over'), {
          code: 'lease_lost',
        });
      }
      await writeCollectedCampaigns(trx, { appId, platform }, activities, now);
    });
  }

  async function collect(appId: string, platform: RegisteredPlatform): Promise<void> {
    if (!(await campaignSwitchOn(config, appId, collectSwitch(platform)))) return;
    const union = adapter(platform);
    if (union.listActivities === undefined) return;
    const startedAt = await claim(appId, platform);
    if (startedAt === null) return;
    try {
      const activities = await union.listActivities({
        appId,
        requestId: randomUUID(),
        purpose: 'pool_refresh',
      });
      await store(appId, platform, startedAt, activities);
    } catch (error: unknown) {
      const code = errorCode(error);
      logger.warn({ app_id: appId, platform, error_code: code }, 'campaign_collect_failed');
      await db
        .withSchema('app')
        .updateTable('campaign_collect_states')
        .set({ last_error_code: code, updated_at: clock.now() })
        .where('app_id', '=', appId)
        .where('platform', '=', platform)
        .where('last_started_at', '=', startedAt)
        .execute();
    }
  }

  return {
    async runDue(appIds) {
      for (const appId of appIds) {
        for (const platform of REGISTERED_PLATFORMS) {
          try {
            await collect(appId, platform);
          } catch (error: unknown) {
            // The schedule itself could not be read or written; the next tick decides anew.
            logger.warn(
              { app_id: appId, platform, error_code: errorCode(error) },
              'campaign_collect_state_failed',
            );
          }
        }
      }
    },
  };
}
