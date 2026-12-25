// F1-08czf: SELECT-only read of a published labor agreement file by its digest (writer: content,
// kysely-agreement-admin-store.ts). Rows with one digest hold the same bytes (CHECK
// agreement_texts_sha256_check), whichever app or version published them.
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';

export async function laborTextContent(db: Kysely<DB>, sha256: string): Promise<Buffer | null> {
  const row = await db
    .withSchema('app')
    .selectFrom('agreement_texts')
    .select('content')
    .where('sha256', '=', sha256)
    .limit(1)
    .executeTakeFirst();
  return row?.content ?? null;
}
