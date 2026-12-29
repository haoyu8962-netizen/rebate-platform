import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { accepted, rejected, setup } from '../admin-rules/kit.ts';
import { FUTURE, stored } from '../publish/fixtures.ts';
import { blankTime } from './fixtures.ts';

const h = useHarness();
type Session = Awaited<ReturnType<typeof setup>>;
const invalid = { reason: 'commission_rule_invalid', fields: ['effective_from'] };
const stale = { resource: 'commission_rule_version', reason: 'base_version_changed' };
const five = '2030-06-12T12:00:05+08:00';
const six = '2030-06-12T12:00:06+08:00';
const seven = '2030-06-12T12:00:07+08:00';

async function draft(s: Session, base: string = s.baseId, time: string | null = null) {
  const body = { ...s.body, base_version_id: base, effective_from: time ?? blankTime<string>() };
  const created = await accepted(await s.api.create(body), 'detail');
  expect(created).toMatchObject({ status: 'draft', base_version_id: base });
  if (time === null) {
    expect(created.effective_from).toBeNull();
  } else {
    expect(new Date(created.effective_from ?? '')).toEqual(new Date(time));
  }
  return created.rule_version_id;
}

async function unchanged(s: Session, reject: () => Promise<void>) {
  const before = await stored(h.db, s.appId);
  const audits = await s.audits();
  await reject();
  expect(await stored(h.db, s.appId)).toEqual(before);
  expect(await s.audits()).toEqual(audits);
}

async function blocked(s: Session, id: string) {
  expect(await accepted(await s.api.validate(id), 'validation')).toEqual({
    valid: false,
    problems: [{ code: 'effective_not_increasing' }],
  });
  await unchanged(s, async () => rejected(await s.api.trial(id), 20001, invalid));
}

async function trial(s: Session, id: string) {
  const report = await accepted(await s.api.trial(id), 'trial');
  expect(report.sample_count).toBe(0);
  return report.trial_id;
}

async function release(s: Session, id: string, trialId: string, effective: string) {
  const published = await accepted(await s.api.publish(id, trialId), 'version');
  expect(published).toMatchObject({ rule_version_id: id, status: 'published' });
  expect(new Date(published.effective_from ?? '')).toEqual(new Date(effective));
  const rows = await stored(h.db, s.appId);
  expect(rows.versions.find((v) => v.rule_version_id === id)).toMatchObject({
    status: 'published',
    published_at: s.f.clock.now(),
    effective_from: new Date(effective),
  });
}

it.each([
  ['2030-06-12T12:00:05.300+08:00', six],
  ['2030-06-12T12:00:05.999+08:00', six],
  ['2030-06-12T12:00:05.000+08:00', five],
])('[AC-S2-41#1] 留空草稿直到发布 %s 才写入首个整秒，回答、库和审计一致', async (at, expected) => {
  const s = await setup(h);
  const id = await draft(s);
  const empty = { rule_version_id: id, status: 'draft', effective_from: null };
  expect(await accepted(await s.api.detail(id), 'detail')).toMatchObject(empty);
  const list = await accepted(await s.api.list(), 'list');
  expect(list.items).toContainEqual(expect.objectContaining(empty));

  s.f.clock.advanceMs(1200);
  expect(await accepted(await s.api.validate(id), 'validation')).toEqual({
    valid: true,
    problems: [],
  });
  s.f.clock.advanceMs(2000);
  const trialId = await trial(s, id);
  expect(await accepted(await s.api.detail(id), 'detail')).toMatchObject(empty);
  expect((await stored(h.db, s.appId)).versions).toContainEqual(expect.objectContaining(empty));

  s.f.clock.set(at);
  const before = await s.audits();
  await release(s, id, trialId, expected);
  const added = (await s.audits()).slice(before.length);
  expect(added).toMatchObject([
    { action: 'commission.rule.publish', target: id, after: { status: 'published' } },
  ]);
  // 审计使用已有的 after，允许 ISO 时间带不同偏移量，不限定子字段名。
  const times = Object.values(added[0]!.after ?? {}).filter((value) => typeof value === 'string');
  expect(times.map((value) => Date.parse(value))).toContain(Date.parse(expected));
  const detail = await accepted(await s.api.detail(id), 'detail');
  const { items } = await accepted(await s.api.list(), 'list');
  for (const version of [detail, items.find((item) => item.rule_version_id === id)]) {
    expect(version?.status).toBe('published');
    expect(new Date(version?.effective_from ?? '')).toEqual(new Date(expected));
  }
});

// 同内容、同窗口的零样本报告，换归属和基准，独立检查发布重验。
async function copyTrial(s: Session, sample: string, id: string, base: string) {
  const source = (await stored(h.db, s.appId)).trials.find((r) => r.trial_id === sample);
  expect(source).toMatchObject({ sample_count: 0, created_at: s.f.clock.now() });
  const trialId = randomUUID();
  await h.db
    .insertInto('commission_rule_trials')
    .values({
      ...source!,
      trial_id: trialId,
      rule_version_id: id,
      base_version_id: base,
      created_at: s.f.clock.now(),
    })
    .execute();
  return trialId;
}

it('[AC-S2-41#2] 同秒第二版校验、试算、发布均拒绝，过界后重新试算才成功', async () => {
  const s = await setup(h);
  s.f.clock.set('2030-06-12T12:00:05.300+08:00');
  const first = await draft(s);
  const sample = await trial(s, first);
  await release(s, first, sample, six);

  const second = await draft(s, first);
  await blocked(s, second);
  const trialId = await copyTrial(s, sample, second, first);
  s.f.clock.set('2030-06-12T12:00:05.999+08:00');
  await unchanged(s, async () => rejected(await s.api.publish(second, trialId), 20001, invalid));

  // 整秒仍相等。再过 1ms，首个可用整秒才是 07；向下取整会误拒绝。
  s.f.clock.set(six);
  await blocked(s, second);
  s.f.clock.advanceMs(1);
  expect(await accepted(await s.api.validate(second), 'validation')).toEqual({
    valid: true,
    problems: [],
  });
  await release(s, second, await trial(s, second), seven);
});

it('[AC-S2-41#3] 指定时间不回溯，未来版挡住立即发布，旧基准优先报冲突，撤销后可发布', async () => {
  const s = await setup(h);
  const immediate = await draft(s);
  const missed = await draft(s, s.baseId, five);
  const expired = await trial(s, missed);
  s.f.clock.set(six);
  await unchanged(s, async () => rejected(await s.api.publish(missed, expired), 20001, invalid));

  const priorTrial = await trial(s, immediate);
  const future = await draft(s, s.baseId, FUTURE);
  await release(s, future, await trial(s, future), FUTURE);
  const next = await draft(s, future);
  await blocked(s, next);
  const copy = await copyTrial(s, priorTrial, next, future);
  await unchanged(s, async () => rejected(await s.api.publish(next, copy), 20001, invalid));
  await unchanged(s, async () => rejected(await s.api.trial(immediate), 20902, stale));
  await unchanged(s, async () => {
    await rejected(await s.api.publish(immediate, priorTrial), 20902, stale);
  });

  const revoked = await accepted(await s.api.revoke(future), 'version');
  const detail = await accepted(await s.api.detail(future), 'detail');
  const { items } = await accepted(await s.api.list(), 'list');
  for (const version of [revoked, detail, items.find((item) => item.rule_version_id === future)]) {
    expect(version?.status).toBe('revoked');
    expect(new Date(version?.effective_from ?? '')).toEqual(new Date(FUTURE));
  }
  const refreshed = await trial(s, immediate);
  s.f.clock.set('2030-06-12T12:00:10.300+08:00');
  await release(s, immediate, refreshed, '2030-06-12T12:00:11+08:00');
});
