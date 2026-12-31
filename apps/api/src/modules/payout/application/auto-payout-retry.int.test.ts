// Implementer's integration test (B2-11i); the rule tests are test/spec/payout/auto-payout-retry/**.
import { createDb, destroyDb } from '@couli/db';
import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import { createAutoPayoutRetry, type AutoPayoutRetryOptions } from './auto-payout-retry.ts';

const NOW = new Date('2026-10-19T02:00:00.000Z');
const NOTHING = { scanned: 0, paying: 0, waiting: 0, manual: 0, failed: 0 };

it('[AC-B2-11i-UNIT#4] a run does nothing while another process holds one, and gives the lock back', async () => {
  const database = await createTestDatabase();
  const url = database.urlFor('couli_app');
  const db = createDb({ connectionString: url, max: 2 });
  const other = createDb({ connectionString: url, max: 1 });
  const lock = async (call: 'pg_try_advisory_lock' | 'pg_advisory_unlock') => {
    const { rows } = await sql<{
      ok: boolean;
    }>`SELECT ${sql.raw(call)}(hashtextextended('payout.auto_payout_retry', 0)) AS ok`.execute(
      other,
    );
    return rows[0]?.ok;
  };
  try {
    const reads = vi.spyOn(db, 'withSchema');
    // The queue is empty: nothing but `db` is used.
    const autoRetry = createAutoPayoutRetry({ db } as unknown as AutoPayoutRetryOptions);

    expect(await lock('pg_try_advisory_lock')).toBe(true);
    reads.mockClear();
    expect(await autoRetry.run(NOW)).toEqual(NOTHING);
    expect(reads).not.toHaveBeenCalled();

    expect(await lock('pg_advisory_unlock')).toBe(true);
    expect(await autoRetry.run(NOW)).toEqual(NOTHING);
    expect(reads).toHaveBeenCalled();
    expect(await lock('pg_try_advisory_lock')).toBe(true);

    reads.mockImplementationOnce(() => {
      throw new Error('synthetic read failure');
    });
    await lock('pg_advisory_unlock');
    await expect(autoRetry.run(NOW)).rejects.toThrow('synthetic read failure');
    expect(await lock('pg_try_advisory_lock')).toBe(true);
  } finally {
    await Promise.all([destroyDb(db), destroyDb(other)]);
    await database.drop();
  }
}, 120_000);
