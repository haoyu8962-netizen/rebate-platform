import type { Kysely } from 'kysely';
import { expect, it } from 'vitest';

import { createDb, destroyDb, poolMaxOf, type DB } from './index.ts';

const connectionString = 'postgres://couli_app@127.0.0.1:1/unused';

it('[AC-B1-13p-U#23] poolMaxOf gives the pool size of a createDb handle, pg’s default when none was given', async () => {
  const sized = createDb({ connectionString, max: 3 });
  const plain = createDb({ connectionString });
  try {
    expect(poolMaxOf(sized)).toBe(3);
    expect(poolMaxOf(plain)).toBe(10);
    expect(poolMaxOf({} as Kysely<DB>)).toBeUndefined();
  } finally {
    await Promise.all([destroyDb(sized), destroyDb(plain)]);
  }
});
