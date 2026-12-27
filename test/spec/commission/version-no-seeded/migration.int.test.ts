// B2-03zc (claude-independent) · BR-CALC-22, BR-CALC-11: 0169 numbers the versions that have no
// number — per app, after the app's greatest number, in created_at order — and writes nothing else.
// The file's own Up section runs over rows as an older database holds them (kit.ts says where).
import type { DB } from '@couli/db';
import type { Kysely } from 'kysely';
import { expect, it } from 'vitest';
import { scratchDatabase } from '../../ledger/recon-diffs-unresolved/kit.ts';
import {
  addVersion,
  APP,
  content,
  createRuleTables,
  expectNumbered,
  numbers,
  PLACEHOLDER,
  PLACEHOLDER_SINCE,
  runUp,
  upMigration,
  type VersionSeed,
} from './kit.ts';

/** Ids descend while created_at ascends in the fixtures, so an order by id would show. */
const id = (n: number) => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;

async function withRows(
  versions: readonly VersionSeed[],
  check: (db: Kysely<DB>, up: string) => Promise<void>,
): Promise<void> {
  const up = upMigration(); // before any database is opened: a missing file is assertion-red
  const scratch = await scratchDatabase();
  try {
    await createRuleTables(scratch.db);
    for (const version of versions) await addVersion(scratch.db, version);
    await check(scratch.db, up);
  } finally {
    await scratch.drop();
  }
}

async function numberById(db: Kysely<DB>): Promise<Record<string, number | null>> {
  return Object.fromEntries(
    (await numbers(db)).map((row) => [row.rule_version_id, row.version_no]),
  );
}

it('[AC-B2-03zc#3] 多个 App 的空号按各自最大号往后、按 created_at 顺序补上，已有的号不变', async () => {
  const rows: VersionSeed[] = [
    // The seeded placeholder alone in its app.
    { id: PLACEHOLDER, appId: APP, no: null, createdAt: '2026-10-05T00:00:00Z' },
    // No number at all; inserted out of created_at order.
    { id: id(12), appId: 'app_empty', no: null, createdAt: '2026-10-02T00:00:00Z' },
    {
      id: id(11),
      appId: 'app_empty',
      no: null,
      status: 'draft',
      createdAt: '2026-10-03T00:00:00Z',
    },
    {
      id: id(13),
      appId: 'app_empty',
      no: null,
      status: 'revoked',
      createdAt: '2026-10-01T00:00:00Z',
      // Its effective time is the latest of the app: the order is created_at, not effective_from.
      effectiveFrom: '2026-12-01T00:00:00Z',
    },
    // Mixed: a gap (1, 2 unused), the greatest number on a deleted draft, unnumbered rows created
    // both before and after the numbered ones.
    { id: id(25), appId: 'app_mixed', no: null, createdAt: '2026-09-01T00:00:00Z', note: '占位' },
    { id: id(24), appId: 'app_mixed', no: 3, createdAt: '2026-10-01T00:00:00Z', note: '第三版' },
    {
      id: id(23),
      appId: 'app_mixed',
      no: 7,
      status: 'draft',
      createdAt: '2026-10-02T00:00:00Z',
      deletedAt: '2026-10-03T00:00:00Z',
    },
    {
      id: id(22),
      appId: 'app_mixed',
      no: null,
      status: 'draft',
      createdAt: '2026-10-04T00:00:00Z',
      deletedAt: '2026-10-05T00:00:00Z',
    },
    { id: id(21), appId: 'app_mixed', no: null, createdAt: '2026-10-06T00:00:00Z' },
    // Nothing to number.
    { id: id(32), appId: 'app_done', no: 2, createdAt: '2026-10-01T00:00:00Z' },
    { id: id(31), appId: 'app_done', no: 1, createdAt: '2026-10-02T00:00:00Z' },
  ];
  await withRows(rows, async (db, up) => {
    await runUp(db, up);
    expect(await numberById(db)).toEqual({
      [PLACEHOLDER]: 1,
      [id(13)]: 1,
      [id(12)]: 2,
      [id(11)]: 3,
      [id(24)]: 3,
      [id(23)]: 7,
      [id(25)]: 8,
      [id(22)]: 9,
      [id(21)]: 10,
      [id(32)]: 2,
      [id(31)]: 1,
    });
    expectNumbered(await numbers(db));
  });
});

it('[AC-B2-03zc#3] 同一 App 里 created_at 相同的空号也各有各的号', async () => {
  const same = '2026-10-01T00:00:00Z';
  await withRows(
    [
      { id: id(41), appId: 'app_tie', no: 1, createdAt: '2026-09-01T00:00:00Z' },
      { id: id(42), appId: 'app_tie', no: null, status: 'draft', createdAt: same },
      { id: id(43), appId: 'app_tie', no: null, status: 'draft', createdAt: same },
    ],
    async (db, up) => {
      await runUp(db, up);
      const rows = await numbers(db);
      expectNumbered(rows);
      expect(rows.map((row) => row.version_no).sort()).toEqual([1, 2, 3]);
      expect(rows.find((row) => row.rule_version_id === id(41))?.version_no).toBe(1);
    },
  );
});

it('[AC-B2-03zc#3] 补号只写 version_no：版本的其他列、比例与预留表一字不变', async () => {
  await withRows(
    [
      // As older databases hold it: created in October, published and in effect since 2026-01-01.
      // created_at differs from both, so copying it into either column would show.
      {
        id: PLACEHOLDER,
        appId: APP,
        no: null,
        createdAt: '2026-10-05T00:00:00.123456Z',
        effectiveFrom: PLACEHOLDER_SINCE,
        publishedAt: PLACEHOLDER_SINCE,
      },
      {
        id: id(52),
        appId: 'app_mixed',
        no: 4,
        createdAt: '2026-10-01T00:00:00Z',
        effectiveFrom: '2026-10-08T00:00:00Z',
        note: '京东自购上调',
      },
      {
        id: id(51),
        appId: 'app_mixed',
        no: null,
        status: 'revoked',
        createdAt: '2026-10-02T00:00:00Z',
      },
      {
        id: id(50),
        appId: 'app_mixed',
        no: null,
        status: 'draft',
        createdAt: '2026-10-03T00:00:00Z',
        note: '删掉的草稿',
        deletedAt: '2026-10-04T00:00:00Z',
      },
    ],
    async (db, up) => {
      const before = await content(db, false);
      expect(before.versions).toHaveLength(4);
      expect(before.rules).toHaveLength(8);
      expect(before.reserves).toHaveLength(4);
      await runUp(db, up);
      expect(await content(db, false)).toEqual(before);
      expectNumbered(await numbers(db));
    },
  );
});
