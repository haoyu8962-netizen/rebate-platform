// The deletion stage of users another row is about to be tied to (a claim's applicant, BR-ATTR-17;
// the target of an assignment, BR-ATTR-31), locked: `SELECT id … ORDER BY id FOR SHARE` on
// app.users, then createDeletionStageReader's statement, both on the caller's transaction.
//
// Account merging and the deletion flow lock the row first (lockUsersForUpdate, FOR NO KEY UPDATE)
// and then judge what the account owns, so FOR SHARE puts the two in one order: either the caller
// waits and reads the stage they committed (READ COMMITTED: the second statement sees it), or they
// wait for the caller's commit and see its rows. It is the weakest lock that conflicts with theirs:
// two readers do not wait for each other, nor do the foreign-key checks of rows referencing users
// (FOR KEY SHARE). The caller must not change the users row afterwards.
//
// Lock order (BR-FUND-16 细则「加锁流程」): the order_key advisory locks, then the users rows. Nobody
// takes an order_key lock while holding a users row, so callers take every order_key lock first.
//
// Also compiled by the `test` project (through ../index.ts): erasable syntax only, `import type`
// for type-only imports, relative imports with `.ts`.
import type { DB } from '@couli/db';
import { sql, type Transaction } from 'kysely';
import {
  createDeletionStageReader,
  type DeletionStage,
  type DeletionStageInput,
} from './deletion-stage.ts';

/** createDeletionStageReader's answer, with the users rows locked until the caller commits. */
export async function readLockedDeletionStages(
  trx: Transaction<DB>,
  input: DeletionStageInput,
): Promise<ReadonlyMap<string, DeletionStage>> {
  const ids = [...new Set(input.userIds)];
  if (ids.length === 0) return new Map();
  await trx
    .withSchema('app')
    .selectFrom('users')
    .select('id')
    .where('app_id', '=', input.appId)
    .where('id', '=', sql<string>`ANY(${ids})`)
    .orderBy('id')
    .forShare()
    .execute();
  return createDeletionStageReader({ db: trx }).read(trx, input);
}
