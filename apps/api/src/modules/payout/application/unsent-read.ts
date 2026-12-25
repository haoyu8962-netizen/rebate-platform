import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import type { Clock } from '../../platform/index.ts';

export interface PayoutUnsentOver24h {
  readonly over24h: Readonly<Record<string, number>>;
}

export interface PayoutTransferResent {
  /** pg-boss job id → payload app and Unix seconds of creation. */
  readonly jobs: Readonly<
    Record<string, { readonly appId: string; readonly createdAtSeconds: number }>
  >;
}

export async function readPayoutUnsentOver24h(
  db: Kysely<DB>,
  clock: Clock,
): Promise<PayoutUnsentOver24h> {
  void db;
  void clock;
  throw new Error('NotImplemented: readPayoutUnsentOver24h');
}

export async function readPayoutTransferResent(
  db: Kysely<DB>,
  clock: Clock,
): Promise<PayoutTransferResent> {
  void db;
  void clock;
  throw new Error('NotImplemented: readPayoutTransferResent');
}
