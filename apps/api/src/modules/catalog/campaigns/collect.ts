// B1-38: the periodic collection of each union's campaigns into app.campaigns (BR-WATCH-22).
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';
import type { RegisteredPlatform, UnionAdapter } from '../../union/index.ts';
import type { CatalogConfigReader } from '../ports.ts';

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

export function createCampaignCollector(options: CampaignCollectorOptions): CampaignCollector {
  void options;
  throw new Error('NotImplemented');
}
