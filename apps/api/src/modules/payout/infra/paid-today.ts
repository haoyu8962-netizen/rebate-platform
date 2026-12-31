import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';

export async function hasWithdrawalPaidToday(
  handle: Kysely<DB>,
  subject: { readonly appId: string; readonly userId: string; readonly now: Date },
): Promise<boolean> {
  void handle;
  void subject;
  throw new Error('NotImplemented: hasWithdrawalPaidToday');
}
