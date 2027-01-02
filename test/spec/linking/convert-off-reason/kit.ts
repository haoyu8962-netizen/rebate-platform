// Writes one config_items row of a tenant: what an environment still holds from before the switches of
// 转链与搜索 were deleted (BR-PROD-10), or any other configuration a case needs. No test lives here.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';

/** Upserts one config_items row of the tenant (JSON text, as the admin write stores it). */
export async function storeConfig(
  db: Kysely<DB>,
  appId: string,
  key: string,
  value: boolean | string,
): Promise<void> {
  const json = JSON.stringify(value);
  await db
    .insertInto('config_items')
    .values({ app_id: appId, key, value: json, updated_by: 'synthetic-b1-06zl' })
    .onConflict((conflict) => conflict.columns(['app_id', 'key']).doUpdateSet({ value: json }))
    .execute();
}
