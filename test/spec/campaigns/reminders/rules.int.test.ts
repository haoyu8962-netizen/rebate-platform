import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readCampaignStartingPlannedAt } from '../../../../apps/api/src/modules/notification/application/campaign-starting-message.ts';
import {
  createCampaignReminders,
  deleteCampaignRemindersForUser,
} from '../../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import { at, clock, fixture, now } from './kit.ts';

let database: TestDatabase | undefined;
let db: Kysely<DB>;
beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb({ connectionString: database.urlFor('couli_app'), max: 8 });
}, 180_000);
afterAll(async () => {
  try {
    if (db) await destroyDb(db);
  } finally {
    await database?.drop();
  }
});

it('[AC-B1-38#202] 缺配置、关闭、字符串真值或读取失败都先于活动校验拒绝设置', async () => {
  const f = await fixture(db);
  const id = await f.campaign();
  for (const value of [null, false, 'true', new Error('读取失败')]) {
    const api = createCampaignReminders({
      sent: readCampaignStartingPlannedAt,
      db,
      clock,
      config: {
        async configValue() {
          if (value instanceof Error) throw value;
          return value === null ? null : { value, version: 1 };
        },
      },
    });
    for (const campaign of [id, randomUUID()])
      await expect(api.set(f.appId, f.userId, campaign)).rejects.toMatchObject({
        code: 30149,
        data: { reason: 'remind_disabled' },
      });
  }
  expect(await f.pending()).toEqual([]);
});

it('[AC-B1-38#203] 满额时先判不存在、跨应用或隐藏，再判已开始，最后才拒绝新增', async () => {
  const f = await fixture(db);
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const set = (id: string) => api.set(f.appId, f.userId, id);
  const ids = await f.campaigns(100);
  await f.seed(ids);
  const hidden = await f.campaign(-1);
  await db
    .updateTable('campaigns')
    .set({ hidden_reason: 'admin' })
    .where('id', '=', hidden)
    .execute();
  for (const id of [randomUUID(), hidden, await f.campaign(30, 'other_' + f.appId)])
    await expect(set(id)).rejects.toMatchObject({ code: 30701 });
  await db.updateTable('campaigns').set({ start_at: now }).where('id', '=', ids[0]!).execute();
  for (const id of [ids[0]!, await f.campaign(-121)])
    await expect(set(id)).rejects.toMatchObject({
      code: 30149,
      data: { reason: 'already_started' },
    });
  await expect(set(await f.campaign())).rejects.toMatchObject({
    code: 30149,
    data: { reason: 'reminder_limit' },
  });
  expect(await f.pending()).toHaveLength(100);
});

it('[AC-B1-38#204] 不足十分钟立即提醒，满百后重复设置保留原记录和原提醒时间', async () => {
  const f = await fixture(db);
  const id = await f.campaign(5);
  let instant = now;
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock: { now: () => instant },
    config: f.config,
  });
  const first = await api.set(f.appId, f.userId, id);
  expect(first.campaign_id).toBe(id);
  expect(new Date(first.remind_at)).toEqual(now);
  await f.seed(await f.campaigns(99));
  const before = await f.pending();
  instant = at(1);
  expect(await api.set(f.appId, f.userId, id)).toEqual(first);
  expect(await f.pending()).toEqual(before);
});

it('[AC-B1-38#205] 同一用户剩一个名额时并发设置不同活动仅一个成功', async () => {
  const f = await fixture(db);
  await f.seed(await f.campaigns(99));
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const results = await Promise.allSettled(
    (await f.campaigns(5)).map((id) => api.set(f.appId, f.userId, id)),
  );
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  for (const result of results)
    if (result.status === 'rejected')
      expect(result.reason).toMatchObject({ code: 30149, data: { reason: 'reminder_limit' } });
  expect(await f.pending()).toHaveLength(100);
});

it('[AC-B1-38#206] 关停后仍可按开始时间和活动编号列出本人可见提醒并幂等取消，其他用户和应用不受影响', async () => {
  const f = await fixture(db);
  const ids = (await f.campaigns(2)).sort();
  const early = await f.campaign(20);
  const hidden = await f.campaign();
  const other = 'other_' + f.appId;
  await f.seed([ids[1]!, ids[0]!, early, hidden]);
  await db
    .updateTable('campaigns')
    .set({ hidden_reason: 'text_blocked' })
    .where('id', '=', hidden)
    .execute();
  const peer = await f.seed([early], randomUUID());
  const elsewhere = await f.seed([await f.campaign(20, other)], f.userId, other);
  const configValue = vi.fn(async () => null);
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: { configValue },
  });
  const { items } = await api.list(f.appId, f.userId);
  expect(items.map((i) => i.campaign.campaign_id)).toEqual([early, ...ids]);
  expect(items.map((i) => new Date(i.remind_at))).toEqual([at(10), at(20), at(20)]);
  await api.remove(other, f.userId, early);
  expect(await f.pending()).toHaveLength(5);
  await api.remove(f.appId, f.userId, early);
  await api.remove(f.appId, f.userId, early);
  expect((await f.pending()).filter((r) => r.campaign_id === early)).toEqual(peer);
  expect(await f.pending()).toHaveLength(4);
  expect(await f.pending(other)).toEqual(elsewhere);
  expect(configValue).not.toHaveBeenCalled();
});

it('[AC-B1-38#207] 注销清理删除本应用本人全部提醒，保留同活动他人提醒及跨应用同用户提醒', async () => {
  const f = await fixture(db);
  const ids = await f.campaigns(100);
  await f.seed(ids);
  const peer = await f.seed([ids[0]!], randomUUID());
  const other = 'other_' + f.appId;
  const elsewhere = await f.seed([await f.campaign(30, other)], f.userId, other);
  await db
    .transaction()
    .execute((trx) => deleteCampaignRemindersForUser(trx, { appId: f.appId, userId: f.userId }));
  expect(await f.pending()).toEqual(peer);
  expect(await f.pending(other)).toEqual(elsewhere);
});

it('[AC-B1-38#216] 其他用户和其他应用满额不占本人名额，正常设置返回提前十分钟的时刻', async () => {
  const f = await fixture(db);
  const other = 'other_' + f.appId;
  await f.seed(await f.campaigns(100), randomUUID());
  await f.seed(await f.campaigns(100, 30, other), f.userId, other);
  const id = await f.campaign(30);
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const result = await api.set(f.appId, f.userId, id);
  expect(result.campaign_id).toBe(id);
  expect(new Date(result.remind_at)).toEqual(at(20));
  expect(
    (await f.pending()).filter((row) => row.user_id === f.userId).map((row) => row.campaign_id),
  ).toEqual([id]);
});

// 抓住按原始行数拒绝新增，或满额时误删有效提醒腾位的实现。
it('[AC-B1-38#219] 百条有效提醒时拒绝新增，改期已结束的活动在扫描前就释放名额', async () => {
  const f = await fixture(db);
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const ids = await f.campaigns(100);
  await f.seed(ids);
  const next = await f.campaign();
  const before = await f.pending();
  await expect(api.set(f.appId, f.userId, next)).rejects.toMatchObject({
    code: 30149,
    data: { reason: 'reminder_limit' },
  });
  expect(await f.pending()).toEqual(before);

  await db
    .updateTable('campaigns')
    .set({ start_at: at(-60), end_at: at(-1) })
    .where('id', '=', ids[0]!)
    .execute();
  expect((await api.set(f.appId, f.userId, next)).campaign_id).toBe(next);
  expect((await f.pending()).map((row) => row.campaign_id).sort()).toEqual(
    [...ids.slice(1), next].sort(),
  );
});
