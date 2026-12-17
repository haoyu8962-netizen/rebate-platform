import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { advancePastSudoWindow } from '../../admin/step-up-tiers/kit.ts';
import { NOW, seedSample, stored } from '../publish/fixtures.ts';
import { accepted, rejected, setup } from './kit.ts';

const h = useHarness();
const versionConflict = { resource: 'commission_rule_version' };
const unknownVersion = { fields: ['rule_version_id'] };

it('[AC-B2-03l#1] fund.view 只读草稿，config.business 无二次验证可调八个接口', async () => {
  const s = await setup(h);
  const reader = await s.signInReadOnly();
  await advancePastSudoWindow(s.f.clock, async () => {
    expect((await s.f.read(reader.token)).statusCode).toBe(200);
    return s.f.read(s.token);
  });

  const denied = { reason: 'admin_permission_denied' };
  await rejected(await reader.api.create(s.body), 10403, denied);
  const draft = await accepted(await s.api.create(s.body), 'detail');
  const id = draft.rule_version_id;
  for (const api of [s.api, reader.api]) {
    const { items } = await accepted(await api.list(), 'list');
    expect(items).toContainEqual(expect.objectContaining({ rule_version_id: id, status: 'draft' }));
    expect(await accepted(await api.detail(id), 'detail')).toMatchObject({
      rule_version_id: id,
      status: 'draft',
      drafter_id: s.admin.id,
    });
  }

  await rejected(await reader.api.validate(id), 10403, denied);
  expect(await accepted(await s.api.validate(id), 'validation')).toEqual({
    valid: true,
    problems: [],
  });
  await rejected(await reader.api.trial(id), 10403, denied);
  const { trial_id } = await accepted(await s.api.trial(id), 'trial');
  await rejected(await reader.api.publish(id, trial_id), 10403, denied);
  expect(await accepted(await s.api.publish(id, trial_id), 'version')).toMatchObject({
    status: 'published',
    publisher_id: s.admin.id,
  });
  await rejected(await reader.api.revoke(id), 10403, denied);
  expect(await accepted(await s.api.revoke(id), 'version')).toMatchObject({ status: 'revoked' });

  const other = await accepted(await s.api.create(s.body), 'detail');
  await rejected(await reader.api.remove(other.rule_version_id), 10403, denied);
  expect(await accepted(await s.api.remove(other.rule_version_id), 'deleted')).toMatchObject({
    rule_version_id: other.rule_version_id,
  });
});

it('[AC-B2-03l#2] 草稿版本号递增且删除后仍不复用，备注允许空值和四十字', async () => {
  const s = await setup(h);
  expect(await accepted(await s.api.detail(s.baseId), 'detail')).toMatchObject({ version_no: 1 });
  const first = await accepted(await s.api.create(s.body), 'detail');
  expect(first.note).toBeNull();
  expect(first.version_no).toBeGreaterThan(1);

  const note = '调'.repeat(40);
  s.f.clock.advanceMs(1_000);
  const second = await accepted(await s.api.create({ ...s.body, note }), 'detail');
  expect(second.note).toBe(note);
  expect(second.version_no).toBeGreaterThan(first.version_no);
  expect(await s.versionRow(second.rule_version_id)).toMatchObject({
    note,
    version_no: second.version_no,
  });
  const tooLong = await s.api.create({ ...s.body, note: `${note}整` });
  await rejected(tooLong, 20001, { fields: ['note'] });

  const pages = [second, first];
  for (const [index, draft] of pages.entries()) {
    const page = index + 1;
    const query = `?status=draft&page=${page}&page_size=1`;
    const result = await accepted(await s.api.list(query), 'list');
    expect(result).toMatchObject({
      page,
      page_size: 1,
      total: 2,
      items: [{ rule_version_id: draft.rule_version_id }],
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).not.toHaveProperty('rules');
    expect(result.items[0]).not.toHaveProperty('reserves');
  }

  await accepted(await s.api.remove(second.rule_version_id), 'deleted');
  const third = await accepted(await s.api.create({ ...s.body, note: null }), 'detail');
  expect(third.note).toBeNull();
  expect(third.version_no).toBeGreaterThan(second.version_no);
});

it('[AC-B2-03l#3] 只软删草稿，写一条审计，删除后各种读写按不存在处理', async () => {
  const s = await setup(h);
  const body = { ...s.body, note: '保留删除记录' };
  const draft = await accepted(await s.api.create(body), 'detail');
  const id = draft.rule_version_id;
  const { trial_id } = await accepted(await s.api.trial(id), 'trial');
  const beforeAudit = await s.audits();
  const deleted = await accepted(await s.api.remove(id), 'deleted');
  expect(deleted.rule_version_id).toBe(id);
  expect(new Date(deleted.deleted_at)).toEqual(s.f.clock.now());
  expect(await s.versionRow(id)).toEqual({
    status: 'draft',
    version_no: draft.version_no,
    note: draft.note,
    deleted_at: new Date(deleted.deleted_at),
  });
  expect((await s.audits()).slice(beforeAudit.length)).toEqual([
    expect.objectContaining({
      action: 'commission.rule.draft_delete',
      admin_id: s.admin.id,
      target: id,
    }),
  ]);

  const list = await accepted(await s.api.list(), 'list');
  expect(list.items.map((item) => item.rule_version_id)).toEqual([s.baseId]);
  expect(list.total).toBe(1);
  for (const call of [s.api.detail, s.api.validate, s.api.trial, s.api.revoke, s.api.remove]) {
    await rejected(await call(id), 20001, unknownVersion);
  }
  await rejected(await s.api.publish(id, trial_id), 20001, unknownVersion);

  const other = await accepted(await s.api.create(s.body), 'detail');
  const pending = other.rule_version_id;
  const trial = await accepted(await s.api.trial(pending), 'trial');
  await accepted(await s.api.publish(pending, trial.trial_id), 'version');
  for (const status of ['published', 'revoked']) {
    const before = await stored(h.db, s.appId);
    expect(await s.versionRow(pending)).toMatchObject({ status, deleted_at: null });
    await rejected(await s.api.remove(pending), 20902, versionConflict);
    expect(await stored(h.db, s.appId)).toEqual(before);
    if (status === 'published') await accepted(await s.api.revoke(pending), 'version');
  }
});

it('[AC-B2-03l#4] 起草区分请求越界和不可存内容，缺预留照存但试算及发布拒绝', async () => {
  const s = await setup(h);
  const rules = [{ ...s.body.rules[0]!, r_own_bp: 8001 }, ...s.body.rules.slice(1)];
  const before = await stored(h.db, s.appId);
  await rejected(await s.api.create({ ...s.body, rules }), 20001, { fields: ['rules.0.r_own_bp'] });
  const duplicate = [...s.body.rules, s.body.rules[0]!];
  await rejected(await s.api.create({ ...s.body, rules: duplicate }), 20001, {
    fields: ['rules'],
    reason: 'commission_rule_invalid',
  });
  const unknownPlatform = await s.api.create({
    ...s.body,
    reserves: [...s.body.reserves, { platform: 'meituan', reserve_bp: 1_000 }],
  });
  await rejected(unknownPlatform, 20001, {
    fields: ['reserves'],
    reason: 'commission_rule_invalid',
  });
  expect(await stored(h.db, s.appId)).toEqual(before);

  const reserves = s.body.reserves.filter((reserve) => reserve.platform !== 'pdd');
  const incomplete = await accepted(await s.api.create({ ...s.body, reserves }), 'detail');
  const id = incomplete.rule_version_id;
  expect(incomplete.reserves).toHaveLength(reserves.length);
  expect(incomplete.reserves).toEqual(expect.arrayContaining(reserves));
  expect(await accepted(await s.api.validate(id), 'validation')).toMatchObject({
    valid: false,
    problems: expect.arrayContaining([{ code: 'missing_reserve', platform: 'pdd' }]),
  });
  const invalid = { fields: ['reserves'], reason: 'commission_rule_invalid' };
  await rejected(await s.api.trial(id), 20001, invalid);

  // 用同基准、同时间窗口的空样本报告，单独验证发布对缺预留的重验。
  const complete = await accepted(await s.api.create(s.body), 'detail');
  const example = await accepted(await s.api.trial(complete.rule_version_id), 'trial');
  const trialId = randomUUID();
  const copied = await sql<{ trial_id: string }>`
    insert into app.commission_rule_trials
      (trial_id, app_id, rule_version_id, base_version_id, sample_from, sample_to,
       sample_count, sample_hash, report, created_by, created_at)
    select ${trialId}, app_id, ${id}, base_version_id, sample_from, sample_to,
      sample_count, sample_hash, report, created_by, created_at
    from app.commission_rule_trials
    where app_id = ${s.appId} and trial_id = ${example.trial_id}
    returning trial_id
  `.execute(h.db);
  expect(copied.rows).toEqual([{ trial_id: trialId }]);
  const beforePublish = await stored(h.db, s.appId);
  await rejected(await s.api.publish(id, trialId), 20001, invalid);
  expect(await stored(h.db, s.appId)).toEqual(beforePublish);
});

it('[AC-B2-03l#5] 校验只追加一条审计，版本、比例和预留均不改动', async () => {
  const s = await setup(h);
  const draft = await accepted(await s.api.create(s.body), 'detail');
  const before = await stored(h.db, s.appId);
  const beforeAudit = await s.audits();
  expect(await accepted(await s.api.validate(draft.rule_version_id), 'validation')).toEqual({
    valid: true,
    problems: [],
  });
  expect(await stored(h.db, s.appId)).toEqual(before);
  expect((await s.audits()).slice(beforeAudit.length)).toEqual([
    expect.objectContaining({
      action: 'commission.rule.validate',
      admin_id: s.admin.id,
      target: draft.rule_version_id,
      after: expect.objectContaining({ valid: true }),
    }),
  ]);
});

it('[AC-B2-03l#6] 试算现行列用生效版，零样本也可发布', async () => {
  for (const sampleCount of [0, 1]) {
    const s = await setup(h);
    const pendingBody = {
      ...s.body,
      reserves: s.body.reserves.map((reserve) => ({ ...reserve, reserve_bp: 2_000 })),
    };
    const pending = await accepted(await s.api.create(pendingBody), 'detail');
    const pendingId = pending.rule_version_id;
    const { trial_id: trialId } = await accepted(await s.api.trial(pendingId), 'trial');
    const published = await accepted(await s.api.publish(pendingId, trialId), 'version');
    expect(published).toMatchObject({ status: 'published', in_effect: false });
    const currentVersion = await accepted(await s.api.detail(s.baseId), 'detail');
    expect(currentVersion.in_effect).toBe(true);

    const nextBody = {
      ...s.body,
      base_version_id: pendingId,
      effective_from: '2030-06-14T12:00:00+08:00',
      reserves: s.body.reserves.map((reserve) => ({ ...reserve, reserve_bp: 3_000 })),
    };
    const next = await accepted(await s.api.create(nextBody), 'detail');
    const nextId = next.rule_version_id;
    if (sampleCount === 1) await seedSample(h.db, s.sampleInput, s.baseId, { n: 10_000n });
    const result = await accepted(await s.api.trial(nextId), 'trial');
    expect(result.sample_count).toBe(sampleCount);
    expect(result.report.platforms.find((row) => row.platform === 'taobao')).toMatchObject({
      current: { reserve_bp: 1_000, reserve_fen: sampleCount === 0 ? 0 : 1_000 },
      draft: { reserve_bp: 3_000, reserve_fen: sampleCount === 0 ? 0 : 3_000 },
    });
    if (sampleCount === 0) {
      const zeroTotals = {
        reserve_fen: 0,
        own_fen: 0,
        direct_fen: 0,
        indirect_fen: 0,
        platform_retain_fen: 0,
      };
      for (const { current, draft } of result.report.platforms) {
        expect(current).toMatchObject(zeroTotals);
        expect(draft).toMatchObject(zeroTotals);
      }
    }
    const released = await accepted(await s.api.publish(nextId, result.trial_id), 'version');
    expect(released).toMatchObject({
      rule_version_id: nextId,
      base_version_id: pendingId,
      status: 'published',
      in_effect: false,
    });
  }
});

it('[AC-B2-03l#7] 起草拒绝无效基准，试算和发布拒绝旧基准', async () => {
  const s = await setup(h);
  const soon = await accepted(await s.api.create(s.body), 'detail');
  const laterBody = { ...s.body, effective_from: '2030-06-14T12:00:00+08:00' };
  const later = await accepted(await s.api.create(laterBody), 'detail');
  const soonTrial = await accepted(await s.api.trial(soon.rule_version_id), 'trial');
  const laterTrial = await accepted(await s.api.trial(later.rule_version_id), 'trial');
  await accepted(await s.api.publish(soon.rule_version_id, soonTrial.trial_id), 'version');

  const oldBase = await accepted(await s.api.create(laterBody), 'detail');
  expect(oldBase.base_version_id).toBe(s.baseId);
  const stale = { ...versionConflict, reason: 'base_version_changed' };
  await rejected(await s.api.trial(later.rule_version_id), 20902, stale);
  await rejected(await s.api.publish(later.rule_version_id, laterTrial.trial_id), 20902, stale);

  await accepted(await s.api.revoke(soon.rule_version_id), 'version');
  for (const baseId of [randomUUID(), soon.rule_version_id, later.rule_version_id]) {
    await rejected(await s.api.create({ ...s.body, base_version_id: baseId }), 20001, {
      fields: ['base_version_id'],
    });
  }
});

it('[AC-B2-03l#8] 带试算编号发布，无请求体撤销，生效时刻起拒绝撤销', async () => {
  const s = await setup(h);
  const future = await accepted(await s.api.create(s.body), 'detail');
  const futureId = future.rule_version_id;
  const futureTrial = await accepted(await s.api.trial(futureId), 'trial');
  const published = await accepted(await s.api.publish(futureId, futureTrial.trial_id), 'version');
  expect(published).toMatchObject({
    rule_version_id: futureId,
    status: 'published',
    in_effect: false,
  });
  expect(new Date(published.published_at!)).toEqual(s.f.clock.now());
  const revoked = await accepted(await s.api.revoke(futureId), 'version');
  expect(revoked).toMatchObject({ rule_version_id: futureId, status: 'revoked', in_effect: false });
  expect(new Date(revoked.revoked_at!)).toEqual(s.f.clock.now());

  const body = { ...s.body, effective_from: NOW };
  const immediate = await accepted(await s.api.create(body), 'detail');
  const immediateId = immediate.rule_version_id;
  const { trial_id: trialId } = await accepted(await s.api.trial(immediateId), 'trial');
  const active = await accepted(await s.api.publish(immediateId, trialId), 'version');
  expect(active).toMatchObject({
    rule_version_id: immediateId,
    status: 'published',
    in_effect: true,
  });
  const previous = await accepted(await s.api.detail(s.baseId), 'detail');
  expect(previous.in_effect).toBe(false);
  await rejected(await s.api.revoke(immediateId), 20902, {
    ...versionConflict,
    reason: 'already_effective',
  });
});
