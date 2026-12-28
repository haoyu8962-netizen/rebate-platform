import { randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB } from '@couli/db';
import { createTestDatabase, type TestDatabase } from '@couli/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  createCampaignReminderScan,
  createCampaignReminders,
  type CampaignReminderScanOptions,
} from '../../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import { createContentReader } from '../../../../apps/api/src/modules/content/index.ts';
import {
  recordCampaignStartingMessage as record,
  readCampaignStartingPlannedAt,
} from '../../../../apps/api/src/modules/notification/application/campaign-starting-message.ts';
import { at, clock, fixture, key, now, title } from './kit.ts';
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

// runDue scans all apps in this file's dedicated database.
afterEach(async () => {
  await db.deleteFrom('campaign_reminders').execute();
});
async function setup(enabled = true) {
  const f = await fixture(db);
  await db
    .insertInto('config_items')
    .values({ app_id: f.appId, key, value: enabled, version: 1, updated_by: 'synthetic' })
    .execute();
  return f;
}
function scan(options: Partial<CampaignReminderScanOptions> = {}) {
  return createCampaignReminderScan({
    db,
    clock,
    config: createContentReader({ db, clock: options.clock ?? clock }),
    record,
    reachable: async () => true,
    logger: { warn: vi.fn() },
    ...options,
  }).runDue();
}

it('[AC-B1-38#208] 提前十分钟的前一毫秒不动，到点写一条并删行，重跑不重复', async () => {
  const f = await setup();
  const rows = await f.seed([await f.campaign(10)]);
  await scan({ clock: { now: () => new Date(now.getTime() - 1) } });
  expect(await f.pending()).toEqual(rows);
  expect(await f.messages()).toEqual({ logs: [], inbox: [] });
  await scan();
  expect(await f.pending()).toEqual([]);
  expect((await f.messages()).inbox).toHaveLength(1);
  await scan();
  expect((await f.messages()).inbox).toHaveLength(1);
});

it('[AC-B1-38#209] 延期的提醒保留，提前到触发点的提醒按新时间发送', async () => {
  const f = await setup();
  const later = await f.campaign(5);
  const earlier = await f.campaign(40);
  const retained = await f.seed([later]);
  const sent = await f.seed([earlier]);
  await db
    .updateTable('campaigns')
    .set({ start_at: at(40) })
    .where('id', '=', later)
    .execute();
  await db
    .updateTable('campaigns')
    .set({ start_at: at(10) })
    .where('id', '=', earlier)
    .execute();
  await scan();
  expect(await f.pending()).toEqual(retained);
  const { logs, inbox } = await f.messages();
  expect(logs.map((l) => l.dedupe_key)).toEqual(['campaign_start:' + sent[0]!.id]);
  expect(inbox[0]?.body).toMatch(/(?:^|\D)0?0\s*[:：时点]\s*37(?!\d)/u);
});

it('[AC-B1-38#210] 隐藏、恰好结束、开始超过一小时和账号不可达的提醒删行不发，满一小时仍可发', async () => {
  const f = await setup();
  const hidden = await f.campaign(5);
  const ended = await f.campaign(-5);
  await db
    .updateTable('campaigns')
    .set({ hidden_reason: 'admin' })
    .where('id', '=', hidden)
    .execute();
  await db.updateTable('campaigns').set({ end_at: now }).where('id', '=', ended).execute();
  await f.seed([hidden, ended, await f.campaign(-61)]);
  const unreachable = randomUUID();
  await f.seed([await f.campaign(5)], unreachable);
  const valid = await f.seed([await f.campaign(-60)]);
  const writer = vi.fn(record);
  await scan({
    record: writer,
    reachable: async (_trx, app, user) => app === f.appId && user !== unreachable,
  });
  expect(await f.pending()).toEqual([]);
  expect(writer).toHaveBeenCalledTimes(1);
  expect(writer.mock.calls[0]?.[1].reminderId).toBe(valid[0]!.id);
  expect((await f.messages()).inbox).toHaveLength(1);
});

it('[AC-B1-38#211] 写信后抛错只回滚该条并匿名告警，其他条照发，重试补发', async () => {
  const f = await setup();
  const failed = await f.seed([await f.campaign(1)]);
  const success = await f.seed([await f.campaign(2)]);
  const warn = vi.fn();
  await scan({
    logger: { warn },
    record: async (trx, input) => {
      const written = await record(trx, input);
      if (input.reminderId === failed[0]!.id) throw new Error('合成故障');
      return written;
    },
  });
  expect(warn).toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toContain(f.userId);
  expect(await f.pending()).toEqual(failed);
  const { logs, inbox } = await f.messages();
  expect(logs.map((l) => l.dedupe_key)).toEqual(['campaign_start:' + success[0]!.id]);
  expect(inbox).toHaveLength(1);
  await scan();
  expect(await f.pending()).toEqual([]);
  expect((await f.messages()).inbox).toHaveLength(2);
});

it('[AC-B1-38#212] 关闭提醒的应用保留未过期行并清理过期行，其他应用照发', async () => {
  const off = await setup(false);
  const on = await setup();
  const retained = await off.seed([await off.campaign(5)]);
  await off.seed([await off.campaign(-121)]);
  await on.seed([await on.campaign(5)]);
  await scan();
  expect(await off.pending()).toEqual(retained);
  expect(await off.messages()).toEqual({ logs: [], inbox: [] });
  expect(await on.pending()).toEqual([]);
  expect((await on.messages()).inbox).toHaveLength(1);
});

it('[AC-B1-38#213] 两个扫描并发处理同一提醒只调用一次写信并消费该行', async () => {
  const f = await setup();
  await f.seed([await f.campaign(5)]);
  const writer = vi.fn(record);
  await Promise.all([scan({ record: writer }), scan({ record: writer })]);
  expect(writer).toHaveBeenCalledTimes(1);
  expect((await f.messages()).inbox).toHaveLength(1);
  expect(await f.pending()).toEqual([]);
});

it('[AC-B1-38#214] 按提醒编号去重，只发无跳转的站内信，正文含活动名和北京时间', async () => {
  const { appId, userId, messages } = await fixture(db);
  const reminderId = randomUUID();
  const write = () =>
    db
      .transaction()
      .execute((trx) => record(trx, { appId, userId, reminderId, title, startAt: at(10), now }));
  expect(await write()).toBe(true);
  expect(await write()).toBe(false);
  const { logs, inbox } = await messages();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({
    user_id: userId,
    channel: 'inbox',
    code: 'CAMPAIGN_STARTING',
    dedupe_key: 'campaign_start:' + reminderId,
  });
  expect(inbox).toHaveLength(1);
  expect(inbox[0]).toMatchObject({
    user_id: userId,
    code: 'CAMPAIGN_STARTING',
    title: '活动即将开始',
    route: null,
  });
  expect(inbox[0]?.body).toContain(title);
  expect(inbox[0]?.body).toMatch(/(?:^|\D)0?0\s*[:：时点]\s*37(?!\d)/u);
});

it('[AC-B1-38#215] 站内信使用本应用的模板覆盖标题和正文', async () => {
  const { appId, userId, messages } = await fixture(db);
  await db
    .insertInto('notify_templates')
    .values({
      app_id: appId,
      code: 'CAMPAIGN_STARTING',
      variant: 'default',
      category: 'subscription',
      channels: ['inbox'],
      title_override: '合成标题',
      body_override: '合成正文',
    })
    .execute();
  await db
    .transaction()
    .execute((trx) =>
      record(trx, { appId, userId, reminderId: randomUUID(), title, startAt: at(10), now }),
    );
  expect((await messages()).inbox[0]).toMatchObject({ title: '合成标题', body: '合成正文' });
});

it('[AC-B1-38#217] 取用已隐藏活动腾出的最后一个名额后，恢复显示也只能提醒一百个活动', async () => {
  const f = await setup();
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const ids = await f.campaigns(100, 5);
  const hidden = ids[0]!;
  await f.seed(ids);
  await db
    .updateTable('campaigns')
    .set({ hidden_reason: 'admin' })
    .where('id', '=', hidden)
    .execute();
  const replacement = await f.campaign(5);
  await api.set(f.appId, f.userId, replacement);
  await db.updateTable('campaigns').set({ hidden_reason: null }).where('id', '=', hidden).execute();
  const { items } = await api.list(f.appId, f.userId);
  expect(items).toHaveLength(100);
  expect(items.map((i) => i.campaign.campaign_id).sort()).toEqual(
    [...ids.slice(1), replacement].sort(),
  );
  await scan();
  expect((await f.messages()).inbox).toHaveLength(100);
  expect(await f.pending()).toEqual([]);
});

it('[AC-B1-38#218] 开场前提醒已发送，重试同一设置请求也不重复发信', async () => {
  const f = await setup();
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock,
    config: f.config,
  });
  const id = await f.campaign(5);
  const set = () => api.set(f.appId, f.userId, id);
  await set();
  await scan();
  expect((await f.messages()).inbox).toHaveLength(1);
  expect(await f.pending()).toEqual([]);
  await set();
  await scan();
  const { logs, inbox } = await f.messages();
  expect(inbox).toHaveLength(1);
  expect(logs).toHaveLength(1);
  expect(await f.pending()).toEqual([]);
});

it('[AC-B1-38#221] 服务端已投递后重试返回原提醒，不重新上榜，仍能使用最后一个名额', async () => {
  const f = await setup();
  let instant = now;
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db,
    clock: { now: () => instant },
    config: f.config,
  });
  const id = await f.campaign(5);
  const set = () => api.set(f.appId, f.userId, id);
  const original = await set();
  instant = at(1);
  await scan({ clock: { now: () => instant } });
  expect((await f.messages()).inbox).toHaveLength(1);
  expect(await f.pending()).toEqual([]);
  await f.seed(await f.campaigns(99));
  instant = at(2);
  expect(await set()).toEqual(original);
  const { items } = await api.list(f.appId, f.userId);
  expect(items).toHaveLength(99);
  expect(items.map((item) => item.campaign.campaign_id)).not.toContain(id);
  const fresh = await f.campaign(20);
  expect((await api.set(f.appId, f.userId, fresh)).campaign_id).toBe(fresh);
  expect(await f.pending()).toHaveLength(100);
  expect(await set()).toEqual(original);
  expect((await f.messages()).inbox).toHaveLength(1);
});

it('[AC-B1-38#222] 等账号状态确认期间已结束的活动不再发信', async () => {
  const f = await setup();
  const id = await f.campaign(-5);
  await db
    .updateTable('campaigns')
    .set({ end_at: at(1) })
    .where('id', '=', id)
    .execute();
  await f.seed([id]);
  let instant = new Date(at(1).getTime() - 1000);
  const reachable = vi.fn(async () => {
    instant = new Date(at(1).getTime() + 1000);
    return true;
  });
  await scan({ clock: { now: () => instant }, reachable });
  expect(reachable).toHaveBeenCalledTimes(1);
  expect(await f.messages()).toEqual({ logs: [], inbox: [] });
  expect(await f.pending()).toEqual([]);
});
