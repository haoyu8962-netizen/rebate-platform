import { createTestDatabase } from '@couli/db/testing';
import { sql } from 'kysely';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createCampaignReminders,
  createCampaignReminderScan,
  type CampaignReminderScanOptions,
} from '../../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import {
  recordCampaignStartingMessage as record,
  readCampaignStartingPlannedAt,
} from '../../../../apps/api/src/modules/notification/application/campaign-starting-message.ts';
import { useDb } from '../catalog/kit.ts';
import { fixture, at, clock, now } from '../reminders/kit.ts';

const db = useDb(createTestDatabase);
afterEach(async () => {
  await db().deleteFrom('campaign_reminders').execute();
});
async function setup(count: number) {
  const f = await fixture(db());
  const ids = await f.campaigns(count, 0);
  const rows = (await f.seed(ids)).sort((a, b) => a.id.localeCompare(b.id));
  const warn = vi.fn();
  const run = (patch: Partial<CampaignReminderScanOptions> = {}) =>
    createCampaignReminderScan({
      db: db(),
      clock,
      config: f.config,
      record,
      reachable: async () => true,
      logger: { warn },
      ...patch,
    }).runDue();
  return { ...f, rows, run, warn };
}

for (const [title, ended] of [
  ['[AC-B1-38#306] 同轮后续活动已结束，清理且不发', true],
  ['[AC-B1-38#307] 同轮后续活动仍在进行但已开始超过一小时，清理且不发', false],
] as const) {
  it(title, async () => {
    const f = await setup(2);
    if (ended)
      await db()
        .updateTable('campaigns')
        .set({ end_at: at(1) })
        .where('id', '=', f.rows[1]!.campaign_id)
        .execute();
    let instant = now;
    const send = vi.fn<typeof record>(async (trx, input) => {
      const written = await record(trx, input);
      instant = at(ended ? 2 : 61);
      return written;
    });
    await f.run({ clock: { now: () => instant }, record: send });
    expect(send.mock.calls.map(([, input]) => input.reminderId)).toEqual([f.rows[0]!.id]);
    expect((await f.messages()).inbox).toHaveLength(1);
    expect(await f.pending()).toEqual([]);
  });
}

it('[AC-B1-38#308] 首条发送后关闭开关，余下两条保留到重新开启', async () => {
  const f = await setup(3);
  let on = true;
  const config = { configValue: async () => ({ value: on, version: 1 }) };
  await f.run({
    config,
    record: async (trx, input) => {
      const sent = await record(trx, input);
      on = false;
      return sent;
    },
  });
  expect((await f.messages()).inbox).toHaveLength(1);
  expect(await f.pending()).toEqual(f.rows.slice(1));
  on = true;
  await f.run({ config });
  expect((await f.messages()).inbox).toHaveLength(3);
  expect(await f.pending()).toEqual([]);
});

for (const [title, change] of [
  ['[AC-B1-38#309] 发送事务提交前不能推迟活动', { start_at: at(30) }],
  ['[AC-B1-38#310] 发送事务提交前不能隐藏活动', { hidden_reason: 'admin' }],
] as const) {
  it(title, async () => {
    const f = await setup(1);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const running = f.run({
      record: async (trx, input) => {
        entered.resolve();
        await release.promise;
        return record(trx, input);
      },
    });
    const edit = () =>
      db()
        .transaction()
        .execute(async (trx) => {
          await sql`SET LOCAL lock_timeout = '200ms'`.execute(trx);
          return trx
            .updateTable('campaigns')
            .set(change)
            .where('id', '=', f.rows[0]!.campaign_id)
            .executeTakeFirst();
        });
    try {
      await Promise.race([
        entered.promise,
        running.then(() => {
          throw new Error('未进入发送回调');
        }),
      ]);
      await expect(edit()).rejects.toMatchObject({ code: '55P03' });
    } finally {
      release.resolve();
      await running;
    }
    expect((await f.messages()).inbox).toHaveLength(1);
    expect(await f.pending()).toEqual([]);
    expect((await edit()).numUpdatedRows).toBe(1n);
  });
}

it('[AC-B1-38#311] 两次扫描均读到同一候选后并发处理，只成功记信一次', async () => {
  const f = await setup(1);
  const both = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writers = 0;
  const send = vi.fn<typeof record>(async (trx, input) => {
    if (++writers > 1) release.resolve();
    entered.resolve();
    await release.promise;
    return record(trx, input);
  });
  let arrivals = 0;
  const worker = () =>
    f.run({
      record: send,
      config: {
        configValue: async (app, key) => {
          if (++arrivals === 2) both.resolve();
          await both.promise;
          return f.config.configValue(app, key);
        },
      },
    });
  const scans = [worker(), worker()];
  // The losing scan must finish while the winner still holds its transaction.
  try {
    await Promise.all([entered.promise, Promise.race(scans)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await f.pending()).toEqual(f.rows);
  } finally {
    release.resolve();
    await Promise.all(scans);
  }
  expect(arrivals).toBe(2);
  expect(f.warn).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await send.mock.results[0]!.value).toBe(true);
  const messages = await f.messages();
  expect(messages.logs).toHaveLength(1);
  expect(messages.inbox).toHaveLength(1);
  expect(await f.pending()).toEqual([]);
});

it('[AC-B1-38#314] 隐藏一条释放一个名额，再达一百条可见提醒时拒绝新增', async () => {
  const f = await fixture(db());
  const ids = await f.campaigns(100);
  await f.seed(ids);
  await db()
    .updateTable('campaigns')
    .set({ hidden_reason: 'admin' })
    .where('id', '=', ids[0]!)
    .execute();
  const service = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db: db(),
    clock,
    config: f.config,
  });
  const set = (id: string) => service.set(f.appId, f.userId, id);
  const next = await f.campaign();
  expect(await set(next)).toMatchObject({ campaign_id: next });
  await expect(set(await f.campaign())).rejects.toMatchObject({
    code: 30149,
    data: { reason: 'reminder_limit' },
  });
  expect((await service.list(f.appId, f.userId)).items).toHaveLength(100);
  const pending = await f.pending();
  expect(pending).toHaveLength(100);
  expect(pending.map((r) => r.campaign_id).sort()).toEqual([...ids.slice(1), next].sort());
});

it('[AC-B1-38#220] 写错品牌的提醒不可出现在本人列表，也不得把其他品牌活动发给本人', async () => {
  const f = await setup(1);
  await db().deleteFrom('campaign_reminders').where('app_id', '=', f.appId).execute();
  const wrong = await f.campaign(5, 'other_' + f.appId);
  await f.seed([wrong]);
  const api = createCampaignReminders({
    sent: readCampaignStartingPlannedAt,
    db: db(),
    clock,
    config: f.config,
  });
  expect((await api.list(f.appId, f.userId)).items).toEqual([]);
  await f.run();
  expect((await f.messages()).inbox).toEqual([]);
});
