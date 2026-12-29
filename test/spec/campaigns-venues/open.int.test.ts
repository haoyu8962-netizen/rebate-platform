import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@couli/db/testing';
import { expect, it, vi } from 'vitest';
import { createCampaignOf } from '../../../apps/api/src/modules/catalog/campaigns/calendar.ts';
import { createCampaignVenues } from '../../../apps/api/src/modules/catalog/campaigns/venues.ts';
import {
  createActivityOpen,
  type ActivityOpenOptions,
} from '../../../apps/api/src/modules/linking/application/activity-open.ts';
import { loadLinkOpenApps } from '../../../apps/api/src/modules/linking/infra/apps-json.ts';
import type { UnionAdapter } from '../../../apps/api/src/modules/union/domain/types.ts';
import { databaseFixture } from '../linking/open-requote/kit.ts';
import { setup, SECOND_PID, TRACE } from '../linking/shop-open/kit.ts';

const database = databaseFixture(createTestDatabase);
const key = 'campaign.open.enabled.pdd';

async function fixture() {
  const f = await setup(database(), 'pdd');
  f.config.set(key, true);
  const service = createCampaignVenues({ config: { configValue: f.configValue } });
  const { items } = await service.list(f.appId);
  const venue = items.find((v) => v.title === '超级补贴');
  expect(venue).toBeDefined();
  const campaignId = venue!.campaign_id;
  const campaignOf = createCampaignOf(f.db);
  expect(await campaignOf(f.appId, campaignId)).toMatchObject({ targetRef: 'rp:58' });
  const convert = vi.fn<NonNullable<UnionAdapter['convertActivity']>>(async () => ({
    url: 'https://mobile.yangkeduo.com/synthetic',
  }));
  const query = vi.fn(async () => ({ authorized: true }));
  const adapter: UnionAdapter = {
    ...f.adapter,
    convertActivity: convert,
    queryPddAuthority: query,
    pddAuthorityUrl: async () => ({ url: 'https://mobile.yangkeduo.com/synthetic-auth' }),
  };
  const options: ActivityOpenOptions = {
    ...f.options,
    campaignOf,
    registry: { get: () => adapter },
    cache: { get: vi.fn(async () => null), put: vi.fn(async () => {}) },
    environment: { appEnv: 'test', apps: loadLinkOpenApps(), verifiedPaths: {} },
    attrCodes: {
      attrCode: async (app, user) => (app === f.appId && user === f.a ? 'shop0001' : null),
    },
  };
  const open = (
    patch: Partial<ActivityOpenOptions> = {},
    venueId = campaignId,
    idempotencyKey: string = randomUUID(),
  ) =>
    createActivityOpen({ ...options, ...patch }).open({
      campaignId: venueId,
      idempotencyKey,
      traceId: TRACE,
      client: 'ios',
      body: { installed: 'unknown' },
    });
  return { ...f, open, query, convert, campaignId, items };
}

// 伪造短期活动会过期，或成功转链后把频道号写入归属记录。
it('[AC-B1-38b#18] 跨年打开仍取本人自购位，链接归本人并记录会场编号', async () => {
  const f = await fixture();
  f.clock.advanceMs(10 * 365 * 86400000);
  await f.bind('active', f.a, 'rel-A', await f.addAccount());
  expect(await f.open()).toMatchObject({ status: 200, envelope: { code: 0 } });
  expect(f.convert).toHaveBeenCalledTimes(1);
  const [request, identity] = f.convert.mock.calls[0]!;
  expect(request.targetRef).toBe('rp:58');
  expect(identity).toMatchObject({
    claims: { userId: 'shop0001', promotionSlot: SECOND_PID.self_buy },
    custom_parameters: { app: 'n', uid: 'shop0001', sc: 'self_buy' },
  });
  const links = await f.db.selectFrom('links').selectAll().where('app_id', '=', f.appId).execute();
  expect(links).toMatchObject([
    { user_id: f.a, entry_source: 'campaign', sub_scene: f.campaignId },
  ]);
});

// 已知固定编号后直接访问，绕过登录或关闭开关。
it('[AC-B1-38b#19] 匿名或关闭入口后持编号也不能打开', async () => {
  const f = await fixture();
  f.opener(null);
  expect(await f.open()).toMatchObject({ status: 401, envelope: { code: 10001 } });
  f.opener(f.a);
  f.config.set(key, false);
  expect(await f.open()).toMatchObject({
    status: 422,
    envelope: { code: 30149, data: { reason: 'open_disabled' } },
  });
  expect(f.query).not.toHaveBeenCalled();
  expect(f.convert).not.toHaveBeenCalled();
  expect((await f.footprint()).links).toEqual([]);
});

// 长期会场绕过备案或缺少本人归因仍生成链接。
it('[AC-B1-38b#20] 未备案或缺少本人归因时不转链、不落链接', async () => {
  const f = await fixture();
  f.query.mockResolvedValue({ authorized: false });
  expect(await f.open()).toMatchObject({ status: 422, envelope: { code: 30111 } });
  f.query.mockResolvedValue({ authorized: true });
  const missing = await f.open({ attrCodes: { attrCode: async () => null } });
  expect(missing.status).not.toBe(200);
  expect(f.convert).not.toHaveBeenCalled();
  expect((await f.footprint()).links).toEqual([]);
});

// 用原始编号计算幂等指纹，导致大小写变化时报冲突或重复转链，或跨会场复用结果。
it('[AC-B1-38b#22] 同一用户同一幂等键以不同大小写打开同一会场只转链一次', async () => {
  const f = await fixture();
  await f.bind('active', f.a, 'rel-A', await f.addAccount());
  const idempotencyKey = randomUUID();
  const lower = f.campaignId.toLowerCase();
  const upper = f.campaignId.toUpperCase();
  const first = await f.open({}, lower, idempotencyKey);
  expect(first).toMatchObject({ status: 200, envelope: { code: 0 } });
  expect(await f.open({}, upper, idempotencyKey)).toEqual(first);
  expect(f.convert).toHaveBeenCalledTimes(1);
  expect((await f.footprint()).links).toHaveLength(1);

  const other = f.items.find((item) => item.title === '母婴馆');
  expect(other).toBeDefined();
  const otherId = other!.campaign_id;
  expect(await f.open({}, otherId, idempotencyKey)).toMatchObject({
    status: 200,
    envelope: { code: 0 },
  });
  expect(f.convert).toHaveBeenCalledTimes(2);
  expect(f.convert.mock.calls[1]![0].targetRef).toBe('rp:39');
  const links = await f.db
    .selectFrom('links')
    .select('sub_scene')
    .where('app_id', '=', f.appId)
    .execute();
  expect(links).toHaveLength(2);
  expect(links.map((link) => link.sub_scene).sort()).toEqual([f.campaignId, otherId].sort());
});
