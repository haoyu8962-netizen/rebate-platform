// B1-04zzzzt (BR-ID-24, BR-ATTR-05): the current site authorization of one Taobao union account, for the
// live adapter's check that a duplicate filing's relation id is that account's own. union is the only
// reader of union_credentials: the token is decrypted per call, never cached, logged or archived.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock, FieldCrypto } from '../../platform/index.ts';
import type { TaobaoSiteSessionReader } from '../infra/taobao/taobao-adapter.ts';

/** The field-encryption context the reauthorization writes the token under (auth-expiry/reauth.ts). */
const ACCESS_CONTEXT = 'union_credentials.access';

export interface TaobaoSiteSessionDeps {
  readonly db: Kysely<DB>;
  readonly crypto: Pick<FieldCrypto, 'decrypt'>;
  readonly clock: Clock;
}

/** null: no such account of the app, authorization expired, or no current token still valid. */
export function createTaobaoSiteSession(deps: TaobaoSiteSessionDeps): TaobaoSiteSessionReader {
  const { db, crypto, clock } = deps;
  return async ({ appId, unionAccountId }) => {
    const row = await db
      .withSchema('app')
      .selectFrom('union_credentials as c')
      .innerJoin('union_accounts as a', (join) =>
        join.onRef('a.id', '=', 'c.union_account_id').onRef('a.app_id', '=', 'c.app_id'),
      )
      .select(['c.access_token_cipher', 'c.expires_at'])
      .where('c.app_id', '=', appId)
      .where('c.union_account_id', '=', unionAccountId)
      .where('c.is_current', '=', true)
      .where('a.platform', '=', 'taobao')
      .where('a.auth_status', '!=', 'expired')
      .executeTakeFirst();
    if (row === undefined) return null;
    if (row.expires_at !== null && row.expires_at.getTime() <= clock.now().getTime()) return null;
    return crypto.decrypt(row.access_token_cipher.toString('utf8'), ACCESS_CONTEXT);
  };
}
