// F1-08czf, BR-WDR-31: a signature records only the version number it was given for, so one number
// must never stand for two texts. A number the configuration centre has ever put in force (someone
// may have signed it) is therefore spent, also after the configuration went back to an older one.
// The hand edits below go through the real configuration centre routes of the console entry, which
// write the history rows; every scenario checks that history first.
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'kysely';
import type { DB } from '@couli/db';
import { expect, it } from 'vitest';
import {
  NOW,
  publish,
  publishOk,
  rejected,
  request,
  setup,
  snapshot,
  type Setup,
} from '../agreements-admin/kit.ts';
import {
  KEYS,
  current,
  expectedValues,
  fileUrl,
  labor,
  laborFile,
  laborHistory,
  laborValues,
  member,
  publishLabor,
  sha256,
  sign,
  state,
  useStack,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));
const LABOR = 'labor_agreement';
const CONFIG_ITEMS = '/admin/v1/config-items';

/** The stored version of each key (0 when it was never written), as the console shows it. */
async function revisions(f: Setup): Promise<Map<string, number>> {
  const { items } = await state(stack.h, f.appId);
  return new Map(items.map((item) => [item.key, item.version]));
}
/** One save of several keys in the configuration centre. */
async function save(f: Setup, values: Record<string, unknown>): Promise<void> {
  const stored = await revisions(f);
  const items = Object.entries(values).map(([key, value]) => ({
    key,
    value,
    expected_version: stored.get(key) ?? 0,
  }));
  const { response } = await request(f.app, f.token, 'POST', `${CONFIG_ITEMS}/batch`, {
    items,
    reason: '样例手工修改',
  });
  expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
  expect(response.json().code).toBe(0);
  expect(laborValues(await state(stack.h, f.appId))).toMatchObject(values);
}
/** The version number, address and digest of a text written by hand, never published here. */
const HAND_DIGEST = sha256('样例手工正文');
const byHand = (version: number) => ({
  [KEYS.version]: version,
  [KEYS.url]: `https://docs.example.test/sample-${String(version)}.txt`,
  [KEYS.sha256]: HAND_DIGEST,
});
/** The same three keys as the publication of labor(version) left them. */
const asPublished = (version: number) => ({
  [KEYS.version]: version,
  [KEYS.url]: fileUrl(sha256(laborFile(version))),
  [KEYS.sha256]: sha256(laborFile(version)),
});
/** Every number the configuration has held for the app, oldest first. */
async function numbersUsed(f: Setup): Promise<unknown[]> {
  return laborHistory(await state(stack.h, f.appId))
    .filter((row) => row.key === KEYS.version)
    .map((row) => row.value);
}
/** Version 2 cannot be published, whoever would have to sign it, and nothing at all is written. */
async function secondRefused(f: Setup): Promise<void> {
  const before = await state(stack.h, f.appId);
  for (const min_version of [2, 1]) {
    await rejected(await publish(f, LABOR, labor(2, { min_version })), 'publish', 20902, {
      resource: 'agreement',
    });
    expect(await state(stack.h, f.appId)).toEqual(before);
  }
  expect(laborValues(before)).toEqual(expectedValues(1, 1, laborFile(1)));
}

it.each([
  ['1', '正是要发布的第 2 版', 2],
  ['2', '第 5 版，大于要发布的第 2 版', 5],
])(
  '[AC-F1-08czf-REUSE#%s] 配置中心手工改成%s、有用户签过、再改回第 1 版：发布第 2 版回 20902，零写入，配置仍是第 1 版',
  async (_n, _label, used) => {
    const f = await setup(stack.h);
    const user = await member(stack, f.appId);
    await publishLabor(f, 1);
    await save(f, byHand(used));
    const shown = await current(stack, user);
    expect(shown).toMatchObject({ version: used, text_sha256: HAND_DIGEST, need_sign: true });
    await sign(stack, user, shown);
    await save(f, asPublished(1));
    expect(await numbersUsed(f)).toEqual([1, used, 1]);
    const back = await current(stack, user);
    expect(back).toMatchObject({ version: 1, signed_version: used });
    const signatures = await user.rows();
    expect(signatures).toHaveLength(1);

    await secondRefused(f);
    // The signer still sees version 1; the signature still belongs to the hand-written text only.
    expect(await current(stack, user)).toEqual(back);
    expect(await user.rows()).toEqual(signatures);
  },
);

it('[AC-F1-08czf-REUSE#3] 只改过版本号一项、没人签、用配置中心的回滚退回：第 2 版同样不能再发布', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  await save(f, { [KEYS.version]: 2 });
  const expected_version = (await revisions(f)).get(KEYS.version)!;
  const { response } = await request(
    f.app,
    f.token,
    'POST',
    `${CONFIG_ITEMS}/${KEYS.version}/rollback`,
    { to_version: 1, expected_version, reason: '样例回滚' },
  );
  expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
  expect(response.json().code).toBe(0);
  expect(await numbersUsed(f)).toEqual([1, 2, 1]);
  await secondRefused(f);
});

it.each([
  ['退回第 1 版', [1]],
  ['退回第 1 版又改到第 2 版', [1, 2]],
] as const)(
  '[AC-F1-08czf-REUSE#4] 正常发过第 1、2 版，配置中心%s（都是发布过的版本）：发布第 3 版照常成功',
  async (_label, edits) => {
    const f = await setup(stack.h);
    await publishLabor(f, 1);
    await publishLabor(f, 2, { min_version: 1 });
    for (const version of edits) await save(f, asPublished(version));
    expect(await numbersUsed(f)).toEqual([1, 2, ...edits]);

    const row = await publishLabor(f, 3);
    expect(row).toMatchObject({ version: 3, min_version: 3, requires_resign: true });
    const after = await state(stack.h, f.appId);
    expect(laborValues(after)).toEqual(expectedValues(3, 3, laborFile(3)));
    expect(after.agreements.map((each) => each.version)).toEqual([1, 2, 3]);
    expect(after.texts.map((each) => each.version)).toEqual([1, 2, 3]);
    expect(await numbersUsed(f)).toEqual([1, 2, ...edits, 3]);
  },
);

it('[AC-F1-08czf-REUSE#5] 另一品牌手工用过第 2、5 版：本品牌发布第 2 版照常成功，另一品牌仍不能发布第 2 版', async () => {
  const f = await setup(stack.h);
  const other = await setup(stack.h);
  await publishLabor(other, 1);
  await save(other, byHand(2));
  await save(other, byHand(5));
  await save(other, asPublished(1));
  expect(await numbersUsed(other)).toEqual([1, 2, 5, 1]);
  const foreign = await state(stack.h, other.appId);

  await publishLabor(f, 1);
  await publishLabor(f, 2);
  expect(laborValues(await state(stack.h, f.appId))).toEqual(expectedValues(2, 2, laborFile(2)));
  expect(await state(stack.h, other.appId)).toEqual(foreign);
  await secondRefused(other);
});

it('[AC-F1-08czf-REUSE#6] 本品牌隐私政策的版本号历史到过第 3 版：不算劳务协议用过，劳务第 1、2 版照常发布', async () => {
  const f = await setup(stack.h);
  for (const expected_version of [0, 1, 2]) await publishOk(f, 'privacy', { expected_version });
  const { versions } = await state(stack.h, f.appId);
  expect(
    versions.filter((row) => row.key === 'legal.privacy.version').map((row) => row.value),
  ).toEqual([1, 2, 3]);
  await publishLabor(f, 1);
  await publishLabor(f, 2);
  expect(laborValues(await state(stack.h, f.appId))).toEqual(expectedValues(2, 2, laborFile(2)));
});

it.each(['privacy', 'agreement'] as const)(
  '[AC-F1-08czf-REUSE#7] %s 的版本号历史里出现过第 2、5 版又回到第 1 版：不受这项检查影响，发布第 2 版照常成功',
  async (type) => {
    const f = await setup(stack.h);
    const key = `legal.${type}.version`;
    await publishOk(f, type);
    // The configuration centre does not offer these keys, so the rows it would leave are written
    // directly: the item back at 1, with a history row for each step.
    const at = f.clock.now();
    for (const [version, value] of [
      [2, 2],
      [3, 5],
      [4, 1],
    ] as const) {
      const json = sql<number>`${JSON.stringify(value)}::jsonb`;
      await stack.h.db
        .insertInto('config_item_versions')
        .values({
          app_id: f.appId,
          key,
          version,
          value: json,
          updated_by: 'fixture',
          created_at: at,
        })
        .execute();
      await stack.h.db
        .updateTable('config_items')
        .set({ value: json, version, row_version: version - 1, updated_at: at })
        .where('app_id', '=', f.appId)
        .where('key', '=', key)
        .execute();
    }
    const row = await publishOk(f, type, { expected_version: 1 });
    expect(row).toMatchObject({ type, version: 2, min_version: 1 });
    const after = await snapshot(stack.h, f.appId);
    expect(after.items.find((item) => item.key === key)).toMatchObject({ value: 2, version: 5 });
    expect(after.versions.filter((item) => item.key === key).map((item) => item.value)).toEqual([
      1, 2, 5, 1, 2,
    ]);
  },
);

// The order is forced, never timed (as in concurrency.int.test.ts). The other side writes the tables
// directly: a configuration centre request commits before it answers, so it cannot be held open
// while the publication runs. It leaves what two saves leave: the item and one history row for each.
// The number in force is 1 before and after, so only a history read once the row lock is held shows
// that 2 was used; a history read before the wait misses it.
it('[AC-F1-08czf-REUSE#8] 发布第 2 版途中，另一事务锁着版本号一行、改成 2 又改回 1：发布等它提交后回 20902，零写入，配置仍是第 1 版', async () => {
  const f = await setup(stack.h);
  await publishLabor(f, 1);
  const before = await state(stack.h, f.appId);
  expect(await numbersUsed(f)).toEqual([1]);

  const { sending, seen } = await stack.h.db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
    const { pid } = rows[0]!;
    for (const [version, value] of [
      [2, 2],
      [3, 1],
    ] as const) {
      const json = sql<DB['config_items']['value']>`${JSON.stringify(value)}::jsonb`;
      const updated = await trx
        .updateTable('config_items')
        .set({ value: json, version, row_version: version - 1, updated_by: 'fixture' })
        .where('app_id', '=', f.appId)
        .where('key', '=', KEYS.version)
        .executeTakeFirstOrThrow();
      expect(updated.numUpdatedRows).toBe(1n);
      await trx
        .insertInto('config_item_versions')
        .values({
          app_id: f.appId,
          key: KEYS.version,
          version,
          value: json,
          updated_by: 'fixture',
          created_at: NOW,
        })
        .execute();
    }
    const own = await state({ ...stack.h, db: trx }, f.appId);

    let answered = false;
    const pending = publish(f, LABOR, labor(2)).finally(() => {
      answered = true;
    });
    const blocked = async () => {
      const waiting = await sql<{ count: number }>`
        SELECT count(DISTINCT pid)::int AS count FROM pg_locks
        WHERE NOT granted AND ${pid}::int = ANY (pg_blocking_pids(pid))`.execute(stack.h.db);
      return waiting.rows[0]!.count > 0;
    };
    // The poll only observes; the deadline only turns a hang into a failure.
    const deadline = Date.now() + 20_000;
    while (!(await blocked())) {
      expect(answered, 'the publication must wait for the other transaction').toBe(false);
      expect(Date.now(), 'the publication is blocked in time').toBeLessThan(deadline);
      await delay(10);
    }
    expect(answered).toBe(false);
    // Wrapped: a bare promise returned here would be awaited before the commit.
    return { sending: { pending }, seen: own };
  });

  await rejected(await sending.pending, 'publish', 20902, { resource: 'agreement' });
  const after = await state(stack.h, f.appId);
  expect(after).toEqual(seen);
  expect(await numbersUsed(f)).toEqual([1, 2, 1]);
  expect(after.versions).toHaveLength(before.versions.length + 2);
  expect(laborValues(after)).toEqual(expectedValues(1, 1, laborFile(1)));
  expect([after.articles, after.agreements, after.texts, after.audits]).toEqual([
    before.articles,
    before.agreements,
    before.texts,
    before.audits,
  ]);
});
