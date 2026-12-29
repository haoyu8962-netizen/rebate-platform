import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely, type Transaction } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  BASE_TIME,
  dependencies,
  draftInput,
  seedActor,
  seedVersion,
  service,
  stored,
} from '../publish/fixtures.ts';
import {
  beneficiaries,
  commission,
  dependencies as snapshotDependencies,
  input,
  readRows,
  seedOrder,
} from '../snapshot/fixtures.ts';
import { blankTime } from './fixtures.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 60_000);

afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
}, 60_000);

const paidBefore = '2030-06-12T12:00:05+08:00';
const publication = '2030-06-12T12:00:05.300+08:00';
const effective = '2030-06-12T12:00:06+08:00';
const later = '2030-06-12T12:00:09.300+08:00';
const released = { status: 'published', effective_from: new Date(effective) };

async function success<T>(call: Promise<T>, step: string) {
  const [outcome] = await Promise.allSettled([call]);
  expect(outcome, step).toMatchObject({ status: 'fulfilled' });
  return call;
}

async function prepare() {
  const original = draftInput();
  await seedActor(db, original);
  const baseId = await seedVersion(db, original, { status: 'published', effective: BASE_TIME });
  const { appId, actor } = original;
  const next = {
    ...original,
    baseVersionId: baseId,
    effectiveFrom: blankTime<Date>(),
    reserves: original.reserves.map((r) => ({ ...r, reserve_bp: 2000n })),
  };
  const { clock, deps, append } = dependencies();
  async function ready() {
    const draft = await success(
      db.transaction().execute((tx) => service.createDraft(tx, next, deps)),
      '可留空起草',
    );
    expect(draft).toMatchObject({ status: 'draft', effective_from: null });
    const context = { appId, actor, draftId: draft.rule_version_id };
    const valid = await success(
      db.transaction().execute((tx) => service.validateDraft(tx, context, deps)),
      '留空草稿校验',
    );
    expect(valid).toEqual({ ok: true });
    const report = await success(
      db.transaction().execute((tx) => service.runTrial(tx, context, deps)),
      '留空草稿试算',
    );
    expect(report.sampleCount).toBe(0);
    return { ...context, trialId: report.trialId };
  }
  const first = await ready();
  const publish = (tx: Transaction<DB>, request = first) => service.publish(tx, request, deps);
  return { appId, baseId, clock, append, first, ready, publish };
}

type Fixture = Awaited<ReturnType<typeof prepare>>;

async function orderFor(f: Fixture, paidAt: string) {
  const order = input({ appId: f.appId, paidAt: new Date(paidAt), nBaseFen: 1000n });
  await seedOrder(db, order);
  const { deps } = snapshotDependencies(beneficiaries(order.ownerUserId));
  const snapshot = (tx: Transaction<DB>) =>
    commission.createCommissionSnapshot(tx, order, { ...deps, clock: f.clock });
  return {
    snapshot,
    take: () => success(db.transaction().execute(snapshot), '按付款时间生成快照'),
    read: () => readRows(db, order),
  };
}

type Rows = Awaited<ReturnType<typeof readRows>>;

function expectSplit(rows: Rows, version: string, side: 'old' | 'new') {
  // 1000 分佣金，预留从 10% 改为 20%，三方比例各为 50%、10%、5%。
  const old = side === 'old';
  expect(rows.splits).toMatchObject([
    {
      rule_version_id: version,
      reserve_fen: old ? 100n : 200n,
      base_fen: old ? 900n : 800n,
      platform_retain_fen: old ? 315n : 280n,
    },
  ]);
  expect(rows.amounts.map((r) => [r.role, r.amount_fen])).toEqual([
    ['direct', old ? 90n : 80n],
    ['indirect', old ? 45n : 40n],
    ['self', old ? 450n : 400n],
  ]);
}

it('[AC-S2-41#4] 回滚同时撤销发布和生效时间，重新提交两者一起可见', async () => {
  const f = await prepare();
  const before = await stored(db, f.appId);
  const id = f.first.draftId;
  expect(before.versions.find((v) => v.rule_version_id === id)).toMatchObject({
    status: 'draft',
    effective_from: null,
  });
  f.clock.set(publication);
  const tx = await db.startTransaction().execute();
  try {
    expect(await success(f.publish(tx), '事务内发布')).toMatchObject(released);
    const inside = await stored(tx, f.appId);
    expect(inside.versions.find((v) => v.rule_version_id === id)).toMatchObject(released);
    expect(await stored(db, f.appId)).toEqual(before);
  } finally {
    await tx.rollback().execute();
  }
  expect(await stored(db, f.appId)).toEqual(before);
  await success(db.transaction().execute(f.publish), '回滚后重新发布');
  const after = await stored(db, f.appId);
  expect(after.versions.find((v) => v.rule_version_id === id)).toMatchObject(released);
});

it('[AC-S2-41#5] 同秒付款的既有和晚到订单用旧版，下一秒起用新版，原快照不变', async () => {
  const f = await prepare();
  const prior = await orderFor(f, paidBefore);
  f.clock.set('2030-06-12T12:00:05.100+08:00');
  expect(await prior.take()).toMatchObject({ kind: 'created' });
  const original = await prior.read();
  expectSplit(original, f.baseId, 'old');

  f.clock.set(publication);
  expect(await success(db.transaction().execute(f.publish), '发布')).toMatchObject(released);
  f.clock.set(later);
  expect(await prior.read()).toEqual(original);
  expect(await prior.take()).toMatchObject({ kind: 'existing' });
  expect(await prior.read()).toEqual(original);
  const late = await orderFor(f, paidBefore);
  await late.take();
  expectSplit(await late.read(), f.baseId, 'old');
  for (const paidAt of [effective, '2030-06-12T12:00:07+08:00']) {
    const order = await orderFor(f, paidAt);
    await order.take();
    expectSplit(await order.read(), f.first.draftId, 'new');
  }
});

async function pid(tx: Transaction<DB>) {
  const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(tx);
  return rows[0]!.pid;
}

// 用两个真实事务的阻塞关系作屏障，确认正在等待后才推进时钟、提交持锁方。
async function overlap<T>(
  hold: (tx: Transaction<DB>) => Promise<void>,
  wait: (tx: Transaction<DB>) => Promise<T>,
  onBlocked: () => void,
) {
  const holder = await db.startTransaction().execute();
  let waiting: Promise<T> | undefined;
  let committed = false;
  try {
    await hold(holder);
    const holderPid = await pid(holder);
    const started = Promise.withResolvers<number>();
    waiting = db.transaction().execute(async (tx) => {
      started.resolve(await pid(tx));
      return wait(tx);
    });
    void waiting.catch((error: unknown) => started.reject(error));
    const waiterPid = await started.promise;
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ blocked: boolean }>`
          select ${holderPid}::int = any(pg_blocking_pids(${waiterPid}::int)) as blocked
        `.execute(db);
        expect(rows[0]?.blocked, '第二个事务正在等第一个事务放锁').toBe(true);
      },
      { interval: 20, timeout: 5000 },
    );
    onBlocked();
    await holder.commit().execute();
    committed = true;
    return await waiting;
  } finally {
    if (!committed) await holder.rollback().execute();
    if (waiting) await Promise.allSettled([waiting]);
  }
}

it('[AC-S2-41#6] 发布跨过生效秒才提交，边界付款的快照等锁后选新版', async () => {
  const f = await prepare();
  const boundary = await orderFor(f, effective);
  f.clock.set(publication);
  const result = await overlap(
    async (tx) => {
      expect(await success(f.publish(tx), '发布持锁')).toMatchObject(released);
      f.clock.set(effective);
    },
    boundary.snapshot,
    () => f.clock.set(later),
  );
  expect(result).toMatchObject({ kind: 'created', split: { rule_version_id: f.first.draftId } });
  expectSplit(await boundary.read(), f.first.draftId, 'new');
});

it('[AC-S2-41#7] 发布排在同应用快照之后，取放锁后的发布时刻和首个整秒', async () => {
  const f = await prepare();
  const prior = await orderFor(f, paidBefore);
  f.clock.set(publication);
  const published = await overlap(
    async (tx) => {
      expect(await success(prior.snapshot(tx), '快照持锁')).toMatchObject({ kind: 'created' });
    },
    f.publish,
    () => f.clock.set(later),
  );
  const expected = {
    status: 'published',
    published_at: new Date(later),
    effective_from: new Date('2030-06-12T12:00:10+08:00'),
  };
  expect(published).toMatchObject(expected);
  const { versions } = await stored(db, f.appId);
  expect(versions.find((v) => v.rule_version_id === f.first.draftId)).toMatchObject(expected);
});

it('[AC-S2-41#8] 两个同基准的留空草稿并发发布，后者因基准变化被拒且零写入', async () => {
  const f = await prepare();
  const second = await f.ready();
  f.clock.set(publication);
  let expected: Awaited<ReturnType<typeof stored>> | undefined;
  const race = overlap(
    async (tx) => {
      expect(await success(f.publish(tx), '首份发布')).toMatchObject(released);
      const winner = await stored(tx, f.appId);
      expect(winner.versions.find((v) => v.rule_version_id === second.draftId)).toMatchObject({
        status: 'draft',
        effective_from: null,
      });
      expected = winner;
    },
    (tx) => f.publish(tx, second),
    () => f.clock.advanceMs(1),
  );
  await expect(race).rejects.toMatchObject({ code: 'BASE_VERSION_MISMATCH' });
  expect(await stored(db, f.appId)).toEqual(expected);
  const audits = f.append.mock.calls.filter(([e]) => e.action === 'commission.rule.publish');
  expect(audits).toHaveLength(1);
  expect(audits[0]?.[0].target).toBe(f.first.draftId);
});
