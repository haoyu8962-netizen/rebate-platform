// B2-06n (规划/08 BR-WDR-18 细则「W 的自动取数」): the payout process reads the enterprise account's
// balance itself, once at start and then every 15 minutes, and stores it as the channel's latest W,
// so EXECUTE's watermark check does not depend on somebody typing the balance in. A round looks at
// the database first: no request leaves while the channel is off (BR-WDR-13), and an account shared
// by several apps is never read, because each app would count the same money as its own. Rounds never
// overlap. An unavailable balance or a failing round is one warn line without any amount or account
// id, writes nothing, and the next round tries again; the watermark check then refuses by itself
// once the stored W is stale. A reading older than the stored one is dropped, so a manual entry
// made meanwhile stays. stop() waits for the round in flight, its writes included. The entry rules
// of the manual endpoint are unchanged.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { newUuidV7, type Clock } from '../../platform/index.ts';
import type { PayoutChannel } from '../infra/channels/payout-channel.ts';
import { createWatermarkReader, lockWatermarkChannel } from './watermark.ts';

export const BALANCE_WATCH_INTERVAL_MS = 900_000;
/** payout_watermarks.entered_by of an automatic reading (an administrator's id otherwise). */
export const BALANCE_WATCH_ENTERED_BY = 'system:payout';
const CHANNEL = 'alipay';

export interface BalanceWatchOptions {
  readonly db: Kysely<DB>;
  readonly clock: Clock;
  readonly logger: {
    info(fields: Record<string, unknown>, message: string): void;
    warn(fields: Record<string, unknown>, message: string): void;
  };
  readonly channel: Pick<PayoutChannel, 'availableBalance'>;
  /** The apps paid from this account. Only a single one gets an automatic W. */
  readonly appIds: (db: Kysely<DB>) => Promise<readonly string[]>;
  /** payout.channel_enabled.alipay of the app, read again on every round. */
  readonly channelEnabled: (appId: string) => Promise<boolean>;
}

export interface BalanceWatch {
  stop(): Promise<void>;
}

/** Apps with a withdrawal of the channel (couli_payout reads withdrawals, no app table exists). */
export async function appsPaidByAlipay(db: Kysely<DB>): Promise<readonly string[]> {
  const rows = await db
    .withSchema('app')
    .selectFrom('withdrawals')
    .select('app_id')
    .distinct()
    .where('payout_channel', '=', CHANNEL)
    .orderBy('app_id')
    .execute();
  return rows.map((row) => row.app_id);
}

export function startBalanceWatch(options: BalanceWatchOptions): BalanceWatch {
  const { db, clock, logger, channel, appIds, channelEnabled } = options;
  let running = false;
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();

  async function store(appId: string, availableFen: bigint, measuredAt: Date): Promise<boolean> {
    return db.transaction().execute(async (trx) => {
      await lockWatermarkChannel(trx, appId, CHANNEL);
      const latest = await createWatermarkReader().latest(trx, { appId, channel: CHANNEL });
      if (latest !== null && latest.measuredAt.getTime() > measuredAt.getTime()) return false;
      const now = clock.now();
      await trx
        .withSchema('app')
        .insertInto('payout_watermarks')
        .values({
          id: newUuidV7(now),
          app_id: appId,
          channel: CHANNEL,
          available_fen: availableFen,
          measured_at: measuredAt,
          entered_by: BALANCE_WATCH_ENTERED_BY,
          created_at: now,
        })
        .execute();
      return true;
    });
  }

  const round = async (): Promise<void> => {
    try {
      const [appId, ...others] = await appIds(db);
      if (appId === undefined) return;
      if (others.length > 0) {
        logger.warn({ apps: others.length + 1 }, 'payout_balance_shared_account');
        return;
      }
      if (!(await channelEnabled(appId))) return;
      const balance = (await channel.availableBalance?.()) ?? {
        kind: 'unavailable' as const,
        code: 'not_supported',
      };
      if (balance.kind !== 'ok') {
        logger.warn({ code: balance.code }, 'payout_balance_unavailable');
        return;
      }
      const stored = await store(appId, balance.availableFen, balance.measuredAt);
      logger.info({ stored }, 'payout_balance_stored');
    } catch (error: unknown) {
      logger.warn(
        { error_name: error instanceof Error ? error.name : typeof error },
        'payout_balance_failed',
      );
    } finally {
      running = false;
    }
  };
  // Only a round that starts replaces inFlight: a skipped one leaves it on the running round.
  const tick = (): void => {
    if (running || stopped) return;
    running = true;
    inFlight = round();
  };
  tick();
  const interval = setInterval(tick, BALANCE_WATCH_INTERVAL_MS);
  interval.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(interval);
      await inFlight;
    },
  };
}
