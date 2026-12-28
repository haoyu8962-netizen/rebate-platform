// B1-38: the worker entry's campaign timer (BR-WATCH-22), written like admin's dashboard-days timer:
// no queue, unref, first tick after bootstrap, no overlap, stopped on destroy with a bounded wait.
// One tick starts the collection and the reminder scan side by side, each skipped while its own
// previous run is still going: a slow union never delays a reminder. Both decide from their tables
// only, so a restart or a second worker needs nothing. Without a database nothing runs.
import type { DB as Database } from '@couli/db';
import type { DynamicModule } from '@nestjs/common';
import type { Kysely } from 'kysely';
import {
  CLOCK,
  DB,
  ROOT_LOGGER,
  waitForTickStop,
  type Clock,
  type RootLogger,
} from '../../platform/index.ts';
import { GovernedUnion, type CatalogConfigReader } from '../ports.ts';
import { createCampaignCollector, type CampaignCollector } from './collect.ts';
import {
  createCampaignReminderScan,
  type CampaignReminderScan,
  type CampaignReminderScanOptions,
} from './reminders.ts';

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

const TIMER = 'catalog-campaigns';
const CAMPAIGN_TIMER = Symbol('CATALOG_CAMPAIGN_TIMER');
/** Delay of the first tick after bootstrap. */
export const CAMPAIGN_FIRST_TICK_MS = 20_000;
export const CAMPAIGN_TICK_MS = 60_000;

export interface CampaignTickDependencies {
  /** The apps to collect for. */
  readonly apps: () => Promise<readonly string[]>;
  readonly collector: CampaignCollector;
  readonly reminders: CampaignReminderScan;
  readonly logger: Pick<RootLogger, 'warn'>;
}

interface CampaignTimer {
  onApplicationBootstrap(): void;
  onModuleDestroy(): Promise<void>;
}

/** The apps with an admin account, as admin's dashboard days. */
async function listApps(db: Kysely<Database>): Promise<string[]> {
  const rows = await db
    .withSchema('app')
    .selectFrom('admin_users')
    .select('app_id')
    .distinct()
    .orderBy('app_id')
    .execute();
  return rows.map((row) => row.app_id);
}

/** The first tick after bootstrap, then one every interval; null deps: inert. */
export function campaignTimer(deps: CampaignTickDependencies | null): CampaignTimer {
  let stopped = false;
  let first: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  /** The runs still going, by step. */
  const inFlight = new Map<string, Promise<void>>();
  const start = (step: string, work: () => Promise<void>, logger: Pick<RootLogger, 'warn'>) => {
    if (inFlight.has(step)) return;
    const run = work()
      .catch((error: unknown) => {
        logger.warn(
          { timer: TIMER, step, error_name: error instanceof Error ? error.name : typeof error },
          'campaign_tick_failed',
        );
      })
      .finally(() => inFlight.delete(step));
    inFlight.set(step, run);
  };
  const tick = (): void => {
    if (deps === null || stopped) return;
    const { apps, collector, reminders, logger } = deps;
    start('remind', () => reminders.runDue(), logger);
    start('collect', async () => collector.runDue(await apps()), logger);
  };
  return {
    onApplicationBootstrap() {
      if (deps === null || first !== undefined || stopped) return;
      first = setTimeout(() => {
        tick();
        if (stopped) return;
        interval = setInterval(tick, CAMPAIGN_TICK_MS);
        interval.unref();
      }, CAMPAIGN_FIRST_TICK_MS);
      first.unref();
    },
    async onModuleDestroy() {
      stopped = true;
      if (first !== undefined) clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
      if (deps === null || inFlight.size === 0) return;
      const running = Promise.all(inFlight.values()).then(() => undefined);
      await waitForTickStop(running, TIMER, deps.logger);
    },
  };
}

export class CampaignWorkerModule {
  static forWorker(options: CampaignWorkerOptions): DynamicModule {
    return {
      module: CampaignWorkerModule,
      imports: [options.ports],
      providers: [
        {
          provide: CAMPAIGN_TIMER,
          inject: [CLOCK, ROOT_LOGGER, GovernedUnion, { token: DB, optional: true }],
          useFactory: (
            clock: Clock,
            rootLogger: RootLogger,
            union: GovernedUnion,
            db?: Kysely<Database>,
          ): CampaignTimer => {
            if (db === undefined) {
              rootLogger.info({ timer: TIMER }, 'campaign_timer_disabled');
              return campaignTimer(null);
            }
            const logger = rootLogger.child({ module: 'catalog', timer: TIMER });
            const config = options.config(db, clock);
            const { record, reachable } = options;
            const scan = { db, clock, config, record, reachable, logger };
            return campaignTimer({
              apps: () => listApps(db),
              collector: createCampaignCollector({
                db,
                clock,
                config,
                adapter: (platform) => union.adapter(platform),
                logger,
              }),
              reminders: createCampaignReminderScan(scan),
              logger,
            });
          },
        },
      ],
    };
  }
}
