import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock, FieldCrypto } from '../../platform/index.ts';

export function createTaobaoSiteSession(options: {
  db: Kysely<DB>;
  crypto: FieldCrypto;
  clock: Clock;
}): (input: { appId: string; unionAccountId: string }) => Promise<string | null> {
  void options;
  throw new Error('NotImplemented: createTaobaoSiteSession');
}
