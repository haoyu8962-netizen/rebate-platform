// B2-11g (规划/08 BR-WDR-30 ⑥): whether a withdrawal of the member arrived on the +08:00 day of the
// automatic payout decision. Counted by paid_at, whoever judged it and whatever the channel; the
// whole day, not only up to `now`. Not the risk label credited_today, which is about income.
//
// Also compiled by the `test` project: erasable syntax only, `import type` for type-only imports,
// relative imports with `.ts`.
import type { DB } from '@couli/db';
import { accountingDate, chinaDayRange } from '@couli/domain';
import { sql, type Kysely } from 'kysely';

const PAID_STATUSES = ['PAID_API', 'PAID_MANUAL'] as const;

export async function hasWithdrawalPaidToday(
  handle: Kysely<DB>,
  subject: { readonly appId: string; readonly userId: string; readonly now: Date },
): Promise<boolean> {
  const day = chinaDayRange(accountingDate(subject.now));
  const row = await handle
    .withSchema('app')
    .selectFrom('withdrawals')
    .select('id')
    .where('app_id', '=', subject.appId)
    .where('user_id', '=', subject.userId)
    .where('status', 'in', [...PAID_STATUSES])
    .where('paid_at', '>=', sql<Date>`${day.start}::timestamptz`)
    .where('paid_at', '<', sql<Date>`${day.end}::timestamptz`)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
