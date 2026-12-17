import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import { sql, type Kysely, type Transaction } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  BASE_TIME,
  FUTURE,
  dependencies as publicationDependencies,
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

async function prepare(nextStatus: 'draft' | 'published') {
  const draft = draftInput();
  const base = { ...draft, reserves: draft.reserves.map((row) => ({ ...row, reserve_bp: 0n })) };
  await seedActor(db, base);
  const baseId = await seedVersion(db, base, { status: 'published', effective: BASE_TIME });
  const next = {
    ...base,
    baseVersionId: baseId,
    rules: base.rules.map((row) => (row.order_type === 'self' ? { ...row, r_own_bp: 6000n } : row)),
  };
  const nextId = await seedVersion(db, next, { status: nextStatus });
  const order = input({
    appId: base.appId,
    paidAt: new Date('2030-06-14T12:00:00+08:00'),
    nBaseFen: 1000n,
  });
  await seedOrder(db, order);

  const { versions, rules, reserves, splits } = await stored(db, base.appId);
  expect(versions).toHaveLength(2);
  expect(versions.find((row) => row.rule_version_id === baseId)).toMatchObject({
    status: 'published',
    effective_from: new Date(BASE_TIME),
  });
  expect(versions.find((row) => row.rule_version_id === nextId)).toMatchObject({
    status: nextStatus,
    base_version_id: baseId,
    effective_from: new Date(FUTURE),
  });
  const ownRatio = (versionId: string) =>
    rules.find(
      (row) =>
        row.rule_version_id === versionId &&
        row.platform === order.platform &&
        row.level === 'L1' &&
        row.order_type === order.orderType,
    )?.r_own_bp;
  expect([ownRatio(baseId), ownRatio(nextId)]).toEqual([5000, 6000]);
  expect(reserves.map((row) => row.reserve_bp)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(order.paidAt.getTime()).toBeGreaterThan(new Date(FUTURE).getTime());
  expect(splits).toEqual([]);

  return { baseId, nextId, base, order };
}

async function backendPid(tx: Transaction<DB>) {
  const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(tx);
  return rows[0]!.pid;
}

async function snapshotDuringChange<T>(
  change: (tx: Transaction<DB>) => Promise<void>,
  takeSnapshot: (tx: Transaction<DB>, changeCommitted: Promise<void>) => Promise<T>,
): Promise<T> {
  const holderReady = Promise.withResolvers<number>();
  const releaseHolder = Promise.withResolvers<void>();
  const holder = db.transaction().execute(async (tx) => {
    const pid = await backendPid(tx);
    await change(tx);
    holderReady.resolve(pid);
    await releaseHolder.promise;
  });
  void holder.catch((error: unknown) => holderReady.reject(error));

  const holderPid = await holderReady.promise;
  const snapshotReady = Promise.withResolvers<number>();
  const snapshot = db
    .transaction()
    .setIsolationLevel('read committed')
    .execute(async (tx) => {
      snapshotReady.resolve(await backendPid(tx));
      return takeSnapshot(tx, holder);
    });
  void snapshot.catch((error: unknown) => snapshotReady.reject(error));

  try {
    const snapshotPid = await snapshotReady.promise;
    await vi.waitFor(
      async () => {
        const { rows } = await sql<{ waiting: boolean }>`
          select exists (
            select 1 from pg_stat_activity
            where pid = ${snapshotPid} and wait_event_type = 'Lock'
              and ${holderPid}::int = any(pg_blocking_pids(pid))
          ) as waiting
        `.execute(db);
        expect(rows[0]?.waiting, '快照事务等待规则变更事务的锁').toBe(true);
      },
      { timeout: 5_000, interval: 20 },
    );
  } finally {
    releaseHolder.resolve();
    // 屏障失败时也等两个事务结束，再由测试清理数据库。
    await Promise.allSettled([holder, snapshot]);
  }
  await holder;
  return snapshot;
}

function lockVersion(appId: string, versionId: string) {
  return db.transaction().execute((tx) => {
    return tx
      .selectFrom('commission_rule_versions')
      .select(['rule_version_id', 'status'])
      .where('app_id', '=', appId)
      .where('rule_version_id', '=', versionId)
      .forNoKeyUpdate()
      .noWait()
      .execute();
  });
}

it('[AC-B2-03l#12] 发布持锁时快照等待提交并按新版本固化', async () => {
  const { base, nextId, order } = await prepare('draft');
  const { deps } = publicationDependencies();
  const snapshot = snapshotDependencies(beneficiaries(order.ownerUserId));
  const context = { appId: order.appId, actor: base.actor, draftId: nextId };
  const trial = await db.transaction().execute((tx) => service.runTrial(tx, context, deps));
  expect(trial.trialId).toBeTruthy();
  expect(trial.sampleCount).toBe(0);

  const result = await snapshotDuringChange(
    async (tx) => {
      const published = await service.publish(tx, { ...context, trialId: trial.trialId }, deps);
      expect(published).toMatchObject({ rule_version_id: nextId, status: 'published' });
    },
    (tx) => commission.createCommissionSnapshot(tx, order, snapshot.deps),
  );

  expect(result).toMatchObject({ kind: 'created', split: { rule_version_id: nextId } });
  const written = await readRows(db, order);
  expect(written.splits).toMatchObject([{ rule_version_id: nextId, base_fen: 1000n }]);
  const selfAmounts = written.amounts.filter((row) => row.role === 'self');
  expect(selfAmounts).toMatchObject([{ base_fen: 1000n, amount_fen: 600n }]);
  const replay = await db.transaction().execute((tx) => {
    return commission.createCommissionSnapshot(tx, order, snapshot.deps);
  });
  expect(replay).toMatchObject({ kind: 'existing', split: { rule_version_id: nextId } });
  expect(await readRows(db, order)).toEqual(written);
});

it('[AC-B2-03l#13] 撤销与快照并发时跳过撤销版并锁住草稿', async () => {
  const { base, baseId, nextId, order } = await prepare('published');
  const draftId = await seedVersion(db, { ...base, baseVersionId: nextId });
  const publication = publicationDependencies();
  const snapshot = snapshotDependencies(beneficiaries(order.ownerUserId));
  expect(publication.clock.now().getTime()).toBeLessThan(new Date(FUTURE).getTime());
  const draftRow = { rule_version_id: draftId, status: 'draft' };
  expect(await lockVersion(order.appId, draftId)).toEqual([draftRow]);

  await snapshotDuringChange(
    async (tx) => {
      const revoked = await service.revoke(
        tx,
        { appId: order.appId, actor: base.actor, versionId: nextId },
        publication.deps,
      );
      expect(revoked).toMatchObject({ rule_version_id: nextId, status: 'revoked' });
    },
    async (tx, changeCommitted) => {
      const result = await commission.createCommissionSnapshot(tx, order, snapshot.deps);
      await changeCommitted;
      expect(result).toMatchObject({ kind: 'created', split: { rule_version_id: baseId } });
      const { amounts } = await readRows(tx, order);
      const selfAmounts = amounts.filter((row) => row.role === 'self');
      expect(selfAmounts).toMatchObject([{ base_fen: 1000n, amount_fen: 500n }]);

      // NO KEY UPDATE 与外键的 KEY SHARE 兼容，与版本行上的 SHARE 冲突。
      const locked = { code: '55P03' };
      await expect(lockVersion(order.appId, baseId), 'V1 行锁').rejects.toMatchObject(locked);
      await expect(lockVersion(order.appId, draftId), 'V3 行锁').rejects.toMatchObject(locked);
    },
  );

  await expect(lockVersion(order.appId, draftId)).resolves.toEqual([draftRow]);
});
