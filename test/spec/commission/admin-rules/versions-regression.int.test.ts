import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { sql, type Transaction } from 'kysely';
import { expect, it, vi } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { dependencies, seedSample, service } from '../publish/fixtures.ts';
import { accepted, rejected, setup } from './kit.ts';

const h = useHarness();

it('[AC-B2-03l#9] 生效版本忽略生效时点已过的草稿和撤销版', async () => {
  // setup 先断言路由和三列均存在，再写入版本。
  const s = await setup(h);
  // 撤销发生在预定生效时点之前，试算时这两个时点均已过去。
  const revokedId = randomUUID();
  const publishedAt = '2030-06-03T12:00:00+08:00';
  const revokedAt = '2030-06-04T12:00:00+08:00';
  const effectiveFrom = '2030-06-09T12:00:00+08:00';
  await h.db.transaction().execute(async (tx) => {
    await sql`
      insert into app.commission_rule_versions
        (app_id, rule_version_id, version_no, status, effective_from, indirect_enabled,
         base_version_id, drafter_id, publisher_id, created_at, published_at, revoked_at)
      values
        (${s.appId}, ${revokedId}, 2, 'revoked', ${effectiveFrom},
         ${s.body.indirect_enabled}, ${s.baseId}, ${s.admin.id}, ${s.admin.id},
         ${publishedAt}, ${publishedAt}, ${revokedAt})
    `.execute(tx);
    await tx
      .insertInto('commission_rules')
      .values(
        s.body.rules.map((rule) => ({
          ...rule,
          app_id: s.appId,
          rule_version_id: revokedId,
          r_own_bp: 3_000,
        })),
      )
      .execute();
    await tx
      .insertInto('commission_rule_reserves')
      .values(
        s.body.reserves.map((reserve) => ({
          ...reserve,
          app_id: s.appId,
          rule_version_id: revokedId,
          reserve_bp: 3_000,
        })),
      )
      .execute();
  });

  const draft = await accepted(
    await s.api.create({
      ...s.body,
      effective_from: '2030-06-08T12:00:00+08:00',
      rules: s.body.rules.map((rule) => ({ ...rule, r_own_bp: 4_000 })),
      reserves: s.body.reserves.map((reserve) => ({ ...reserve, reserve_bp: 2_000 })),
    }),
    'detail',
  );
  const trialDraft = await accepted(await s.api.create(s.body), 'detail');
  await seedSample(h.db, s.sampleInput, s.baseId, {
    paidAt: '2030-06-10T12:00:00+08:00',
    n: 10_000n,
  });
  const result = await accepted(await s.api.trial(trialDraft.rule_version_id), 'trial');
  expect(result.sample_count).toBe(1);
  expect(result.report.platforms.find((row) => row.platform === 'taobao')?.current).toMatchObject({
    reserve_bp: 1_000,
    reserve_fen: 1_000,
    own_fen: 4_500,
  });

  const versions = [
    { rule_version_id: s.baseId, status: 'published', in_effect: true },
    { rule_version_id: draft.rule_version_id, status: 'draft', in_effect: false },
    { rule_version_id: revokedId, status: 'revoked', in_effect: false },
    { rule_version_id: trialDraft.rule_version_id, status: 'draft', in_effect: false },
  ];
  const { items } = await accepted(await s.api.list(), 'list');
  expect(items).toHaveLength(versions.length);
  for (const version of versions) {
    expect(items.find((item) => item.rule_version_id === version.rule_version_id)).toMatchObject(
      version,
    );
    expect(await accepted(await s.api.detail(version.rule_version_id), 'detail')).toMatchObject(
      version,
    );
  }
});

async function withHeldTransaction(
  action: (tx: Transaction<DB>) => Promise<void>,
  inspect: (holderPid: number) => Promise<void>,
) {
  const entered = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const job = h.db.transaction().execute(async (tx) => {
    const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(tx);
    await action(tx);
    entered.resolve(rows[0]!.pid);
    await release.promise;
  });
  void job.catch((error: unknown) => entered.reject(error));
  try {
    await inspect(await entered.promise);
  } finally {
    release.resolve();
    await job;
  }
}

it('[AC-B2-03l#10] 发布未提交时删除同一草稿，提交后拒绝删除且版本仍可读', async () => {
  const s = await setup(h);
  const { rule_version_id: id } = await accepted(await s.api.create(s.body), 'detail');
  const { trial_id: trialId } = await accepted(await s.api.trial(id), 'trial');
  const { deps } = dependencies();
  let removal: ReturnType<typeof s.api.remove> | undefined;
  try {
    await withHeldTransaction(
      async (tx) => {
        await tx
          .selectFrom('commission_rule_versions')
          .select('rule_version_id')
          .where('app_id', '=', s.appId)
          .orderBy('rule_version_id')
          .forUpdate()
          .execute();
        const published = await service.publish(
          tx,
          { appId: s.appId, actor: s.sampleInput.actor, draftId: id, trialId },
          { ...deps, clock: s.f.clock },
        );
        expect(published.status).toBe('published');
      },
      async (holderPid) => {
        await expect(
          h.db
            .selectFrom('commission_rule_versions')
            .select('rule_version_id')
            .where('app_id', '=', s.appId)
            .where('rule_version_id', '=', id)
            .forUpdate()
            .noWait()
            .execute(),
        ).rejects.toMatchObject({ code: '55P03' });
        expect(await s.versionRow(id)).toMatchObject({ status: 'draft', deleted_at: null });

        removal = s.api.remove(id);
        void removal.catch(() => undefined);
        // PostgreSQL 确认 DELETE 在等发布事务的锁后，才放行提交。
        await vi.waitFor(
          async () => {
            const { rows } = await sql<{ waiting: boolean }>`
              select exists (
                select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'
                  and ${holderPid}::int = any(pg_blocking_pids(pid))
              ) as waiting
            `.execute(h.db);
            expect(rows[0]?.waiting, 'DELETE 等待发布事务的锁').toBe(true);
          },
          { timeout: 5_000, interval: 20 },
        );
      },
    );
  } finally {
    // 观察超时也等请求结束，避免在测试清理前遗留请求。
    await removal?.catch(() => undefined);
  }

  expect(removal).toBeDefined();
  await rejected(await removal!, 20902, { resource: 'commission_rule_version' });
  expect(await s.versionRow(id)).toMatchObject({ status: 'published', deleted_at: null });
  const version = { rule_version_id: id, status: 'published' };
  const { items } = await accepted(await s.api.list(), 'list');
  expect(items.find((item) => item.rule_version_id === id)).toMatchObject(version);
  expect(await accepted(await s.api.detail(id), 'detail')).toMatchObject(version);
});

it('[AC-B2-03l#11] 删除未提交时发布同一草稿，提交后按版本不存在拒绝发布', async () => {
  // setup 先断言 deleted_at 列存在。
  const s = await setup(h);
  const { rule_version_id: id } = await accepted(await s.api.create(s.body), 'detail');
  const { trial_id: trialId } = await accepted(await s.api.trial(id), 'trial');
  const deletedAt = s.f.clock.now();
  let publication: ReturnType<typeof s.api.publish> | undefined;
  try {
    await withHeldTransaction(
      async (tx) => {
        await tx
          .selectFrom('commission_rule_versions')
          .select('rule_version_id')
          .where('app_id', '=', s.appId)
          .orderBy('rule_version_id')
          .forUpdate()
          .execute();
        const { rows } = await sql<{ rule_version_id: string }>`
          update app.commission_rule_versions
          set deleted_at = ${deletedAt}
          where app_id = ${s.appId} and rule_version_id = ${id}
            and status = 'draft' and deleted_at is null
          returning rule_version_id
        `.execute(tx);
        expect(rows).toEqual([{ rule_version_id: id }]);
      },
      async (holderPid) => {
        expect(await s.versionRow(id)).toMatchObject({ status: 'draft', deleted_at: null });

        publication = s.api.publish(id, trialId);
        void publication.catch(() => undefined);
        // PostgreSQL 确认发布在等删除事务的锁后，才放行提交。
        await vi.waitFor(
          async () => {
            const { rows } = await sql<{ waiting: boolean }>`
              select exists (
                select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'
                  and ${holderPid}::int = any(pg_blocking_pids(pid))
              ) as waiting
            `.execute(h.db);
            expect(rows[0]?.waiting, '发布等待删除事务的锁').toBe(true);
          },
          { timeout: 5_000, interval: 20 },
        );
      },
    );
  } finally {
    await publication?.catch(() => undefined);
  }

  expect(publication).toBeDefined();
  const unknownVersion = { fields: ['rule_version_id'] };
  await rejected(await publication!, 20001, unknownVersion);
  const { rows } = await sql<{
    status: string;
    published_at: Date | null;
    deleted_at: Date | null;
  }>`
    select status, published_at, deleted_at
    from app.commission_rule_versions
    where app_id = ${s.appId} and rule_version_id = ${id}
  `.execute(h.db);
  expect(rows).toEqual([{ status: 'draft', published_at: null, deleted_at: deletedAt }]);
  const { items } = await accepted(await s.api.list(), 'list');
  expect(items.some((item) => item.rule_version_id === id)).toBe(false);
  await rejected(await s.api.detail(id), 20001, unknownVersion);
  expect((await s.audits()).filter((row) => row.action === 'commission.rule.publish')).toEqual([]);
});
