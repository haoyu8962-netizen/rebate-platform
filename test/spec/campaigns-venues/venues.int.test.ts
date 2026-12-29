import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createCampaignAdmin } from '../../../apps/api/src/modules/catalog/campaigns/admin.ts';
import {
  createCampaignOf,
  createCampaignReads,
} from '../../../apps/api/src/modules/catalog/campaigns/calendar.ts';
import { createCampaignReminders } from '../../../apps/api/src/modules/catalog/campaigns/reminders.ts';
import * as venues from '../../../apps/api/src/modules/catalog/campaigns/venues.ts';
import { readCampaignStartingPlannedAt } from '../../../apps/api/src/modules/notification/application/campaign-starting-message.ts';
import type { AuditPort } from '../../../apps/api/src/modules/platform/index.ts';
import { day, end, fixture, id, start, useDb } from '../campaigns/catalog/kit.ts';
import * as reminders from '../campaigns/reminders/kit.ts';

const db = useDb(createTestDatabase);
const key = 'campaign.open.enabled.pdd';
const channels = new Map([
  ['千万补贴', 16],
  ['母婴馆', 39],
  ['超级红包 9.9', 42],
  ['大促会场', 46],
  ['限时秒杀', 56],
  ['超级补贴', 58],
  ['天降惊喜券', 59],
]);

function setup() {
  const f = fixture(db());
  f.switches.set(key, true);
  const service = venues.createCampaignVenues(f);
  return { ...f, service, list: async () => (await service.list(f.appId)).items };
}

// 每次生成编号、跨应用换号、漏频道或泄露内部字段。
it('[AC-B1-38b#10] 七个固定编号跨应用和调用保持一致，只展示三个字段', async () => {
  const f = setup();
  const items = await f.list();
  expect(items.map((v) => v.title).sort()).toEqual([...channels.keys()].sort());
  expect(new Set(items.map((v) => v.campaign_id)).size).toBe(7);
  for (const item of items) {
    expect(item).toStrictEqual({
      campaign_id: expect.stringMatching(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i),
      platform: 'pdd',
      title: item.title,
    });
  }
  for (const again of [await f.list(), await setup().list()]) {
    expect(again).toHaveLength(7);
    expect(again).toEqual(expect.arrayContaining(items));
  }
  const byTitle = (rows: typeof items) => new Map(rows.map((v) => [v.title, v.campaign_id]));
  const expected = byTitle(items);
  try {
    vi.resetModules();
    const fresh = await import('../../../apps/api/src/modules/catalog/campaigns/venues.ts');
    const reloaded = await fresh.createCampaignVenues({ config: f.config }).list(f.appId);
    expect(reloaded.items).toHaveLength(7);
    expect(byTitle(reloaded.items)).toEqual(expected);
  } finally {
    vi.resetModules();
  }
});

// 误读采集开关、跨应用复用配置、把字符串当真或异常向外抛出。
it('[AC-B1-38b#11] 只认本应用拼多多打开开关的布尔真，读取失败返回空列表', async () => {
  const f = setup();
  expect(await f.list()).toHaveLength(7);
  expect(await f.service.list(setup().appId)).toEqual({ items: [] });
  f.switches.delete(key);
  f.switches.set('campaign.collect.enabled.pdd', true);
  f.switches.set('campaign.open.enabled.jd', true);
  expect(await f.list()).toEqual([]);
  for (const value of [false, 'true', 1, new Error('读取失败')]) {
    f.switches.set(key, value);
    expect(await f.list()).toEqual([]);
  }
});

// 列表和打开分用两套映射，或必须依赖活动表中的记录。
it('[AC-B1-38b#12] 无活动行也能按每个会场编号找到对应官方频道', async () => {
  const f = setup();
  const items = await f.list();
  expect(items).toHaveLength(7);
  const lookup = createCampaignOf(f.db);
  for (const v of items) {
    expect(await lookup(f.appId, v.campaign_id)).toMatchObject({
      campaignId: v.campaign_id,
      platform: 'pdd',
      targetRef: 'rp:' + channels.get(v.title),
    });
  }
  expect(await f.rows()).toEqual([]);
});

// 把长期会场当成跨全部日期的普通活动添加到列表或计数。
it('[AC-B1-38b#13] 日历、当日活动和后台列表仅包含有日期的活动', async () => {
  const f = setup();
  expect(await f.list()).toHaveLength(7);
  const campaign_id = await f.seed();
  const reads = createCampaignReads(f);
  expect((await reads.calendar(f.appId, day, day)).days).toMatchObject([{ total: 1 }]);
  expect((await reads.list(f.appId, { date: day })).items).toMatchObject([{ campaign_id }]);
  const append = vi.fn<AuditPort['append']>().mockResolvedValue(undefined);
  const admin = createCampaignAdmin({ ...f, audit: () => ({ append }) });
  const actor = { appId: f.appId, adminId: id(), ip: null };
  expect(await admin.list(actor, {})).toMatchObject({ total: 1, items: [{ campaign_id }] });
});

// 提醒复用打开查询会误判为已开始或允许设置。
it('[AC-B1-38b#14] 已开启提醒仍将长期会场视为不存在', async () => {
  const f = await reminders.fixture(db());
  const config = {
    configValue: async (app: string, k: string) =>
      app === f.appId && k === key ? { value: true, version: 1 } : f.config.configValue(app, k),
  };
  const { items } = await venues.createCampaignVenues({ config }).list(f.appId);
  expect(items).toHaveLength(7);
  const service = createCampaignReminders({
    db: db(),
    clock: reminders.clock,
    sent: readCampaignStartingPlannedAt,
    config,
  });
  for (const item of items)
    await expect(service.set(f.appId, f.userId, item.campaign_id)).rejects.toMatchObject({
      code: 30701,
    });
  expect(await f.pending()).toEqual([]);
});

// 路由漏挂、错误要求登录或忽略请求头中的应用。
it('[AC-B1-38b#15] 匿名请求带应用编号，关闭时为空，开启后列出七项', async () => {
  const appId = 'venues_test';
  let enabled = false;
  const config = {
    configValue: async (app: string, k: string) => ({
      value: app === appId && k === key && enabled,
      version: 1,
    }),
  };
  const current = await import('../../../apps/api/src/modules/catalog/campaigns/venues.ts');
  const service = current.createCampaignVenues({ config });
  const { fixture: http, assertContract } = await import('../catalog/favorites-route/kit.ts');
  const { CatalogConfigReader } = await import('../../../apps/api/src/modules/catalog/index.ts');
  const get = async (server: Awaited<ReturnType<typeof http>>, app: string) => {
    const headers = { 'x-app-id': app };
    const url = '/v1/campaigns/venues';
    const res = await server.request({ method: 'GET', url, headers }, undefined, null);
    expect(res.statusCode).toBe(200);
    await assertContract(res, 'CampaignVenueListResponse');
    return res.json();
  };
  try {
    const real = await http();
    try {
      expect(await get(real, appId)).toMatchObject({ code: 0, data: { items: [] } });
    } finally {
      await real.close();
    }
  } finally {
    vi.restoreAllMocks();
  }
  const factory = vi.spyOn(current, 'createCampaignVenues').mockReturnValue(service);
  try {
    const server = await http();
    try {
      // 夹具的 get 类型只声明了 symbol，Nest 也接受类作为令牌。
      const app = server.app as unknown as { get(token: typeof CatalogConfigReader): unknown };
      const reader = app.get(CatalogConfigReader);
      expect(reader).toBeDefined();
      for (const state of [false, true]) {
        enabled = state;
        const response = await get(server, appId);
        const { items } = await service.list(appId);
        expect(items).toHaveLength(enabled ? 7 : 0);
        expect(response).toMatchObject({ code: 0, data: { items } });
      }
      expect(await get(server, 'venues_other')).toMatchObject({ code: 0, data: { items: [] } });
      expect(factory).toHaveBeenCalled();
      for (const [options] of factory.mock.calls) expect(options.config).toBe(reader);
    } finally {
      await server.close();
    }
  } finally {
    vi.restoreAllMocks();
  }
}, 30000);

// 只查活动表、只在拼多多平台保留编号，或区分编号大小写。
it('[AC-B1-38b#21] 其他平台手录活动也不能占用长期会场编号', async () => {
  const f = setup();
  const items = await f.list();
  expect(items).toHaveLength(7);
  const append = vi.fn<AuditPort['append']>().mockResolvedValue(undefined);
  const admin = createCampaignAdmin({ ...f, audit: () => ({ append }) });
  const actor = { appId: f.appId, adminId: id(), ip: null };
  const body = {
    platform: 'vip',
    title: '合成专场',
    start_at: start.toISOString(),
    end_at: end.toISOString(),
  } as const;
  for (const item of items) {
    const campaign_id = item.campaign_id.toLowerCase();
    await expect(admin.create(actor, { ...body, campaign_id })).rejects.toMatchObject({
      code: 20902,
      data: { resource: 'campaign' },
    });
    const upper = admin.create(actor, { ...body, campaign_id: campaign_id.toUpperCase() });
    await expect(upper).rejects.toHaveProperty('code');
    const error: unknown = await upper.catch((reason: unknown) => reason);
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 20902)
      continue;
    expect(error).toMatchObject({
      code: 20001,
      data: { fields: expect.arrayContaining(['campaign_id']) },
    });
  }
  expect(await f.rows()).toEqual([]);
  expect(append).not.toHaveBeenCalled();
  const campaign_id = id();
  expect(await admin.create(actor, { ...body, campaign_id })).toMatchObject({ campaign_id });
  expect(await f.rows()).toMatchObject([{ id: campaign_id }]);
  expect(append).toHaveBeenCalledTimes(1);
});
