import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createCampaignAdmin } from '../../../../apps/api/src/modules/catalog/campaigns/admin.ts';
import type { AuditPort } from '../../../../apps/api/src/modules/platform/index.ts';
import { fixture, id, invalid, start, end, useDb } from './kit.ts';

const db = useDb(createTestDatabase);
function setup() {
  const f = fixture(db());
  const actor = { appId: f.appId, adminId: id(), ip: null };
  const append = vi.fn<AuditPort['append']>().mockResolvedValue(undefined);
  const admin = createCampaignAdmin({ ...f, audit: () => ({ append }) });
  const body = {
    campaign_id: id(),
    platform: 'vip',
    title: '合成专场',
    start_at: start.toISOString(),
    end_at: end.toISOString(),
  } as const;
  return { ...f, actor, append, admin, body };
}

it('[AC-B1-38#119] 手录活动无会场，以客户端编号作为来源并记录创建审计', async () => {
  const { admin, actor, body, append, rows } = setup();
  expect(await admin.create(actor, body)).toMatchObject({
    source: 'manual',
    has_venue: false,
    campaign_id: body.campaign_id,
  });
  expect(await rows()).toMatchObject([
    { id: body.campaign_id, source_ref: body.campaign_id, target_ref: null },
  ]);
  expect(append).toHaveBeenCalledWith(expect.objectContaining({ action: 'campaign_create' }));
});
it('[AC-B1-38#120] 重复编号返回资源冲突，原行和审计不变', async () => {
  const { admin, actor, body, append, rows } = setup();
  await admin.create(actor, body);
  const before = await rows();
  append.mockClear();
  await expect(admin.create(actor, { ...body, title: '第二次录入' })).rejects.toMatchObject({
    code: 20902,
    data: { resource: 'campaign' },
  });
  expect(await rows()).toEqual(before);
  expect(append).not.toHaveBeenCalled();
});
it('[AC-B1-38#121] 采集活动拒绝时间及封面字段，混入的合法修改也不落库', async () => {
  const f = setup();
  const key = await f.seed();
  const before = await f.rows();
  for (const patch of [
    { start_at: new Date(start.getTime() - 1000).toISOString() },
    { end_at: new Date(end.getTime() + 1000).toISOString() },
    { cover_url: 'https://cover.invalid/new' },
  ]) {
    await expect(f.admin.update(f.actor, key, { title: '修改', ...patch })).rejects.toMatchObject(
      invalid(...Object.keys(patch)),
    );
  }
  expect(await f.rows()).toEqual(before);
  expect(f.append).not.toHaveBeenCalled();
});
it('[AC-B1-38#122] 空更新明确指出请求体字段', async () => {
  const f = setup();
  await expect(f.admin.update(f.actor, await f.seed(), {})).rejects.toMatchObject(invalid('body'));
});
it('[AC-B1-38#123] 单独修改文字或显隐均标记人工维护，未传字段保留，审计含前后值', async () => {
  const f = setup();
  const a = await f.seed({ rules: '保留规则' }),
    b = await f.seed();
  await f.admin.update(f.actor, a, { summary: '人工简介' });
  await f.admin.update(f.actor, b, { hidden: true });
  expect(await f.rows()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: a, curated: true, summary: '人工简介', rules: '保留规则' }),
      expect.objectContaining({ id: b, curated: true, hidden_reason: 'admin' }),
    ]),
  );
  expect(f.append).toHaveBeenCalledTimes(2);
  for (const [event] of f.append.mock.calls)
    expect(event).toMatchObject({
      action: 'campaign_update',
      before: expect.anything(),
      after: expect.anything(),
    });
  expect(await f.admin.update(f.actor, b, { hidden: false })).toMatchObject({
    hidden_reason: null,
  });
});
it('[AC-B1-38#124] 目标文字与显隐未变化时不更新行也不审计', async () => {
  const f = setup();
  const key = await f.seed({ title: '相同标题' });
  const before = await f.rows();
  await f.admin.update(f.actor, key, { title: '相同标题', hidden: false });
  expect(await f.rows()).toEqual(before);
  expect(f.append).not.toHaveBeenCalled();
});
it('[AC-B1-38#125] 审计失败时创建和修改均回滚', async () => {
  const f = setup();
  const failure = new Error('模拟审计故障');
  f.append.mockRejectedValue(failure);
  await expect(f.admin.create(f.actor, f.body)).rejects.toThrow();
  expect(f.append).toHaveBeenCalledOnce();
  expect(await f.rows()).toEqual([]);
  const key = await f.seed();
  const before = await f.rows();
  await expect(f.admin.update(f.actor, key, { title: '将回滚' })).rejects.toThrow();
  expect(f.append).toHaveBeenCalledTimes(2);
  expect(await f.rows()).toEqual(before);
});
it('[AC-B1-38#126] 录入和编辑拒绝禁售词，原文字未修正也不能恢复显示', async () => {
  const f = setup();
  const blocked = '合成电 子烟';
  await expect(f.admin.create(f.actor, { ...f.body, summary: blocked })).rejects.toMatchObject({
    code: 20001,
    data: { fields: expect.any(Array) },
  });
  expect(await f.rows()).toEqual([]);
  const a = await f.seed(),
    b = await f.seed({ title: blocked, hidden_reason: 'text_blocked' });
  const before = await f.rows();
  for (const request of [
    () => f.admin.update(f.actor, a, { rules: blocked }),
    () => f.admin.update(f.actor, b, { hidden: false }),
  ]) {
    await expect(request()).rejects.toMatchObject({
      code: 20001,
      data: { fields: expect.any(Array) },
    });
  }
  expect(await f.rows()).toEqual(before);
  expect(f.append).not.toHaveBeenCalled();
});
it('[AC-B1-38#127] 后台含隐藏与手录活动，开始时间倒序，可按平台、来源和显隐筛选', async () => {
  const f = setup();
  await f.admin.create(f.actor, f.body);
  const hidden = await f.seed({ hidden_reason: 'admin', start_at: new Date(start.getTime() + 1) });
  await fixture(db()).seed();
  expect(await f.admin.list(f.actor, {})).toMatchObject({
    total: 2,
    items: [{ campaign_id: hidden }, { campaign_id: f.body.campaign_id }],
  });
  for (const filter of [{ hidden: true }, { source: 'api' as const }, { platform: 'jd' as const }])
    expect(await f.admin.list(f.actor, filter)).toMatchObject({
      total: 1,
      items: [{ campaign_id: hidden }],
    });
});
it('[AC-B1-38#128] 手录拒绝空时间区间和非安全封面地址', async () => {
  const f = setup();
  await expect(
    f.admin.create(f.actor, { ...f.body, end_at: f.body.start_at }),
  ).rejects.toMatchObject(invalid('start_at', 'end_at'));
  await expect(
    f.admin.create(f.actor, { ...f.body, cover_url: 'http://cover.invalid/a' }),
  ).rejects.toMatchObject({ code: 20001, data: { fields: expect.any(Array) } });
  expect(await f.rows()).toEqual([]);
  expect(f.append).not.toHaveBeenCalled();
});
