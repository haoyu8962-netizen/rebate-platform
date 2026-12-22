import { createDb, destroyDb, type DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { afterEach, expect, it } from 'vitest';
import { BIND_CONCURRENCY } from '../../linking/index.ts';
import { createRootLogger, loadConnectionConfig } from '../../platform/index.ts';
import { bankCardConcurrency, createBankCardAdmission } from './bank-card-admission.ts';

/** The pool size the api entry is configured with. */
const API_POOL = loadConnectionConfig('api', {
  DATABASE_URL: 'postgres://couli_app@127.0.0.1:1/unused',
  REDIS_URL: 'redis://127.0.0.1:1/0',
}).db.max;

const handles: Kysely<DB>[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((db) => destroyDb(db)));
});

/** A pool that never connects: nothing here runs a query. */
function pool(max: number): Kysely<DB> {
  const db = createDb({ connectionString: 'postgres://couli_app@127.0.0.1:1/unused', max });
  handles.push(db);
  return db;
}

it('[AC-B1-13p-U#21] bank cards and union bindings at their limits leave one api connection free', () => {
  const limit = bankCardConcurrency(API_POOL);
  expect(limit).toBeGreaterThanOrEqual(1);
  expect(limit + BIND_CONCURRENCY).toBe(API_POOL - 1);
  expect(bankCardConcurrency(1)).toBe(1);
});

it('[AC-B1-13p-U#22] the limit follows the pool; a full queue refuses without starting the work and logs it', async () => {
  const lines: Record<string, unknown>[] = [];
  const logger = createRootLogger(
    { level: 'trace', entry: 'api', appEnv: 'test' },
    { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) },
  );
  const admission = createBankCardAdmission({ db: pool(API_POOL), logger });
  const limit = bankCardConcurrency(API_POOL);
  const release = Promise.withResolvers<void>();
  let started = 0;
  const work = async () => {
    started += 1;
    await release.promise;
    return started;
  };
  const accepted = Array.from({ length: limit + 16 }, () => admission.run(work));
  try {
    expect(started).toBe(limit);
    expect(await admission.run(work)).toEqual({ kind: 'full' });
    expect(started).toBe(limit);
    expect(lines).toEqual([
      expect.objectContaining({
        reason: 'full',
        msg: 'payout_account_bank_card_admission_refused',
      }),
    ]);
  } finally {
    release.resolve();
  }
  const kinds = (await Promise.all(accepted)).map((result) => result.kind);
  expect(new Set(kinds)).toEqual(new Set(['completed']));
  expect(started).toBe(limit + 16);
});
