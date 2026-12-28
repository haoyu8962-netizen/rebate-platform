// F1-08czf: a hand edit writes a legal.labor_agreement.* key while a publication is under way. The
// configuration centre shows these keys read only (config-readonly.int.test.ts), so the edit writes
// the tables directly, as a save left them while the keys were editable. The order is forced, never
// timed: the other side's transaction holds its uncommitted row, the test waits until PostgreSQL
// itself reports that the publication is blocked by exactly that backend, and only then lets the
// other side commit.
import { setTimeout as delay } from 'node:timers/promises';
import { sql, type Kysely } from 'kysely';
import type { DB } from '@couli/db';
import { expect, it } from 'vitest';
import {
  NOW,
  publish,
  rejected,
  setup,
  type Publish,
  type Sent,
  type Setup,
} from '../agreements-admin/kit.ts';
import {
  KEYS,
  expectedValues,
  labor,
  laborFile,
  laborValues,
  publishLabor,
  state,
  useStack,
  type State,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));
const LABOR = 'labor_agreement';

/** What a hand edit of the configuration left: the item at `version` and its history row. */
async function save(trx: Kysely<DB>, appId: string, key: string, value: number, version: number) {
  const json = sql<DB['config_items']['value']>`${JSON.stringify(value)}::jsonb`;
  if (version === 1)
    await trx
      .insertInto('config_items')
      .values({
        app_id: appId,
        key,
        value: json,
        version,
        row_version: 0,
        updated_by: 'fixture',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute();
  else {
    const updated = await trx
      .updateTable('config_items')
      .set({ value: json, version, row_version: version - 1, updated_by: 'fixture' })
      .where('app_id', '=', appId)
      .where('key', '=', key)
      .executeTakeFirstOrThrow();
    expect(updated.numUpdatedRows).toBe(1n);
  }
  await trx
    .insertInto('config_item_versions')
    .values({ app_id: appId, key, version, value: json, updated_by: 'fixture', created_at: NOW })
    .execute();
}

/** Backends waiting for a lock that backend `pid` holds. */
async function blockedBy(pid: number): Promise<number> {
  const { rows } = await sql<{ blocked: number }>`
    SELECT count(DISTINCT pid)::int AS blocked FROM pg_locks
    WHERE NOT granted AND ${pid}::int = ANY (pg_blocking_pids(pid))`.execute(stack.h.db);
  return rows[0]!.blocked;
}

/**
 * Publishes `body` while the other side's save is written but not committed; the save commits
 * once the publication is blocked by it. `seen` is the app's data as the other side left it.
 */
async function overlapped(
  f: Setup,
  body: Publish,
  change: (trx: Kysely<DB>) => Promise<void>,
): Promise<{ sent: Sent; seen: State }> {
  const { sending, seen } = await stack.h.db.transaction().execute(async (trx) => {
    const pid = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx)).rows[0]!
      .pid;
    await change(trx);
    const own = await state({ ...stack.h, db: trx }, f.appId);
    let answered = false;
    const request = publish(f, LABOR, body).finally(() => {
      answered = true;
    });
    // The poll only observes; the deadline only turns a hang into a failure.
    const deadline = Date.now() + 20_000;
    while ((await blockedBy(pid)) === 0) {
      expect(answered, 'the publication must wait for the other transaction').toBe(false);
      expect(Date.now(), 'the publication is blocked in time').toBeLessThan(deadline);
      await delay(10);
    }
    expect(answered).toBe(false);
    // Wrapped: a bare promise returned here would be awaited before the commit.
    return { sending: { request }, seen: own };
  });
  return { sent: await sending.request, seen };
}

it.each([
  [KEYS.version, 1],
  [KEYS.resign, 1],
])(
  '[AC-F1-08czf-CONCUR#1] 四键都不存在，发布第 1 版途中另一事务直接写库、提交了 %s=%i：回 20902，发布零新增，对方写的留着',
  async (key, value) => {
    const f = await setup(stack.h);
    const before = await state(stack.h, f.appId);
    expect(laborValues(before)).toEqual({});
    const { sent, seen } = await overlapped(f, labor(1), (trx) =>
      save(trx, f.appId, key, value, 1),
    );
    await rejected(sent, 'publish', 20902, { resource: 'agreement' });
    const after = await state(stack.h, f.appId);
    expect(after).toEqual(seen);
    expect(laborValues(after)).toEqual({ [key]: value });
    expect([after.articles, after.agreements, after.texts]).toEqual([[], [], []]);
    expect(after.audits).toEqual(before.audits);
    expect(after.versions).toHaveLength(before.versions.length + 1);
  },
);

it('[AC-F1-08czf-CONCUR#2] 对方只写了 resign_from_version=1：发布先回 20902，原样重试就成功', async () => {
  const f = await setup(stack.h);
  const { sent } = await overlapped(f, labor(1), (trx) => save(trx, f.appId, KEYS.resign, 1, 1));
  await rejected(sent, 'publish', 20902, { resource: 'agreement' });
  await publishLabor(f, 1);
  const after = await state(stack.h, f.appId);
  expect(laborValues(after)).toEqual(expectedValues(1, 1, laborFile(1)));
  expect(after.agreements).toHaveLength(1);
  expect(after.texts).toHaveLength(1);
});

it('[AC-F1-08czf-CONCUR#3] 四键已有，另一事务直接写库、把 resign_from_version 改成 2 尚未提交时发第 3 版 min_version=1：等对方提交后回 20001 min_version，配置仍是 2', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  await publishLabor(f, 2, { min_version: 1 });
  const { sent, seen } = await overlapped(f, labor(3, { min_version: 1 }), (trx) =>
    save(trx, f.appId, KEYS.resign, 2, 3),
  );
  await rejected(sent, 'publish', 20001);
  expect(sent.response.json().data['fields']).toEqual(['min_version']);
  const after = await state(stack.h, f.appId);
  expect(after).toEqual(seen);
  expect(laborValues(after)).toEqual({ ...expectedValues(2, 1, laborFile(2)), [KEYS.resign]: 2 });
});
